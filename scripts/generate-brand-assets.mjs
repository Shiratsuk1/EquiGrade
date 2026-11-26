import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

// Run with node scripts/generate-brand-assets.mjs [--audit].
const root = fileURLToPath(new URL('../', import.meta.url));
const auditDir = 'tmp/brand-audit';
const ink = '#202925';
const paper = '#f8f6f1';
const teal = '#0d9488';
const amber = '#d97706';
const sizes = [16, 24, 32, 48, 64, 128, 256];
const illustrations = [
  'empty-templates', 'empty-records', 'review-all-clear',
  'batch-pdf-dropzone', 'compliance-shield', 'report-cover-crest'
];

function svg(width, height, content, label) {
  const accessible = label ? ` role="img" aria-label="${label}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"${accessible}>\n${content}\n</svg>\n`;
}

async function write(relativePath, contents) {
  const path = resolve(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

const mark = (await readFile(resolve(root, 'public/brand/hengzhun-mark.svg'), 'utf8')).replace(/\r\n/g, '\n');
const markArt = mark.slice(mark.indexOf('\n') + 1, mark.lastIndexOf('</svg>')).trimEnd();

// Hand-drawn outlines keep both scripts independent of system fonts.
function wordmarkArt(color, rule) {
  return `${markArt}
  <g fill="none" stroke="${color}" stroke-width="2.05" stroke-linecap="round" stroke-linejoin="round">
    <path d="m80 19-6 7m7 0-8 10m5-7v16m13-26-7 7h13l-5 5m-8 0h15v8H84zm7 0v8m-4 0-5 6m14-6 4 6m1-23h8m-8 9h9m-3 0v12q0 2-5 2"/>
    <path d="m116 23 5 4m-5 15 6-8m8-15-7 12m5-7v20h19m-8-20-3-5m-8 6h18m-18 6h17m-17 6h17m-8-12v19"/>
  </g>
  <path d="M157 21v22" stroke="${rule}"/>
  <g transform="translate(167 23)" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 1H1v15h8M1 8h7m14-3v16m0-12c-1-6-9-6-9 1s8 7 9 2m5-7v7c0 6 8 6 8 0m0-7v11m5-11v11m0-15v.1m17 2c-5-5-12-1-12 6s7 10 12 6V9h-5m10-4v11m0-7q1-4 5-4m3 2c3-4 8-2 8 2v7m0-5c-9-3-11 6-4 5q3 0 4-3m13-12v15m0-7c-2-6-9-5-9 2s7 7 9 1m5-2h9c0-7-9-7-9 1q0 7 8 4"/>
  </g>`;
}

const light = svg(275, 64, wordmarkArt(ink, '#9eb7ae'), '衡准 · EquiGrade');
const dark = svg(275, 64, wordmarkArt(paper, '#7a9790'), '衡准 · EquiGrade');

const header = svg(150, 57, `
  <rect width="150" height="57" fill="${paper}"/>
  <path d="M0 56.5h150" stroke="#b7c7bf"/>
  <path d="M0 55h150" stroke="${teal}" stroke-opacity=".45" stroke-dasharray="1 5"/>
  <g transform="translate(7 13) scale(.49)">${wordmarkArt(ink, '#9eb7ae')}</g>`);

const sidebar = svg(164, 314, `
  <rect width="164" height="314" fill="${ink}"/>
  <path d="M16 24v231h132V24zM82 24v231M16 139h132" fill="none" stroke="#4e6960" stroke-width=".7"/>
  <path d="M38 24v231m22-231v231m44-231v231m22-231v231M16 51h132m-132 22h132m-132 22h132m-132 22h132m-132 44h132m-132 22h132m-132 22h132m-132 22h132" fill="none" stroke="#37534a" stroke-width=".65" stroke-dasharray="1 3"/>
  <g transform="translate(82 139)" fill="none">
    <circle r="57" stroke="#506d63" stroke-width=".75"/>
    <circle r="48" stroke="#66a092" stroke-width=".75" stroke-dasharray="1 3"/>
    <path d="M-33-10a34 34 0 0 1 66 0m-66 20a34 34 0 0 0 66 0" stroke="${paper}" stroke-width="2"/>
    <path d="M-54 0h32m44 0h32M0-54v32m0 44v32" stroke="#3ab5a5" stroke-width="2"/>
    <path d="m0-10 10 10L0 10-10 0z" fill="${amber}"/>
  </g>
  <path d="M16 255h132m-132 0v-5m22 5v-3m22 3v-3m22 3v-5m22 5v-3m22 3v-3m22 3v-5" stroke="#79a091" stroke-width=".75"/>
  <g transform="translate(16 270) scale(.48)">${wordmarkArt(paper, '#7a9790')}</g>`);

async function raster(source, width, height = width) {
  return sharp(Buffer.from(source), { density: 300 }).resize(width, height).png().toBuffer();
}

function ico(frames) {
  const directory = Buffer.alloc(6 + 16 * frames.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  for (const [index, { size, png }] of frames.entries()) {
    const entry = 6 + 16 * index;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([directory, ...frames.map(({ png }) => png)]);
}

async function bmp24(png) {
  const { data, info: { width, height } } = await sharp(png)
    .flatten({ background: paper }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bmp = Buffer.alloc(54 + stride * height);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = (y * width + x) * 3;
      const bgr = 54 + (height - y - 1) * stride + x * 3;
      bmp[bgr] = data[rgb + 2];
      bmp[bgr + 1] = data[rgb + 1];
      bmp[bgr + 2] = data[rgb];
    }
  }
  return bmp;
}

const frames = await Promise.all(sizes.map(async size => ({ size, png: await raster(mark, size) })));
const png192 = await raster(mark, 192);
const png512 = await raster(mark, 512);
const headerBmp = await bmp24(await raster(header, 150, 57));
const sidebarBmp = await bmp24(await raster(sidebar, 164, 314));
await Promise.all([
  write('public/brand/hengzhun-wordmark-light.svg', light),
  write('public/brand/hengzhun-wordmark-dark.svg', dark),
  write('public/favicon.svg', mark),
  write('public/favicon.ico', ico(frames.filter(({ size }) => [16, 32, 48].includes(size)))),
  write('public/icons/icon-192.png', png192),
  write('public/icons/icon-512.png', png512),
  write('build/icon.ico', ico(frames)),
  write('build/installerHeader.bmp', headerBmp),
  write('build/installerSidebar.bmp', sidebarBmp)
]);

async function readGenerated(path) {
  return readFile(resolve(root, path));
}

async function inspectIco(path, expectedSizes) {
  const file = await readGenerated(path);
  assert.equal(file.readUInt16LE(0), 0);
  assert.equal(file.readUInt16LE(2), 1);
  assert.equal(file.readUInt16LE(4), expectedSizes.length);
  const images = [];
  let expectedOffset = 6 + 16 * expectedSizes.length;
  for (const [index, size] of expectedSizes.entries()) {
    const entry = 6 + 16 * index;
    const length = file.readUInt32LE(entry + 8);
    const offset = file.readUInt32LE(entry + 12);
    assert.equal(file[entry] || 256, size);
    assert.equal(file[entry + 1] || 256, size);
    assert.equal(file.readUInt16LE(entry + 6), 32);
    assert.equal(offset, expectedOffset);
    const png = file.subarray(offset, offset + length);
    const { format, width, height, hasAlpha } = await sharp(png).metadata();
    assert.deepEqual([format, width, height, hasAlpha], ['png', size, size, true]);
    images.push(png);
    expectedOffset += length;
  }
  assert.equal(expectedOffset, file.length);
  console.log(`${path} ${expectedSizes.join('/')} px RGBA PNG frames`);
  return images;
}

async function inspectBmp(path, width, height) {
  const file = await readGenerated(path);
  const stride = Math.ceil(width * 3 / 4) * 4;
  assert.equal(file.toString('ascii', 0, 2), 'BM');
  assert.deepEqual([file.readUInt32LE(2), file.readUInt32LE(10), file.readUInt32LE(14)], [file.length, 54, 40]);
  assert.deepEqual([file.readInt32LE(18), file.readInt32LE(22), file.readUInt16LE(26), file.readUInt16LE(28)], [width, height, 1, 24]);
  assert.deepEqual([file.readUInt32LE(30), file.readUInt32LE(34), file.length], [0, stride * height, 54 + stride * height]);
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = 54 + (height - y - 1) * stride + x * 3;
      const dst = (y * width + x) * 3;
      rgb[dst] = file[src + 2];
      rgb[dst + 1] = file[src + 1];
      rgb[dst + 2] = file[src];
    }
  }
  console.log(`${path} ${width}×${height} 24-bit BI_RGB, ${file.length} bytes`);
  return sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function audit() {
  const [desktop, favicon, headerPreview, sidebarPreview] = await Promise.all([
    inspectIco('build/icon.ico', sizes),
    inspectIco('public/favicon.ico', [16, 32, 48]),
    inspectBmp('build/installerHeader.bmp', 150, 57),
    inspectBmp('build/installerSidebar.bmp', 164, 314)
  ]);
  const assets = [
    ['hengzhun-mark', await raster(mark, 64)],
    ['wordmark-light', await raster(light, 275, 64)],
    ['wordmark-dark', await raster(dark, 275, 64), ink],
    ['favicon-svg', await raster(await readGenerated('public/favicon.svg'), 64)],
    ['icon-192', await readGenerated('public/icons/icon-192.png')],
    ['icon-512', await readGenerated('public/icons/icon-512.png')],
    ['installer-header', headerPreview], ['installer-sidebar', sidebarPreview]
  ];
  for (const name of illustrations) {
    const source = await readGenerated(`src/assets/illustrations/${name}.svg`);
    const { width, height } = await sharp(source).metadata();
    assets.push([name, await raster(source, width, height)]);
  }

  const iconAssets = [
    ...desktop.map((png, i) => [`desktop-ico-${sizes[i]}`, png]),
    ...favicon.map((png, i) => [`favicon-ico-${[16, 32, 48][i]}`, png])
  ];
  await Promise.all([...assets, ...iconAssets].map(([name, png]) => write(`${auditDir}/${name}.png`, png)));
  const image = (png, x, y, width, height) => `<image href="data:image/png;base64,${png.toString('base64')}" x="${x}" y="${y}" width="${width}" height="${height}"/>`;
  const label = (name, x, y) => `<text x="${x}" y="${y}" fill="${ink}" font-family="sans-serif" font-size="13">${name}</text>`;
  const tiles = await Promise.all(assets.map(async ([name, png, background = '#fffefa'], i) => {
    const x = 32 + (i % 4) * 304;
    const y = 90 + Math.floor(i / 4) * 232;
    const { width, height } = await sharp(png).metadata();
    const ratio = Math.min(1, 274 / width, 183 / height);
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    return `<rect x="${x}" y="${y}" width="288" height="204" rx="5" fill="${background}"/>${image(png, x + (288 - w) / 2, y + (204 - h) / 2, w, h)}${label(`${name}  ·  ${width} × ${height}`, x, y + 223)}`;
  }));
  const iconTiles = await Promise.all(iconAssets.map(async ([name, png], i) => {
    const x = 32 + i * 121;
    const { width } = await sharp(png).metadata();
    const zoom = Math.min(96, width * 4);
    const enlarged = await sharp(png).resize(zoom, zoom, { kernel: 'nearest' }).png().toBuffer();
    const nativeSize = Math.min(width, 32);
    if (width <= 32) {
      return `${image(enlarged, x, 1080, zoom, zoom)}${image(png, x + 44, 1185, nativeSize, nativeSize)}${label(name, x, 1238)}`;
    }
    return `${image(enlarged, x, 1080, zoom, zoom)}${label(name, x, 1238)}`;
  }));
  const board = svg(1264, 1264, `<rect width="1264" height="1264" fill="${paper}"/>
  <text x="32" y="54" fill="${ink}" font-family="sans-serif" font-size="28" font-weight="700">EquiGrade · Brand asset proof</text>
  ${tiles.join('\n')}
  <path d="M32 1035h1200" stroke="#9eb7ae"/>
  ${label('ICO frames · nearest-neighbor proofs and native 16–32 px samples', 32, 1062)}
  ${iconTiles.join('\n')}`);
  await write(`${auditDir}/asset-board.png`, await sharp(Buffer.from(board)).png().toBuffer());
  console.log(`${auditDir}/asset-board.png and ${assets.length + iconAssets.length} individual proofs`);
}

if (process.argv.includes('--audit')) await audit();
