import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { constants } from 'node:fs';
import { cp, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const command = args.shift() || 'help';
function option(name, fallback) { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1]; }
const session = option('session', 'default');
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,64}$/.test(session)) throw new Error('session 只允许字母、数字、下划线和连字符');
const base = path.join(root, 'tmp/ui-inspection', session);
const pointer = path.join(base, 'current.json');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function readJson(file) { return JSON.parse(await readFile(file, 'utf8')); }
async function connection() { const current = await readJson(pointer); return { ...await readJson(path.join(current.directory, 'connection.json')), directory: current.directory }; }
async function request(connection, body, timeout = 30_000) {
  const response = await fetch(connection.url + '/command', {
    method: 'POST', headers: { Authorization: 'Bearer ' + connection.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || `HTTP ${response.status}`);
  return json.result;
}
async function freePort() {
  const server = createNetServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function exists(file) { try { await readFile(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function copyIfPresent(from, to) {
  try { await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function waitForRenderer(c, route) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const status = await request(c, { action: 'status' });
    if (status.renderer.ready && (!route || status.renderer.path === route)) {
      const loading = await request(c, { action: 'evaluate', target: 'host', expression: `!!document.querySelector('main .desktop-loading') || !!document.querySelector('main')?.innerText.includes('正在读取批改记录')` });
      if (!loading) { await sleep(600); return status; }
    }
    await sleep(250);
  }
  throw new Error('等待前端渲染或页面数据超时，请检查当前会话日志');
}

async function layout(c) {
  return request(c, { action: 'evaluate', target: 'host', expression: `(()=>{
    const elements=[...document.querySelectorAll('body *')].filter(e=>e instanceof HTMLElement);
    const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
    return {path:location.pathname,viewport:[innerWidth,innerHeight],devicePixelRatio,
      headings:[...document.querySelectorAll('h1,h2,h3')].map(e=>({text:e.innerText,...box(e)})),
      scrollAreas:elements.filter(e=>e.clientHeight>80&&e.scrollHeight>e.clientHeight+4&&/auto|scroll/.test(getComputedStyle(e).overflowY)).map(e=>({tag:e.tagName,className:e.className,scrollTop:e.scrollTop,height:e.clientHeight,scrollHeight:e.scrollHeight,...box(e)})),
      overflow:elements.filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&(r.right>innerWidth+2||r.left< -2)&&getComputedStyle(e).position!=='fixed'}).slice(0,40).map(e=>({tag:e.tagName,className:e.className,...box(e)})),
      images:[...document.images].map(e=>({alt:e.alt,loaded:e.complete&&e.naturalWidth>0,...box(e)})),
      text:document.body.innerText};})()` });
}
async function screenshot(c, name, target = 'composite') {
  const result = await request(c, { action: 'screenshot', name, target });
  if (target === 'composite' && result.hostPath) {
    const sharp = (await import('sharp')).default;
    const host = sharp(result.hostPath); const metadata = await host.metadata();
    const overlays = [];
    if (result.targetPath) {
      const scaleX = metadata.width / result.contentSize[0]; const scaleY = metadata.height / result.contentSize[1];
      const left = Math.round(result.bounds.x * scaleX), top = Math.round(result.bounds.y * scaleY);
      const width = Math.min(metadata.width - left, Math.round(result.bounds.width * scaleX));
      const height = Math.min(metadata.height - top, Math.round(result.bounds.height * scaleY));
      if (left >= 0 && top >= 0 && width > 0 && height > 0) overlays.push({ input: await sharp(result.targetPath).resize(width, height).toBuffer(), left, top });
    }
    const file = path.join(c.directory, 'screenshots', name + '.png');
    await host.composite(overlays).toFile(file); result.file = file;
  }
  return result;
}

async function worker() {
  const directory = path.resolve(option('directory'));
  const children = [];
  let vite;
  let closing = false;
  const logFiles = [];
  async function cleanup() {
    if (closing) return;
    closing = true;
    for (const child of children) if (child.exitCode === null) child.kill();
    await vite?.close();
    await Promise.all(logFiles.map(file => file.close()));
  }
  process.on('SIGINT', () => { void cleanup().then(() => process.exit(0)); });
  process.on('SIGTERM', () => { void cleanup().then(() => process.exit(0)); });
  try {
    const data = path.join(directory, 'data');
    await mkdir(data, { recursive: true });
    await mkdir(path.join(directory, 'profile'), { recursive: true });
    if (!args.includes('--empty')) {
      const source = path.resolve(root, option('data-dir', '.data'));
      // Independent copies: editing/deleting snapshot records cannot mutate original assets.
      for (const name of [
        'history.sqlite',
        'history.sqlite-wal',
        'history.sqlite-shm',
        'history.json',
        'history-records',
        'history-assets',
        'learning-analytics',
        'master.key',
        'model-config.enc.json'
      ]) {
        await copyIfPresent(path.join(source, name), path.join(data, name));
      }
      if (args.includes('--with-artifacts')) await copyIfPresent(path.resolve(root, option('artifacts-dir', 'grading-artifacts')), path.join(directory, 'grading-artifacts'));
    }
    const apiPort = await freePort();
    let webPort = await freePort();
    while (webPort === apiPort) webPort = await freePort();
    const env = {
      ...process.env, PORT: String(apiPort), VITE_PORT: String(webPort),
      HENGZHUN_API_TOKEN: randomBytes(32).toString('hex'), APP_DATA_DIR: data,
      HENGZHUN_GRADING_ARTIFACT_DIR: path.join(directory, 'grading-artifacts'),
      HENGZHUN_UI_INSPECTION: '1', HENGZHUN_UI_INSPECTION_DIR: directory,
      HENGZHUN_UI_INSPECTION_TOKEN: randomBytes(32).toString('hex')
    };
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(process.env, env);
    async function launch(executable, argv, label) {
      const file = await open(path.join(directory, label + '.log'), 'a'); logFiles.push(file);
      const child = spawn(executable, argv, { cwd: root, env, windowsHide: true, stdio: ['ignore', file.fd, file.fd] });
      child.on('error', error => { void writeFile(path.join(directory, 'error.json'), JSON.stringify({ error: error.message })); void cleanup(); });
      children.push(child); return child;
    }
    const api = await launch(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'server/index.ts'], 'api');
    const { createServer } = await import('vite');
    vite = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), server: { port: webPort, strictPort: true, watch: { ignored: ['**/tmp/**', '**/.data/**', '**/grading-artifacts/**'] } } });
    await vite.listen();
    const require = createRequire(import.meta.url);
    const electron = await launch(require('electron'), [path.join(root, 'dist-electron/electron/main.js')], 'electron');
    electron.on('exit', () => { void cleanup().then(() => process.exit(0)); });
    api.on('exit', code => { if (!closing) { void writeFile(path.join(directory, 'error.json'), JSON.stringify({ error: `API 意外退出：${code}` })); void cleanup(); } });
    const deadline = Date.now() + 45_000;
    let c;
    let status;
    while (Date.now() < deadline && !closing) {
      try { c = { ...await readJson(path.join(directory, 'connection.json')), directory }; status = await request(c, { action: 'status' }, 2000); if (status.renderer.ready) break; } catch { /* Startup is still in progress. */ }
      c = undefined; await sleep(300);
    }
    if (!c) throw new Error('隐藏 Electron 启动超时，请检查 electron.log 和 api.log');
    // Use the actual frontend and IPC bridge, with isolated preferences and a local target.
    // In standalone commercial compliance mode, embedded browser navigation is intentionally blocked.
    if (status.target) {
      await request(c, {
        action: 'evaluate',
        target: 'host',
        expression: `(async () => { const mode = await window.electronHost.getProductMode?.().catch(() => null); if (mode?.mode === 'standalone_commercial') return { skipped: true }; return window.electronHost.navigateBrowser(${JSON.stringify(`http://127.0.0.1:${webPort}/zhixue-mock`)}); })()`
      });
    }
    await request(c, { action: 'navigate', path: '/' });
    await waitForRenderer(c, '/');
    await writeFile(path.join(directory, 'ready.json'), JSON.stringify({ directory, workerPid: process.pid, electronPid: electron.pid, apiPid: api.pid, webPort, apiPort, artifactsCopied: args.includes('--with-artifacts'), snapshot: !args.includes('--empty') }, null, 2));
  } catch (error) {
    await writeFile(path.join(directory, 'error.json'), JSON.stringify({ error: error.message }));
    await cleanup(); process.exitCode = 1;
  }
}

async function main() {
  if (command === '_worker') return worker();
  if (command === 'start') {
    try {
      const c = await connection();
      if (await request(c, { action: 'status' }, 1000)) throw new Error(`会话 ${session} 已在运行；请复用或先 stop，也可使用 --session 其他名称`);
    } catch (error) { if (error.message.startsWith('会话 ')) throw error; }
    // Build the actual current source/preloads; do not launch stale dist-electron files.
    const build = spawn(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.electron.json'], { cwd: root, windowsHide: true, stdio: 'inherit' });
    if (await new Promise(resolve => build.on('exit', resolve)) !== 0) throw new Error('Electron 类型检查失败');
    const { build: esbuild } = await import('esbuild');
    for (const name of ['preload', 'targetPreload']) await esbuild({ entryPoints: [path.join(root, 'electron', name + '.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: path.join(root, 'dist-electron/electron', name + '.cjs') });
    const directory = path.join(base, new Date().toISOString().replace(/[:.]/g, '-'));
    await mkdir(directory, { recursive: true });
    await writeFile(pointer, JSON.stringify({ directory }));
    const log = await open(path.join(directory, 'worker.log'), 'a');
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_worker', ...args, '--directory', directory], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
    child.unref(); await log.close();
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (await exists(path.join(directory, 'error.json'))) throw new Error((await readJson(path.join(directory, 'error.json'))).error + `（日志：${directory}）`);
      if (await exists(path.join(directory, 'ready.json'))) { console.log(JSON.stringify({ ...(await readJson(path.join(directory, 'ready.json'))), status: await request(await connection(), { action: 'status' }) }, null, 2)); return; }
      await sleep(300);
    }
    throw new Error(`启动尚未完成，检查 ${directory} 下的日志和 ready.json`);
  }
  if (command === 'help') {
    console.log('npm run ui:inspect -- start [--session NAME] [--empty] [--data-dir PATH] [--with-artifacts]\nCommands: status | navigate --path /history | screenshot --name history [--target host|target|composite] | layout | scan [--scroll] | evaluate --file script.js [--target host|target] | resize --width 1180 --height 720 | stop\nEvery command accepts --session NAME. See docs/background-ui-inspection.md.');
    return;
  }
  const c = await connection();
  let result;
  if (command === 'status') result = { ...await readJson(path.join(c.directory, 'ready.json')), ...await request(c, { action: 'status' }) };
  else if (command === 'layout') result = await layout(c);
  else if (command === 'scan') {
    const reports = [];
    for (const [route, name] of [['/','dashboard'],['/analytics','analytics'],['/templates','templates'],['/history','history'],['/logs','logs'],['/models','models'],['/debug/browser','browser'],['/debug/plugins','plugins'],['/settings','settings']]) {
      await request(c, { action: 'navigate', path: route }); await waitForRenderer(c, route); await sleep(900);
      const initial = await layout(c);
      await writeFile(path.join(c.directory, 'screenshots', name+'.layout.json'), JSON.stringify(initial, null, 2));
      const images = [await screenshot(c, name+'-01')];
      if (args.includes('--scroll')) {
        const main = initial.scrollAreas.find(e=>e.tag==='MAIN');
        if (main) {
          const pages = Math.min(20, Math.ceil(main.scrollHeight / (main.height * 0.85)));
          for (let i = 1; i < pages; i++) {
            await request(c, { action: 'evaluate', target: 'host', expression: `document.querySelector('main').scrollTop=${Math.round(i * main.height * 0.85)};true` });
            await sleep(300); images.push(await screenshot(c, name+'-'+String(i+1).padStart(2,'0')));
          }
        }
      }
      reports.push({ route, viewport: initial.viewport, overflow: initial.overflow, images: images.map(e=>e.file), scrollAreas: initial.scrollAreas });
      console.log(JSON.stringify({ route, screenshots: images.map(e=>e.file) }));
    }
    const file = path.join(c.directory, 'scan.json');
    await writeFile(file, JSON.stringify(reports,null,2)); result = { file, status: await request(c, { action: 'status' }) };
  }
  else if (command === 'navigate') { const route = option('path'); if (!route) throw new Error('navigate 需要 --path /history'); await request(c, { action: 'navigate', path: route }); result = await waitForRenderer(c, route); }
  else if (command === 'evaluate') {
    const file = option('file'); if (!file) throw new Error('evaluate 需要 --file JavaScript文件；代码最后一个表达式为返回值');
    result = await request(c, { action: 'evaluate', target: option('target', 'host'), expression: await readFile(path.resolve(file), 'utf8') });
  } else if (command === 'resize') { result = await request(c, { action: 'resize', width: Number(option('width')), height: Number(option('height')) }); await sleep(400); }
  else if (command === 'screenshot') {
    const name = option('name', 'ui'); const target = option('target', 'composite');
    result = await screenshot(c, name, target);
  } else if (command === 'stop') {
    result = await request(c, { action: 'close' });
    for (let i = 0; i < 50; i++) { await sleep(100); try { await request(c, { action: 'status' }, 500); } catch { result = { stopped: true, directory: c.directory }; break; } }
  } else throw new Error(`未知命令 ${command}，运行 npm run ui:inspect -- help`);
  console.log(JSON.stringify(result, null, 2));
}
await main().catch(error => { console.error(error.message); process.exitCode = 1; });
