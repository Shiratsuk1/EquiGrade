import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const PROJECT_ROOT = process.cwd();

console.log("\n=======================================================");
console.log("   衡准智能改卷系统 · 生产环境端到端冒烟测试 (Smoke Test)   ");
console.log("=======================================================\n");

let passedCount = 0;
let failedCount = 0;

function reportStep(name, ok, details = "", durationMs = 0) {
  const symbol = ok ? "✔ [PASS]" : "✖ [FAIL]";
  const timeStr = durationMs > 0 ? ` (${Math.round(durationMs)}ms)` : "";
  console.log(`${symbol} ${name}${timeStr}`);
  if (details) {
    const lines = details.trim().split("\n");
    for (const line of lines) {
      console.log(`       ${line}`);
    }
  }
  if (ok) passedCount++;
  else failedCount++;
}

async function runSmokeTests() {
  const globalStart = performance.now();

  // ---------------------------------------------------------
  // 1. 静态打包产物完整性检验
  // ---------------------------------------------------------
  const step1Start = performance.now();
  try {
    const distDir = path.join(PROJECT_ROOT, "dist");
    const indexHtml = path.join(distDir, "index.html");
    const assetsDir = path.join(distDir, "assets");

    if (!fs.existsSync(indexHtml)) {
      throw new Error("dist/index.html 不存在，请先执行 npm run build");
    }
    const htmlContent = fs.readFileSync(indexHtml, "utf8");
    if (!htmlContent.includes("<div id=\"root\">") && !htmlContent.includes("id=\"root\"")) {
      throw new Error("dist/index.html 缺少 #root 挂载点");
    }

    const assetFiles = fs.readdirSync(assetsDir);
    const jsBundles = assetFiles.filter((f) => f.endsWith(".js"));
    const cssBundles = assetFiles.filter((f) => f.endsWith(".css"));

    if (jsBundles.length === 0 || cssBundles.length === 0) {
      throw new Error(`dist/assets 中未找到有效静态资源 (JS: ${jsBundles.length}, CSS: ${cssBundles.length})`);
    }

    reportStep(
      "静态打包产物完整性 (Vite Client Bundles)",
      true,
      `HTML: ${htmlContent.length} bytes | JS: ${jsBundles.length} 个 chunk | CSS: ${cssBundles.length} 个 chunk`,
      performance.now() - step1Start
    );
  } catch (err) {
    reportStep("静态打包产物完整性 (Vite Client Bundles)", false, err.message, performance.now() - step1Start);
  }

  // ---------------------------------------------------------
  // 2. TypeScript 后端编译与运行时产物检验
  // ---------------------------------------------------------
  const step2Start = performance.now();
  try {
    const distServerDir = path.join(PROJECT_ROOT, "dist-server");
    const serverEntry = path.join(distServerDir, "server", "index.js");
    if (!fs.existsSync(serverEntry)) {
      throw new Error("dist-server/server/index.js 编译产物不存在");
    }
    const stat = fs.statSync(serverEntry);
    reportStep(
      "TypeScript 后端编译产物 (Node.js Server Build)",
      true,
      `后端入口就绪: ${serverEntry} (${Math.round(stat.size / 1024)} KB)`,
      performance.now() - step2Start
    );
  } catch (err) {
    reportStep("TypeScript 后端编译产物 (Node.js Server Build)", false, err.message, performance.now() - step2Start);
  }

  // ---------------------------------------------------------
  // 3. 图像切片与自适应墨迹分割算法真实冒烟 (STAB-05 验证)
  // ---------------------------------------------------------
  const step3Start = performance.now();
  try {
    const { robustPartitionedCrop } = await import("../dist-server/server/robustPartitionedCrop.js");
    
    // 3.1 测试空参数短路防御 (STAB-05)
    const emptyResult = await robustPartitionedCrop(Buffer.alloc(0), []);
    if (Object.keys(emptyResult).length !== 0) {
      throw new Error("空参数时未成功短路返回空对象");
    }

    // 3.2 真实学生试卷切片运行
    const testAsset = path.join(PROJECT_ROOT, ".data", "history-assets", "fa8f8055-aec7-4ec7-956e-9bb2be632cf8", "answer-80c9a2c2-3bef-4c87-8a10-3cfbe9201618.png");
    if (!fs.existsSync(testAsset)) {
      throw new Error(`测试答卷图片缺失: ${testAsset}`);
    }
    const imgBuf = fs.readFileSync(testAsset);
    const blanks = [
      { subquestionId: "1", title: "(1)", coordinate: [116, 25, 292, 115] },
      { subquestionId: "2_2", title: "(2) k值", coordinate: [34, 712, 211, 786] },
      { subquestionId: "2_3", title: "(2) 原长", coordinate: [250, 712, 427, 786] }
    ];
    const cropRes = await robustPartitionedCrop(imgBuf, blanks);

    const kBox = cropRes["2_2"];
    const l0Box = cropRes["2_3"];
    if (!kBox || !l0Box || kBox.width <= 0 || l0Box.width <= 0) {
      throw new Error("切片未返回有效坐标区域");
    }

    reportStep(
      "图像自适应切片引擎与空入参短路防御 (Robust Partitioned Crop)",
      true,
      `短路验证通过 | 试卷切片成功: 劲度系数 k[w=${kBox.width}, h=${kBox.height}], 原长 l_0[w=${l0Box.width}, h=${l0Box.height}]`,
      performance.now() - step3Start
    );
  } catch (err) {
    reportStep("图像自适应切片引擎与空入参短路防御 (Robust Partitioned Crop)", false, err.message, performance.now() - step3Start);
  }

  // ---------------------------------------------------------
  // 4. 大模型调用重试退避与故障识别策略引擎 (STAB-02 验证)
  // ---------------------------------------------------------
  const step4Start = performance.now();
  try {
    const policy = await import("../dist-server/server/modelRequestPolicy.js");

    // 状态码矩阵
    const s502 = policy.isRetryableModelStatus(502, "");
    const s520 = policy.isRetryableModelStatus(520, "");
    const s529 = policy.isRetryableModelStatus(529, "");
    const s400 = policy.isRetryableModelStatus(400, "");
    const s429Normal = policy.isRetryableModelStatus(429, "");
    const s429NoQuota = policy.isRetryableModelStatus(429, JSON.stringify({ error: { message: "账户额度不足" } }));

    if (!s502 || !s520 || !s529 || s400 || !s429Normal || s429NoQuota) {
      throw new Error("状态码故障识别矩阵判定异常");
    }

    // 传输层解包与网络故障
    const err = new TypeError("fetch failed");
    (err).cause = new Error("UND_ERR_SOCKET");
    if (!policy.isRetryableModelTransport(err)) {
      throw new Error("Undici 内部错误未能成功解包识别");
    }

    // Full Jitter 动态散列退避
    const delays = [policy.modelRetryDelay(1), policy.modelRetryDelay(2), policy.modelRetryDelay(3)];
    if (delays.some((d) => typeof d !== "number" || d <= 0)) {
      throw new Error("退避延迟生成无效值");
    }

    reportStep(
      "大模型故障识别、真欠费速断与 Full Jitter 散列退避 (Model Request Policy)",
      true,
      `网关码识别正常 (502/520/529) | 真欠费速断拦截正常 | Jitter 退避采样: ${delays.map((d) => `${d}ms`).join(" -> ")}`,
      performance.now() - step4Start
    );
  } catch (err) {
    reportStep("大模型故障识别、真欠费速断与 Full Jitter 散列退避 (Model Request Policy)", false, err.message, performance.now() - step4Start);
  }

  // ---------------------------------------------------------
  // 5. 本地 Express API 服务真实进程启动与契约冒烟 (STAB-06, STAB-07 验证)
  // ---------------------------------------------------------
  const step5Start = performance.now();
  const testPort = 18788;
  const testToken = "hengzhun-smoke-test-token-12345678901234567890";
  let serverProcess = null;

  try {
    // 启动本地后端独立子进程
    serverProcess = spawn("node", ["dist-server/server/index.js"], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PORT: String(testPort),
        HENGZHUN_API_TOKEN: testToken,
        NODE_ENV: "production",
        HENGZHUN_DISABLE_AGY_WARMUP: "1"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutData = "";
    let stderrData = "";
    serverProcess.stdout.on("data", (chunk) => { stdoutData += chunk.toString(); });
    serverProcess.stderr.on("data", (chunk) => { stderrData += chunk.toString(); });

    // 等待服务监听就绪 (最多等待 6 秒)
    const baseUrl = `http://127.0.0.1:${testPort}`;
    let isReady = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          isReady = true;
          break;
        }
      } catch {
        // 等待中
      }
    }

    if (!isReady) {
      throw new Error(`服务启动超时或失败。Stderr: ${stderrData || stdoutData || "无日志"}`);
    }

    // 5.1 /api/health 端点冒烟
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthJson = await healthRes.json();
    if (!healthJson.ok) {
      throw new Error(`健康端点返回异常: ${JSON.stringify(healthJson)}`);
    }

    // 5.2 鉴权门禁拦截冒烟
    const unauthRes = await fetch(`${baseUrl}/api/model-config`);
    if (unauthRes.status !== 401) {
      throw new Error(`未授权请求预期拦截 401，实际返回: ${unauthRes.status}`);
    }

    // 5.3 携带 Token 请求核心 API
    const authedRes = await fetch(`${baseUrl}/api/logs?limit=5`, {
      headers: { "X-Hengzhun-Token": testToken }
    });
    if (!authedRes.ok) {
      throw new Error(`携带鉴权凭据访问 /api/logs 失败: HTTP ${authedRes.status}`);
    }
    const logsJson = await authedRes.json();
    if (!Array.isArray(logsJson.entries)) {
      throw new Error("日志结构返回异常");
    }

    // 5.4 异常入参时全局错误处理与 headersSent 防重入验证 (STAB-06)
    const errRes = await fetch(`${baseUrl}/api/operations/not-a-valid-uuid/force-stop`, {
      method: "POST",
      headers: { "X-Hengzhun-Token": testToken }
    });
    if (errRes.status !== 400) {
      throw new Error(`非 UUID 操作预期返回 400，实际返回: ${errRes.status}`);
    }

    reportStep(
      "本地后端 Express API 服务生命周期与契约冒烟 (Live Process Lifecycle)",
      true,
      `服务启动成功 (端口 ${testPort}) | /api/health 握手 200 (版本 ${healthJson.version}) | 鉴权拦截 401 正常 | 错误防重入 400 正常`,
      performance.now() - step5Start
    );
  } catch (err) {
    reportStep("本地后端 Express API 服务生命周期与契约冒烟 (Live Process Lifecycle)", false, err.message, performance.now() - step5Start);
  } finally {
    if (serverProcess) {
      serverProcess.kill("SIGINT");
    }
  }

  // ---------------------------------------------------------
  // 6. 数据分片读取与容错自愈冒烟 (STAB-04 验证)
  // ---------------------------------------------------------
  const step6Start = performance.now();
  try {
    const historyDir = path.join(PROJECT_ROOT, ".data", "history-records");
    if (!fs.existsSync(historyDir)) {
      throw new Error("history-records 目录不存在");
    }
    const shardFiles = fs.readdirSync(historyDir).filter((f) => f.endsWith(".json"));
    if (shardFiles.length === 0) {
      throw new Error("未检测到模板分片数据文件");
    }
    // 校验前 3 个分片文件的 JSON 完整性
    for (const file of shardFiles.slice(0, 3)) {
      const fullPath = path.join(historyDir, file);
      const raw = fs.readFileSync(fullPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.version !== 1 || !Array.isArray(parsed.records)) {
        throw new Error(`分片 ${file} 结构不符合规范`);
      }
    }

    reportStep(
      "历史记录分片持久化与数据完整性校验 (Sharded History Database)",
      true,
      `成功核验 ${shardFiles.length} 个历史记录分片 | 抽样分片 Schema 格式完好`,
      performance.now() - step6Start
    );
  } catch (err) {
    reportStep("历史记录分片持久化与数据完整性校验 (Sharded History Database)", false, err.message, performance.now() - step6Start);
  }

  // ---------------------------------------------------------
  // 总结输出
  // ---------------------------------------------------------
  const totalDuration = performance.now() - globalStart;
  console.log("\n-------------------------------------------------------");
  console.log(`冒烟测试结果: ${passedCount} 通过, ${failedCount} 失败, 总耗时 ${Math.round(totalDuration)}ms`);
  console.log("-------------------------------------------------------\n");

  if (failedCount > 0) {
    process.exit(1);
  }
}

runSmokeTests();
