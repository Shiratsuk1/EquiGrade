/**
 * 只读复制主仓 `.data` 精选历史样本至本 Worktree 的独立目录 `tmp/formula-stress-data/`，
 * 并注入覆盖数学、物理、化学、Markdown 对抗、货币防误判、控制字符与流式边界的全链路压测数据：
 * - 试题模板与 Rubric 评分标准
 * - 批改历史记录（含 OCR、NextGen 盲审/结构槽/评语/仲裁、人工复核笔记、生产截断公式样本）
 * - 非过期的 L2 学情洞察缓存（用于 `/analytics` 与 `/analytics-print/...` 实机视觉验收）
 *
 * 铁律：绝对只读访问主仓 `.data`，绝不写入或修改主仓任何文件！
 */
import { constants } from "node:fs";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const worktreeRoot = path.resolve(__dirname, "..");

const DEFAULT_SOURCE_DATA_DIR = path.resolve("C:\\Users\\Yumemizuki\\Documents\\ChatGPT\\改卷系统\\.data");
const DEFAULT_TARGET_DATA_DIR = path.join(worktreeRoot, "tmp", "formula-stress-data");

function parseArg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? path.resolve(process.argv[idx + 1]) : fallback;
}

const sourceDataDir = parseArg("source-dir", DEFAULT_SOURCE_DATA_DIR);
const targetDataDir = parseArg("target-dir", DEFAULT_TARGET_DATA_DIR);

// Guardrail: NEVER allow target to point at source or main repo `.data`
if (
  path.normalize(targetDataDir).toLowerCase() === path.normalize(sourceDataDir).toLowerCase() ||
  path.normalize(targetDataDir).toLowerCase().endsWith("\\改卷系统\\.data")
) {
  throw new Error(`安全拦截：禁止写入主仓数据目录 ${targetDataDir}`);
}

/** Generate a clean, valid 1200x800 white PNG answer sheet placeholder using sharp (no external network, guaranteed naturalWidth > 0). */
async function createStressSheetPng(filePath, titleText, subtitleText) {
  const sharp = (await import("sharp")).default;
  const escapeXml = (s) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">
    <rect width="1200" height="800" fill="#fbfbfa"/>
    <rect x="36" y="36" width="1128" height="728" rx="12" fill="#ffffff" stroke="#d0d7de" stroke-width="2"/>
    <text x="72" y="108" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="30" font-weight="700" fill="#1f2328">${escapeXml(titleText)}</text>
    <text x="72" y="154" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="20" fill="#57606a">${escapeXml(subtitleText)}</text>
    <line x1="72" y1="184" x2="1128" y2="184" stroke="#e5e7eb" stroke-width="2"/>
    <text x="84" y="250" font-family="Consolas, monospace" font-size="22" fill="#24292f">(1) E_k = 1/2 m v^2,  int_0^{+inf} e^{-x^2} dx = sqrt(pi)/2</text>
    <text x="84" y="320" font-family="Consolas, monospace" font-size="22" fill="#24292f">(2) F_vec = q(E_vec + v_vec x B_vec),  S_{sha3} = (2*sqrt(14)+9) m</text>
    <text x="84" y="390" font-family="Consolas, monospace" font-size="22" fill="#24292f">(3) 2KClO3 --(MnO2, Delta)--&gt; 2KCl + 3O2 ^,  Fe3+ + 3OH- -&gt; Fe(OH)3 v</text>
    <text x="84" y="460" font-family="Consolas, monospace" font-size="22" fill="#24292f">(4) |v| = sqrt(v_x^2 + v_y^2),  Price $5.50 ~ $12.80,  Date 2026/11/28</text>
    <rect x="72" y="540" width="1056" height="160" rx="8" fill="#f6f8fa" stroke="#d0d7de" stroke-dasharray="6 6"/>
    <text x="100" y="605" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="18" fill="#4b5563">EquiGrade Formula Overhaul Stress Verification Sheet (Synthetic Local Asset)</text>
    <text x="100" y="645" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="16" fill="#6b7280">Isolated under tmp/formula-stress-data - zero impact on production .data</text>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(filePath);
}

async function copyIfExists(src, dst) {
  try {
    await cp(src, dst, { recursive: true, mode: constants.COPYFILE_FICLONE });
    return true;
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
}

function buildMasterStressTemplateAndData(createdBaseIso) {
  const templateId = "f0000000-0000-4000-a000-000000000001";
  const assetDiskName = "answer-f0000000-0000-4000-a000-000000000001.png";
  const assetUrl = `/api/history-assets/${templateId}/${assetDiskName}`;
  const INLINE_CODE_SAMPLE = "`$a+b$`";

  const questionText = [
    "【跨学科极限公式与 Markdown 对抗综合压测题】（满分 20 分，日期 2026/11/28，Part 2 · Unit 3 · well-known · and/or · snake_case_id）",
    "",
    "(1) 【高等数学与符号结构】求连分式 $y = \\dfrac{1}{1+\\frac{1}{x+\\frac{1}{x^2+1}}}$ 与多重根号 $\\sqrt[3]{\\sqrt{x^2+1}}$ 的值；计算广义积分 $\\int_0^{+\\infty} e^{-x^2}\\,\\mathrm{d}x$、级数 $\\sum_{k=1}^{n}\\frac{1}{k(k+1)}$、连乘 $\\prod_{i=1}^{n}\\left(1+\\frac{1}{i}\\right)$ 与极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$；并讨论分段函数",
    "$$f(x) = \\begin{cases} x^2 + 1, & x \\ge 0 \\\\ -x + 1, & x < 0 \\end{cases}$$",
    "及矩阵行列式 $\\begin{vmatrix} x & y & 1 \\\\ x_1 & y_1 & 1 \\\\ x_2 & y_2 & 1 \\end{vmatrix} = 0$ 在区间 $(-\\infty, -1]\\cup(2, +\\infty)$ 上对高阶项 $a_{n+1}^{(k)}$ 与对偶函数 $f^*(x)$ 的性质。",
    "",
    "(2) 【物理矢量、微积分与量纲】真空中光速 $c = 3.0\\times 10^8\\,\\mathrm{m/s}$，物体受合力 $\\vec{F} = m\\frac{\\mathrm{d}\\vec{v}}{\\mathrm{d}t}$，位移矢量 $\\overrightarrow{AB}$，动量单位 $\\mathrm{kg\\cdot m/s}$，加速度 $a = 9.8\\,\\mathrm{m/s^2}$，电阻 $R = 12\\,\\Omega$，磁通量 $\\Phi = BS\\cos 30^\\circ$，动能定理 $\\Delta E_k = \\frac{1}{2}mv^2 - \\frac{1}{2}mv_0^2$，刹车位移 $S_{刹3} = (2\\sqrt{14}+9)\\,\\mathrm{m}$，劲度系数 20 N/m。",
    "",
    "(3) 【化学方程式与 \\ce / \\pu】配平并书写实验室制氧 $\\ce{2KClO3 ->[\\ce{MnO2}][\\Delta] 2KCl + 3O2 ^}$、弱酸电离平衡 $\\ce{CH3COOH <=> CH3COO- + H+}$、氢氧化物沉淀 $\\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$、有机加成 $\\ce{CH3-CH=CH-CH3 + Br2 -> CH3-CHBr-CHBr-CH3}$ 及核裂变 $\\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + ^{92}_{36}Kr + 3^{1}_{0}n}$，反应热 $\\pu{-89.4 kJ/mol}$。",
    "",
    "(4) 【Markdown 表格/代码/货币防误判】参考实验耗材单价 $10（区间 $5.50 ~ $12.80，整套预算 $100 美元），比例 3/4，1st/2nd/3rd 批次记录；行内代码 `$a+b$` 必须保持代码原文，表格内绝对值与模长如下：",
    "| 物理量 | 表达式 | 范围约束 |",
    "| --- | --- | --- |",
    "| 瞬时速率 | $|v| = \\sqrt{v_x^2 + v_y^2}$ | $x < y$ 且 $y > z$ |",
    "| 矢量模长 | $\\|\\vec{a}\\| = \\sqrt{a_1^2 + a_2^2}$ | $a_1_2$ 与 $a_1 + a_2 = b_1 + b_2$ |"
  ].join("\n");

  const referenceText = [
    "【参考解析与多行推导】",
    "$$\\begin{aligned}",
    "\\int_0^{+\\infty} e^{-x^2}\\,\\mathrm{d}x &= \\frac{\\sqrt{\\pi}}{2} \\\\[4pt]",
    "\\sum_{k=1}^{n} \\frac{1}{k(k+1)} &= 1 - \\frac{1}{n+1} \\\\[4pt]",
    "\\vec{F}_{\\text{合}} &= q(\\vec{E} + \\vec{v}\\times\\vec{B})",
    "\\end{aligned}$$",
    "化学反应：$\\ce{2KClO3 ->[\\ce{MnO2}][\\Delta] 2KCl + 3O2 ^}$，$\\ce{CH3COOH \\rightleftharpoons CH3COO- + H+}$；",
    "矩阵解：$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}\\begin{bmatrix} x \\\\ y \\end{bmatrix} = \\begin{bmatrix} 5 \\\\ 11 \\end{bmatrix}$。"
  ].join("\n");

  const rubric = {
    title: "【压测专项】跨学科极限公式与 Markdown 对抗全集（数学/物理/化学/流式/货币）",
    recognizedQuestionText: questionText,
    recognizedReferenceText: referenceText,
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "physics",
    gradeLevel: "high",
    totalScore: 20,
    warnings: [
      "注意区分货币符号 $10、$5.50 ~ $12.80 与真实行内公式 $v_0 = \\sqrt{2gR}$。",
      "表格单元格内绝对值 $|v|$、范数 $\\|\\vec{a}\\|$ 与行内代码 `$a+b$` 不可互相污染。"
    ],
    subquestions: [
      {
        id: "math-1",
        title: "(1) 数学嵌套分式、根号、微积分、分段函数与矩阵",
        maxScore: 5,
        finalAnswerPolicy: "process_required",
        finalAnswers: [
          {
            expression: String.raw`(-\infty, -1] \cup (2, +\infty)`,
            label: "解集区间"
          },
          {
            expression: String.raw`\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}`,
            label: "高斯积分值"
          }
        ],
        scorePoints: [
          {
            id: "math-1-p1",
            title: "嵌套分式与多重根号化简",
            description: String.raw`化简 $\dfrac{1}{1+\frac{1}{x+\frac{1}{x^2+1}}}$ 与 $\sqrt[3]{\sqrt{x^2+1}} = (x^2+1)^{\frac{1}{6}}$，保留高阶项 $a_{n+1}^{(k)}$ 与对偶 $f^*(x)$。`,
            score: 2,
            type: "formula",
            expected: String.raw`\dfrac{1}{1+\frac{1}{x+\frac{1}{x^2+1}}},\;\sqrt[3]{\sqrt{x^2+1}}`
          },
          {
            id: "math-1-p2",
            title: "分段函数与三阶行列式展开",
            description: String.raw`正确书写 $f(x)=\begin{cases}x^2+1, & x\ge 0 \\ -x+1, & x<0\end{cases}$ 与 $\begin{vmatrix}x & y & 1 \\ x_1 & y_1 & 1 \\ x_2 & y_2 & 1\end{vmatrix}=0$，求得区间 $(-\infty,-1]\cup(2,+\infty)$。`,
            score: 3,
            type: "result",
            expected: String.raw`\begin{cases} x^2+1, & x \ge 0 \\ -x+1, & x < 0 \end{cases}`
          }
        ],
        deductions: [
          {
            id: "math-1-d1",
            reason: String.raw`区间端点开闭错误（将 $(-\infty, -1]\cup(2, +\infty)$ 误写为开区间）`,
            deduct: 1,
            exclusiveGroup: "interval_bound"
          }
        ]
      },
      {
        id: "phys-2",
        title: "(2) 物理矢量、微分方程、电路电磁与中文下标",
        maxScore: 5,
        finalAnswerPolicy: "process_required",
        finalAnswers: [
          {
            expression: String.raw`S_{刹3} = (2\sqrt{14}+9)`,
            unit: String.raw`\mathrm{m}`,
            label: "刹车总位移"
          },
          {
            expression: String.raw`c = 3.0\times 10^8`,
            unit: String.raw`\mathrm{m/s}`,
            label: "真空光速"
          }
        ],
        scorePoints: [
          {
            id: "phys-2-p1",
            title: "动力学微分形式与动能定理",
            description: String.raw`写出 $\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}$、$\Delta E_k = \frac{1}{2}mv^2 - \frac{1}{2}mv_0^2$ 及磁通量 $\Phi = BS\cos 30^\circ$（电阻 $R=12\,\Omega$）。`,
            score: 3,
            type: "formula",
            expected: String.raw`\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t},\;\Delta E_k=\frac{1}{2}mv^2-\frac{1}{2}mv_0^2`
          },
          {
            id: "phys-2-p2",
            title: "物理量纲与刹车位移求解",
            description: String.raw`量纲 $\mathrm{kg\cdot m/s}$、$9.8\,\mathrm{m/s^2}$、20 N/m 规范，求得 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$。`,
            score: 2,
            type: "result",
            expected: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`
          }
        ],
        deductions: []
      },
      {
        id: "chem-3",
        title: "(3) 化学方程式配平、可逆平衡、沉淀气体与同位素",
        maxScore: 5,
        finalAnswerPolicy: "process_required",
        finalAnswers: [
          {
            expression: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`,
            label: "氯酸钾分解"
          },
          {
            expression: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}`,
            label: "离子沉淀方程"
          }
        ],
        scorePoints: [
          {
            id: "chem-3-p1",
            title: "催化加热与可逆电离方程",
            description: String.raw`配平 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$ 及 $\ce{CH3COOH <=> CH3COO- + H+}$，标注反应热 $\pu{-89.4 kJ/mol}$。`,
            score: 3,
            type: "formula",
            expected: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`
          },
          {
            id: "chem-3-p2",
            title: "沉淀离子方程与核反应同位素",
            description: String.raw`正确书写 $\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$ 与 $\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + ^{92}_{36}Kr + 3^{1}_{0}n}$。`,
            score: 2,
            type: "result",
            expected: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}`
          }
        ],
        deductions: [
          {
            id: "chem-3-d1",
            reason: String.raw`漏写气体符号 $\ce{^}$ 或沉淀符号 $\ce{v}$`,
            deduct: 1,
            exclusiveGroup: "chem_arrow"
          }
        ]
      },
      {
        id: "adv-4",
        title: "(4) Markdown 冲突、货币防误判与控制字符容错",
        maxScore: 5,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [
          {
            expression: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
            label: "速率模长"
          }
        ],
        scorePoints: [
          {
            id: "adv-4-p1",
            title: "绝对值、不等式与代码块/货币隔离",
            description: String.raw`保留耗材单价 $10（区间 $5.50 ~ $12.80，总预算 $100 美元）、代码 ${INLINE_CODE_SAMPLE}、标识 snake_case_id、日期 2026/11/28 与 Part 2 / Unit 3 / well-known / and/or，同时正确渲染 $|v|=\sqrt{v_x^2+v_y^2}$ 与 $\|\vec{a}\|\ge 0$。`,
            score: 5,
            type: "text",
            expected: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`
          }
        ],
        deductions: []
      }
    ]
  };

  const makeRecord = (idx, opts) => {
    const pad = String(idx).padStart(12, "0");
    const recId = `f0000000-0000-4000-b000-${pad}`;
    const resId = `f0000000-0000-4000-c000-${pad}`;
    const createdAt = new Date(Date.parse(createdBaseIso) + idx * 60_000).toISOString();
    return {
      id: recId,
      createdAt,
      answerImage: {
        id: `f0000000-0000-4000-d000-${pad}`,
        fileName: `stress-sheet-00${idx}.png`,
        mimeType: "image/png",
        diskName: assetDiskName,
        url: assetUrl,
        sha256: `stress-sha256-00${idx}`
      },
      rubricSnapshot: rubric,
      modelCalls: [],
      artifacts: [],
      humanReview: opts.humanReview,
      result: {
        id: resId,
        studentId: opts.studentId,
        fileName: `stress-sheet-00${idx}.png`,
        score: opts.totalScore,
        maxScore: 20,
        maximumPossibleScore: opts.totalScore,
        scoreResolved: opts.status !== "needs_review",
        scoreResolutionReasons: opts.reviewReasons ?? [],
        status: opts.status,
        reviewReasons: opts.reviewReasons ?? [],
        modelName: "stress-synthetic-v2",
        gradingMode: "vision_direct",
        gradingPipeline: "nextgen_large",
        rubricVersion: 1,
        gradingEngineVersion: "nextgen_v2",
        metrics: {
          ruleCoverage: 1,
          evidenceTraceability: 1,
          autoDecisionRate: opts.status === "needs_review" ? 0.75 : 1,
          ambiguityRate: opts.status === "needs_review" ? 0.25 : 0,
          durationMs: 1420 + idx * 180
        },
        evidence: {
          lines: opts.evidenceLines,
          finalAnswers: [
            { subquestionId: "math-1", lineId: "L1", expression: opts.mathAns, confidence: 0.96 },
            { subquestionId: "phys-2", lineId: "L2", expression: opts.physAns, unit: "m", confidence: 0.95 },
            { subquestionId: "chem-3", lineId: "L3", expression: opts.chemAns, confidence: 0.94 },
            { subquestionId: "adv-4", lineId: "L4", expression: opts.advAns, confidence: 0.97 }
          ],
          ambiguities: opts.status === "needs_review"
            ? [{ lineId: "L2", reason: String.raw`刹车位移下标 $S_{刹3}$ 与 $\sqrt{14}$ 笔迹存在轻微涂改，预算说明含 $100 美元与 snake_case_id。`, scoreImpact: "possible" }]
            : []
        },
        ocrTranscription: {
          blockCount: 4,
          verifiedBlockCount: 4,
          missingBlockIds: [],
          lines: opts.evidenceLines.map((l, i) => ({
            ...l,
            blockId: `blk-0${i + 1}`,
            blockLabel: "formula",
            ocrScore: 0.96
          }))
        },
        nextgenAudit: {
          engineVersion: "nextgen_v2",
          questionType: "large",
          stage1DurationMs: 420,
          visualComposeDurationMs: 120,
          stage2DurationMs: 510,
          stage3DurationMs: opts.status === "needs_review" ? 380 : 0,
          stage1Model: "stress-blind-vision",
          stage2Model: "stress-rubric-judge",
          stage3Model: opts.status === "needs_review" ? "stress-conflict-arbiter" : undefined,
          fastBlankExit: false,
          fastFullCreditExit: opts.totalScore === 20,
          arbiterSubquestionIds: opts.status === "needs_review" ? ["phys-2"] : [],
          crops: [],
          subquestions: [
            {
              subquestionId: "math-1",
              stage1Blind: {
                presence: "confirmed_answer",
                effectiveTranscription: opts.mathAns,
                ambiguousCandidates: [String.raw`\dfrac{1}{1+\frac{1}{x}}`],
                visualClarity: "crystal_clear",
                confidence: 0.96,
                structureSlots: {
                  kind: "fraction",
                  signOrDirection: "+",
                  primaryValueOrMantissa: String.raw`(-\infty,-1]\cup(2,+\infty)`,
                  radicandOrNumerator: String.raw`\sqrt[3]{\sqrt{x^2+1}}`,
                  exponentOrDenominator: String.raw`a_{n+1}^{(k)}`,
                  unit: "",
                  diagramObservation: ""
                },
                inkSegments: [
                  {
                    segmentId: "seg-m1",
                    layer: "active",
                    text: opts.mathAns,
                    latex: opts.mathAns,
                    normalizedBox: [80, 120, 900, 260],
                    pixelRegion: [80, 120, 820, 140],
                    visualNote: String.raw`书写了连分式 $\dfrac{1}{1+\frac{1}{x}}$ 与积分 $\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}$`
                  }
                ]
              },
              stage2Judge: {
                cropObservedAnswer: opts.mathAns,
                agreesWithStage1Blind: true,
                stage1OverrideEvidence: "",
                referencedActiveSegmentIds: ["seg-m1"],
                finalAnswerStatus: opts.mathScore === 5 ? "correct" : "incorrect",
                riskFlags: ["none"],
                confidence: 0.96,
                reason: opts.mathReason
              },
              conflictTriggers: [],
              resolutionStage: "stage2_consensus"
            },
            {
              subquestionId: "phys-2",
              stage1Blind: {
                presence: "confirmed_answer",
                effectiveTranscription: opts.physAns,
                ambiguousCandidates: [String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`],
                visualClarity: opts.status === "needs_review" ? "heavy_alteration" : "crystal_clear",
                confidence: opts.status === "needs_review" ? 0.72 : 0.95,
                structureSlots: {
                  kind: "radical",
                  signOrDirection: "向右为正",
                  primaryValueOrMantissa: String.raw`3.0\times 10^8`,
                  radicandOrNumerator: String.raw`2\sqrt{14}+9`,
                  exponentOrDenominator: String.raw`\frac{\mathrm{d}v}{\mathrm{d}t}`,
                  unit: String.raw`\mathrm{m/s^2}`,
                  diagramObservation: String.raw`夹角 $30^\circ$，磁通量 $\Phi = BS\cos 30^\circ$`
                },
                inkSegments: [
                  {
                    segmentId: "seg-p1",
                    layer: "active",
                    text: opts.physAns,
                    latex: opts.physAns,
                    normalizedBox: [80, 280, 900, 400],
                    pixelRegion: [80, 280, 820, 120],
                    visualNote: String.raw`含矢量 $\vec{F}$、$\overrightarrow{AB}$ 与单位 $\mathrm{kg\cdot m/s}$`
                  },
                  {
                    segmentId: "seg-p2",
                    layer: "struck_out",
                    text: String.raw`v_0 = \sqrt{gR}`,
                    latex: String.raw`v_0 = \sqrt{gR}`,
                    normalizedBox: [80, 280, 400, 340],
                    pixelRegion: [80, 280, 320, 60],
                    visualNote: String.raw`学生自行划除错误初速度 $v_0=\sqrt{gR}$，改写为 $v_0=\sqrt{2gR}$`
                  }
                ]
              },
              stage2Judge: {
                cropObservedAnswer: opts.physAns,
                agreesWithStage1Blind: true,
                stage1OverrideEvidence: "",
                referencedActiveSegmentIds: ["seg-p1"],
                finalAnswerStatus: opts.physScore === 5 ? "correct" : "incorrect",
                riskFlags: opts.status === "needs_review" ? ["alteration_conflict"] : ["none"],
                confidence: opts.status === "needs_review" ? 0.74 : 0.95,
                reason: opts.physReason
              },
              conflictTriggers: opts.status === "needs_review" ? ["stroke_alteration_audit"] : [],
              stage3Arbiter: opts.status === "needs_review"
                ? {
                    resolvedExpression: opts.physAns,
                    finalAnswerStatus: opts.physScore === 5 ? "correct" : "incorrect",
                    confidence: 0.91,
                    requiresHumanReview: true,
                    visualForensicSummary: String.raw`仲裁核对确认最终有效笔迹为 ${opts.physAns}，单位 $\mathrm{m/s^2}$ 与 $R=12\,\Omega$ 均清晰可辨。`
                  }
                : undefined,
              resolutionStage: opts.status === "needs_review" ? "stage3_arbiter" : "stage2_consensus"
            }
          ]
        },
        subquestions: [
          {
            id: "math-1",
            title: "(1) 数学嵌套分式、根号、微积分、分段函数与矩阵",
            score: opts.mathScore,
            maxScore: 5,
            finalAnswerStatus: opts.mathScore === 5 ? "correct" : "incorrect",
            finalAnswerReason: opts.mathReason,
            finalAnswerConfidence: 0.96,
            studentFinalAnswer: opts.mathAns,
            referenceFinalAnswer: String.raw`(-\infty, -1] \cup (2, +\infty)`,
            decisions: [
              {
                subquestionId: "math-1",
                pointId: "math-1-p1",
                status: opts.mathScore >= 2 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L1"],
                evidenceQuote: opts.mathQuote,
                reason: opts.mathReason,
                confidence: 0.96,
                requiresReview: false,
                awardedScore: Math.min(2, opts.mathScore),
                maxScore: 2
              },
              {
                subquestionId: "math-1",
                pointId: "math-1-p2",
                status: opts.mathScore === 5 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L1"],
                evidenceQuote: opts.mathAns,
                reason: opts.mathReason,
                confidence: 0.95,
                requiresReview: false,
                awardedScore: Math.max(0, opts.mathScore - 2),
                maxScore: 3
              }
            ],
            deductions: []
          },
          {
            id: "phys-2",
            title: "(2) 物理矢量、微分方程、电路电磁与中文下标",
            score: opts.physScore,
            maxScore: 5,
            finalAnswerStatus: opts.physScore === 5 ? "correct" : "incorrect",
            finalAnswerReason: opts.physReason,
            finalAnswerConfidence: 0.93,
            studentFinalAnswer: opts.physAns,
            referenceFinalAnswer: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`,
            decisions: [
              {
                subquestionId: "phys-2",
                pointId: "phys-2-p1",
                status: opts.physScore >= 3 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L2"],
                evidenceQuote: opts.physQuote,
                reason: opts.physReason,
                confidence: 0.93,
                requiresReview: opts.status === "needs_review",
                reviewReason: opts.status === "needs_review" ? String.raw`请复核下标 $S_{刹3}$ 与磁通量 $\Phi = BS\cos 30^\circ$` : undefined,
                awardedScore: Math.min(3, opts.physScore),
                maxScore: 3
              },
              {
                subquestionId: "phys-2",
                pointId: "phys-2-p2",
                status: opts.physScore === 5 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L2"],
                evidenceQuote: opts.physAns,
                reason: opts.physReason,
                confidence: 0.92,
                requiresReview: false,
                awardedScore: Math.max(0, opts.physScore - 3),
                maxScore: 2
              }
            ],
            deductions: []
          },
          {
            id: "chem-3",
            title: "(3) 化学方程式配平、可逆平衡、沉淀气体与同位素",
            score: opts.chemScore,
            maxScore: 5,
            finalAnswerStatus: opts.chemScore === 5 ? "correct" : "incorrect",
            finalAnswerReason: opts.chemReason,
            finalAnswerConfidence: 0.94,
            studentFinalAnswer: opts.chemAns,
            referenceFinalAnswer: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`,
            decisions: [
              {
                subquestionId: "chem-3",
                pointId: "chem-3-p1",
                status: opts.chemScore >= 3 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L3"],
                evidenceQuote: opts.chemAns,
                reason: opts.chemReason,
                confidence: 0.94,
                requiresReview: false,
                awardedScore: Math.min(3, opts.chemScore),
                maxScore: 3
              },
              {
                subquestionId: "chem-3",
                pointId: "chem-3-p2",
                status: opts.chemScore === 5 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L3"],
                evidenceQuote: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}`,
                reason: opts.chemReason,
                confidence: 0.94,
                requiresReview: false,
                awardedScore: Math.max(0, opts.chemScore - 3),
                maxScore: 2
              }
            ],
            deductions: []
          },
          {
            id: "adv-4",
            title: "(4) Markdown 冲突、货币防误判与控制字符容错",
            score: opts.advScore,
            maxScore: 5,
            finalAnswerStatus: opts.advScore === 5 ? "correct" : "incorrect",
            finalAnswerReason: opts.advReason,
            finalAnswerConfidence: 0.97,
            studentFinalAnswer: opts.advAns,
            referenceFinalAnswer: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
            decisions: [
              {
                subquestionId: "adv-4",
                pointId: "adv-4-p1",
                status: opts.advScore === 5 ? "satisfied" : "not_satisfied",
                evidenceLineIds: ["L4"],
                evidenceQuote: opts.advAns,
                reason: opts.advReason,
                confidence: 0.97,
                requiresReview: false,
                awardedScore: opts.advScore,
                maxScore: 5
              }
            ],
            deductions: []
          }
        ],
        teacherCommentary: opts.teacherCommentary
      }
    };
  };

  const records = [
    makeRecord(1, {
      studentId: "压测样本 #01（全学科满分）",
      totalScore: 20,
      status: "completed",
      mathScore: 5,
      physScore: 5,
      chemScore: 5,
      advScore: 5,
      mathAns: String.raw`(-\infty, -1] \cup (2, +\infty)`,
      mathQuote: String.raw`\dfrac{1}{1+\frac{1}{x}},\;\sqrt[3]{\sqrt{x^2+1}},\;\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x=\frac{\sqrt{\pi}}{2}`,
      mathReason: String.raw`完整推导连分式 $\dfrac{1}{1+\frac{1}{x+\frac{1}{x^2+1}}}$、级数 $\sum_{k=1}^n\frac{1}{k(k+1)}$、极限 $\lim_{x\to 0}\frac{\sin x}{x}=1$ 及分段函数 $f(x)=\begin{cases}x^2+1,&x\ge 0\\-x+1,&x<0\end{cases}$，得满分。`,
      physAns: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`,
      physQuote: String.raw`\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t},\;\Delta E_k=\frac{1}{2}mv^2-\frac{1}{2}mv_0^2`,
      physReason: String.raw`矢量 $\vec{F}$、$\overrightarrow{AB}$、量纲 $3.0\times 10^8\,\mathrm{m/s}$、$\mathrm{kg\cdot m/s}$、$12\,\Omega$、$\Phi=BS\cos 30^\circ$ 与 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$ 全部准确。`,
      chemAns: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`,
      chemReason: String.raw`正确配平 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$、$\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$、$\ce{CH3COOH <=> CH3COO- + H+}$ 及 $\pu{-89.4 kJ/mol}$。`,
      advAns: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
      advReason: String.raw`单价 $10（区间 $5.50 ~ $12.80，价格 $100 美元）、代码 ${INLINE_CODE_SAMPLE}、Part 2 / Unit 3 / well-known / and/or / snake_case_id / 2026/11/28 / 20 N/m 均未误判，$|v|$ 与 $\|\vec{a}\|$ 排版准确。`,
      evidenceLines: [
        { id: "L1", text: String.raw`\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}`, latex: String.raw`\begin{aligned}\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x &= \frac{\sqrt{\pi}}{2} \\ \sum_{k=1}^n \frac{1}{k(k+1)} &= 1 - \frac{1}{n+1}\end{aligned}`, status: "active", confidence: 0.99 },
        { id: "L2", text: String.raw`\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}, S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, latex: String.raw`\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t},\;S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, status: "active", confidence: 0.98 },
        { id: "L3", text: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`, latex: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`, status: "active", confidence: 0.97 },
        { id: "L4", text: String.raw`|v|=\sqrt{v_x^2+v_y^2}, \|\vec{a}\| \ge 0`, latex: String.raw`|v|=\sqrt{v_x^2+v_y^2},\;\|\vec{a}\|\ge 0`, status: "active", confidence: 0.98 }
      ],
      teacherCommentary: {
        overallComment: String.raw`本卷总分 20/20 分：数学嵌套分式 $\dfrac{1}{1+\frac{1}{x}}$、积分 $\int_0^{+\infty}e^{-x^2}\,\mathrm{d}x=\frac{\sqrt{\pi}}{2}$、物理 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$、化学 $\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$ 全部规范；耗材预算 $5.50 ~ $12.80 与代码 ${INLINE_CODE_SAMPLE} 展示清晰。`,
        strengths: [
          String.raw`多行矩阵 $\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}$ 与分段函数 $\begin{cases} x^2+1, & x\ge 0 \\ -x+1, & x<0 \end{cases}$ 书写工整。`,
          String.raw`物理量纲 $3.0\times 10^8\,\mathrm{m/s}$、$\mathrm{kg\cdot m/s}$、$30^\circ$ 与化学可逆式 $\ce{CH3COOH \rightleftharpoons CH3COO- + H+}$ 零失误。`
        ],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: [],
        basedOnDecisionIds: ["math-1-p1", "phys-2-p1", "chem-3-p1", "adv-4-p1"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    }),
    makeRecord(2, {
      studentId: "压测样本 #02（复核仲裁+损坏控制符+截断评语）",
      totalScore: 13,
      status: "needs_review",
      reviewReasons: [
        String.raw`第(2)问刹车位移 $S_{刹3}$ 存在涂改，且原始 JSON 含控制字符损坏恢复验证项。`,
        String.raw`请核对预算 $100 美元文本与公式 $f^*(x)$ 的边界隔离。`
      ],
      humanReview: {
        status: "suggested_change",
        suggestedScore: 14,
        flaggedSubquestionIds: ["phys-2"],
        reviewNote: String.raw`复核确认手写为 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$ 且 $\Delta E_k = \frac{1}{2}mv^2 - \frac{1}{2}mv_0^2$，单价 $10 美元属背景说明，建议补加 1 分（记录于 2026/11/28，snake_case_id）。`,
        reviewedAt: new Date(Date.parse(createdBaseIso) + 600_000).toISOString()
      },
      mathScore: 3,
      physScore: 3,
      chemScore: 3,
      advScore: 4,
      mathAns: String.raw`(-\infty, -1) \cup (2, +\infty)`,
      mathQuote: "y=" + "\f" + "rac{1}{1+" + "\t" + "frac{1}{x}}",
      mathReason: String.raw`区间端点闭括号遗漏，将 $(-\infty,-1]\cup(2,+\infty)$ 误写为 $(-\infty,-1)\cup(2,+\infty)$；另测试旧安全 token [[LATEX_BS]]frac{1}{2}mv^2。`,
      physAns: String.raw`S_{刹3}=(2\sqrt{13}+9)\,\mathrm{m}`,
      physQuote: String.raw`v_B^2=2gx\\v_B=\sqrt{2gx}`,
      physReason: String.raw`微分方程 $\frac{\mathrm{d}v}{\mathrm{d}t}=a$ 正确，但根号内常数算错，由 $\sqrt{14}$ 误算为 $\sqrt{13}$，单位 $9.8\,\mathrm{m/s^2}$ 与 20 N/m 正确。`,
      chemAns: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2}`,
      chemReason: String.raw`化学配平正确但漏写气体上升箭头 $\ce{^}$；弱酸电离 $\ce{CH3COOH \rightleftharpoons CH3COO- + H+}$ 正确。`,
      advAns: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
      advReason: String.raw`保留区间 $5.50 ~ $12.80、$x < y$ 且 $y > z$、Part 2 / well-known / 1st / 2nd / 3rd。`,
      evidenceLines: [
        { id: "L1", text: String.raw`(-\infty,-1)\cup(2,+\infty)`, latex: String.raw`(-\infty,-1)\cup(2,+\infty)`, status: "active", confidence: 0.94 },
        { id: "L2", text: String.raw`S_{刹3}=(2\sqrt{13}+9) m`, latex: String.raw`\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}\\S_{刹3}=(2\sqrt{13}+9)\,\mathrm{m}`, status: "uncertain", confidence: 0.72, alternatives: [String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`] },
        { id: "L3", text: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2}`, latex: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2}`, status: "active", confidence: 0.93 },
        { id: "L4", text: String.raw`|v|=\sqrt{v_x^2+v_y^2}`, latex: String.raw`|v|=\sqrt{v_x^2+v_y^2}`, status: "active", confidence: 0.96 }
      ],
      teacherCommentary: {
        // Deliberately embeds the real production truncated-formula pattern mined from `.data/history-records/bba96338`!
        overallComment: String.raw`本卷总分 13/20 分：(1) 得 3/5 分（区间端点误写，未得 $\frac{5v_0^2}{49\mu…）；(2) 得 3/5 分（虽列出 $\frac{\mathrm{d}v}{\mathrm{d}t}=a$，但位移算得 $S_{刹3}=(2\sqrt{13}+9)\,\mathrm{m}$）；(3) 得 3/5 分（$\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$ 漏气标）。`,
        strengths: [
          String.raw`正确使用动能定理 $\Delta E_k = W_{\text{合}}$ 与全希腊字母符号 $\alpha,\beta,\gamma,\theta,\lambda,\mu,\omega,\Phi,\Omega$。`
        ],
        lostPoints: [
          {
            subquestionId: "math-1",
            pointId: "math-1-p2",
            scoreLost: 2,
            reason: String.raw`端点 $-1$ 应取闭区间 $(-\infty, -1]\cup(2, +\infty)$。`,
            evidenceLineIds: ["L1"]
          },
          {
            subquestionId: "chem-3",
            pointId: "chem-3-p1",
            scoreLost: 2,
            reason: String.raw`氧气产物漏标气体符号 $\ce{O2 ^}$，且沉淀 $\ce{Fe(OH)3 v}$ 未配平系数 $3\ce{OH-}$。`,
            evidenceLineIds: ["L3"]
          }
        ],
        auditConcerns: [
          {
            subquestionId: "phys-2",
            pointId: "phys-2-p2",
            kind: "uncertain_evidence",
            reason: String.raw`手写根号 $\sqrt{14}$ 与 $\sqrt{13}$ 涂改重叠，已拉起 Stage 3 视觉仲裁。`,
            evidenceLineIds: ["L2"]
          }
        ],
        reviewItems: [String.raw`确认第(2)问 $S_{刹3}$ 根号内数字为 $14$ 还是 $13$。`],
        basedOnDecisionIds: ["math-1-p2", "phys-2-p2", "chem-3-p1"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    }),
    makeRecord(3, {
      studentId: "压测样本 #03（区间端点错误+漏沉淀符号）",
      totalScore: 14,
      status: "completed",
      mathScore: 3,
      physScore: 5,
      chemScore: 3,
      advScore: 3,
      mathAns: String.raw`(-\infty, -1) \cup (2, +\infty)`,
      mathQuote: String.raw`\begin{vmatrix} x & y & 1 \\ x_1 & y_1 & 1 \\ x_2 & y_2 & 1 \end{vmatrix} = 0`,
      mathReason: String.raw`行列式展开正确，但解集漏掉 $-1$ 闭端点。`,
      physAns: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`,
      physQuote: String.raw`\Phi = BS\cos 30^\circ,\;R = 12\,\Omega`,
      physReason: String.raw`物理推导严密，结果精确。`,
      chemAns: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3}`,
      chemReason: String.raw`漏写沉淀箭头 $\ce{v}$。`,
      advAns: String.raw`\|v\| = \sqrt{v_x^2 + v_y^2}`,
      advReason: String.raw`绝对值与范数表达基本正确，遗漏单价 $10 与 $5.50 ~ $12.80 说明。`,
      evidenceLines: [
        { id: "L1", text: String.raw`(-\infty,-1)\cup(2,+\infty)`, latex: String.raw`(-\infty,-1)\cup(2,+\infty)`, status: "active", confidence: 0.96 },
        { id: "L2", text: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, latex: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, status: "active", confidence: 0.97 },
        { id: "L3", text: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3}`, latex: String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3}`, status: "active", confidence: 0.95 },
        { id: "L4", text: String.raw`\|v\| = \sqrt{v_x^2 + v_y^2}`, latex: String.raw`\|v\| = \sqrt{v_x^2 + v_y^2}`, status: "active", confidence: 0.95 }
      ],
      teacherCommentary: {
        overallComment: String.raw`本卷总分 14/20 分：物理部分满分，数学区间 $(-\infty,-1]\cup(2,+\infty)$ 边界疏漏，化学 $\ce{Fe(OH)3 v}$ 漏沉淀符号。`,
        strengths: [String.raw`矢量 $\overrightarrow{AB}$ 与 $3.0\times 10^8\,\mathrm{m/s}$ 运算规范。`],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: [],
        basedOnDecisionIds: ["math-1-p2", "chem-3-p2"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    }),
    makeRecord(4, {
      studentId: "压测样本 #04（化学平衡与物理量纲失分）",
      totalScore: 11,
      status: "completed",
      mathScore: 4,
      physScore: 2,
      chemScore: 2,
      advScore: 3,
      mathAns: String.raw`(-\infty, -1] \cup (2, +\infty)`,
      mathQuote: String.raw`\lim_{x\to 0}\frac{\sin x}{x} = 1,\;\prod_{i=1}^n\left(1+\frac{1}{i}\right)=n+1`,
      mathReason: String.raw`极限与连乘化简正确，高阶项 $a_{n+1}^{(k)}$ 推导略简。`,
      physAns: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`,
      physQuote: String.raw`\Delta E_k = \frac{1}{2}mv^2`,
      physReason: String.raw`动能定理漏减初动能 $\frac{1}{2}mv_0^2$，且遗漏第一段匀速位移 $9\,\mathrm{m}$。`,
      chemAns: String.raw`\ce{CH3COOH -> CH3COO- + H+}`,
      chemReason: String.raw`弱电解质电离误用单向箭头 ` + "`->`" + String.raw`，应使用可逆号 $\ce{<=>}$。`,
      advAns: String.raw`|v| = v_x + v_y`,
      advReason: String.raw`误将矢量合成速率写作标量相加，应为 $|v| = \sqrt{v_x^2 + v_y^2}$。`,
      evidenceLines: [
        { id: "L1", text: String.raw`(-\infty,-1]\cup(2,+\infty)`, latex: String.raw`(-\infty,-1]\cup(2,+\infty)`, status: "active", confidence: 0.96 },
        { id: "L2", text: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`, latex: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`, status: "active", confidence: 0.95 },
        { id: "L3", text: String.raw`\ce{CH3COOH -> CH3COO- + H+}`, latex: String.raw`\ce{CH3COOH -> CH3COO- + H+}`, status: "active", confidence: 0.96 },
        { id: "L4", text: String.raw`|v| = v_x + v_y`, latex: String.raw`|v| = v_x + v_y`, status: "active", confidence: 0.95 }
      ],
      teacherCommentary: {
        overallComment: String.raw`本卷总分 11/20 分：数学良好，物理遗漏初动能 $\frac{1}{2}mv_0^2$，化学弱酸电离未使用 $\ce{<=>}$。`,
        strengths: [String.raw`区间 $(-\infty,-1]\cup(2,+\infty)$ 判断准确。`],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: [],
        basedOnDecisionIds: ["phys-2-p1", "chem-3-p1"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    }),
    makeRecord(5, {
      studentId: "压测样本 #05（优秀一题多解）",
      totalScore: 20,
      status: "completed",
      mathScore: 5,
      physScore: 5,
      chemScore: 5,
      advScore: 5,
      mathAns: String.raw`(-\infty, -1] \cup (2, +\infty)`,
      mathQuote: String.raw`\begin{aligned*} y &= \dfrac{1}{1+\frac{1}{x}} \\ f^*(x) &= \sup_y\{x\cdot y - f(y)\} \end{aligned*}`,
      mathReason: String.raw`采用勒让德变换 $f^*(x)$ 与无编号 ` + "`aligned*`" + String.raw` 推导，步骤简洁优雅。`,
      physAns: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`,
      physQuote: String.raw`\oint_L \vec{E}\cdot\mathrm{d}\vec{l} = -\frac{\mathrm{d}\Phi_B}{\mathrm{d}t}`,
      physReason: String.raw`物理图像面积法与微积分法双验证，满分。`,
      chemAns: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`,
      chemReason: String.raw`有机结构简式 $\ce{CH3-CH=CH-CH3}$ 与核裂变 $\ce{^{235}_{92}U}$ 配平全对。`,
      advAns: String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
      advReason: String.raw`所有表格、货币与公式零混淆。`,
      evidenceLines: [
        { id: "L1", text: String.raw`(-\infty,-1]\cup(2,+\infty)`, latex: String.raw`(-\infty,-1]\cup(2,+\infty)`, status: "active", confidence: 0.99 },
        { id: "L2", text: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, latex: String.raw`S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}`, status: "active", confidence: 0.99 },
        { id: "L3", text: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`, latex: String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`, status: "active", confidence: 0.98 },
        { id: "L4", text: String.raw`|v|=\sqrt{v_x^2+v_y^2}`, latex: String.raw`|v|=\sqrt{v_x^2+v_y^2}`, status: "active", confidence: 0.99 }
      ],
      teacherCommentary: {
        overallComment: String.raw`本卷总分 20/20 分：极佳范卷，兼顾高等数学、物理量纲与化学反应规范。`,
        strengths: [String.raw`运用 $\operatorname*{argmin}_{x\in\mathbb{R}}$ 与 $f^*(x)$ 等高阶表达准确无误。`],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: [],
        basedOnDecisionIds: ["math-1-p1", "phys-2-p1"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    }),
    makeRecord(6, {
      studentId: "压测样本 #06（低分典型错因）",
      totalScore: 6,
      status: "completed",
      mathScore: 1,
      physScore: 2,
      chemScore: 1,
      advScore: 2,
      mathAns: String.raw`(-1, 2)`,
      mathQuote: String.raw`\sqrt[3]{\sqrt{x^2+1}} = (x^2+1)^{1/5}`,
      mathReason: String.raw`指数运算法则误将 $\frac{1}{3}\times\frac{1}{2}$ 算作 $\frac{1}{5}$，区间方向取反。`,
      physAns: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`,
      physQuote: String.raw`v_0^2 = 2aS`,
      physReason: String.raw`漏算匀速阶段 $9\,\mathrm{m}$，且把单位 $\mathrm{m/s^2}$ 错写为 $\mathrm{m/s}$。`,
      chemAns: String.raw`\ce{CH3COOH -> CH3COO- + H+}`,
      chemReason: String.raw`误把弱酸可逆电离写作强电解质完全电离。`,
      advAns: String.raw`|v| = v_x + v_y`,
      advReason: String.raw`把二维速度矢量模长误作标量求和。`,
      evidenceLines: [
        { id: "L1", text: String.raw`(-1, 2)`, latex: String.raw`(-1, 2)`, status: "active", confidence: 0.94 },
        { id: "L2", text: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`, latex: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`, status: "active", confidence: 0.95 },
        { id: "L3", text: String.raw`\ce{CH3COOH -> CH3COO- + H+}`, latex: String.raw`\ce{CH3COOH -> CH3COO- + H+}`, status: "active", confidence: 0.95 },
        { id: "L4", text: String.raw`|v| = v_x + v_y`, latex: String.raw`|v| = v_x + v_y`, status: "active", confidence: 0.95 }
      ],
      teacherCommentary: {
        overallComment: String.raw`本卷总分 6/20 分：需重点强化根式指数 $\sqrt[3]{\sqrt{x^2+1}}=(x^2+1)^{\frac{1}{6}}$、动能定理 $\Delta E_k=\frac{1}{2}mv^2-\frac{1}{2}mv_0^2$ 与可逆号 $\ce{<=>}$。`,
        strengths: [],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: [],
        basedOnDecisionIds: ["math-1-p1", "phys-2-p2", "chem-3-p1", "adv-4-p1"],
        status: "completed",
        modelName: "stress-synthetic-v2",
        version: "1"
      }
    })
  ];

  const latestAt = records[records.length - 1].createdAt;

  const l2Briefing = {
    schemaVersion: 2,
    templateId,
    generatedAt: latestAt,
    basedOnSampleCount: records.length,
    basedOnRevision: `v2:n=${records.length}:rv=1:latest=${latestAt}`,
    modelName: "stress-analytics-v2",
    routeKey: "cohort_learning_analytics",
    durationMs: 2840,
    executiveSummary: String.raw`全班共 6 份有效压测样本，均分 14.0/20 分（得分率 70%）。核心失分集中在三处：① 数学集合区间 $(-\infty, -1]\cup(2, +\infty)$ 闭端点疏漏与嵌套根号 $\sqrt[3]{\sqrt{x^2+1}}$ 指数误算；② 物理动能定理 $\Delta E_k = \frac{1}{2}mv^2 - \frac{1}{2}mv_0^2$ 遗漏初动能项及刹车位移 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$ 漏段；③ 化学弱酸电离 $\ce{CH3COOH <=> CH3COO- + H+}$ 误写单箭头与 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$ 漏气标。背景说明中的货币 $10、$5.50 ~ $12.80、价格 $100 美元、代码 ${INLINE_CODE_SAMPLE}、Part 2 / Unit 3 / well-known / snake_case_id / 2026/11/28 / 20 N/m 均须原样清晰呈现。`,
    commonWeaknesses: [
      {
        competencyKey: "symbolic_algebra_and_extrema",
        specificWeaknessTitle: String.raw`高阶嵌套分式 $\dfrac{1}{1+\frac{1}{x}}$、多重根号与区间端点闭性失误`,
        evidenceSummary: String.raw`6 份样本中有 3 人在第(1)问失分，将 $(-\infty, -1]\cup(2, +\infty)$ 误写为开区间或把 $\sqrt[3]{\sqrt{x^2+1}}$ 错化简为 $(x^2+1)^{1/5}$。`,
        affectedStudentCount: 3,
        teachingPrescription: String.raw`板书演示连分式自底向上通分与根式指数相乘 $\left((x^2+1)^{\frac{1}{2}}\right)^{\frac{1}{3}}=(x^2+1)^{\frac{1}{6}}$，结合分段函数 $f(x)=\begin{cases}x^2+1,&x\ge 0\\-x+1,&x<0\end{cases}$ 逐一检验端点等号。`
      },
      {
        competencyKey: "unit_scale_and_dimension",
        specificWeaknessTitle: String.raw`物理量纲 $\mathrm{kg\cdot m/s}$、$\mathrm{m/s^2}$ 与多过程位移 $S_{刹3}$ 漏段`,
        evidenceSummary: String.raw`有 3 人漏减初动能 $\frac{1}{2}mv_0^2$ 或遗漏刹车前匀速位移 $9\,\mathrm{m}$，并将加速度单位 $\mathrm{m/s^2}$ 错写为 $\mathrm{m/s}$。`,
        affectedStudentCount: 3,
        teachingPrescription: String.raw`强调矢量微分式 $\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}$ 与量纲守恒核查（如光速 $3.0\times 10^8\,\mathrm{m/s}$、磁通量 $\Phi=BS\cos 30^\circ$、电阻 $12\,\Omega$、劲度系数 20 N/m）。`
      },
      {
        competencyKey: "experiment_condition_judgment",
        specificWeaknessTitle: String.raw`化学可逆号 $\ce{<=>}$ 与气体 $\ce{^}$ / 沉淀 $\ce{v}$ 符号漏标`,
        evidenceSummary: String.raw`有 4 人在 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$、$\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$ 或 $\ce{CH3COOH <=> CH3COO- + H+}$ 处扣分。`,
        affectedStudentCount: 4,
        teachingPrescription: String.raw`课堂建立「配平—条件—可逆—气沉淀—热效应 $\pu{-89.4 kJ/mol}$」五步核验清单，对照核裂变 $\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + ^{92}_{36}Kr + 3^{1}_{0}n}$ 核对质量数与电荷数守恒。`
      }
    ],
    subquestionInsights: [
      {
        subquestionId: "math-1",
        questionEssenceAndOptionMap: String.raw`本问综合考查连分式 $\dfrac{1}{1+\frac{1}{x+\frac{1}{x^2+1}}}$、广义积分 $\int_0^{+\infty}e^{-x^2}\,\mathrm{d}x=\frac{\sqrt{\pi}}{2}$、级数裂项 $\sum_{k=1}^n\frac{1}{k(k+1)}=1-\frac{1}{n+1}$、极限 $\lim_{x\to 0}\frac{\sin x}{x}=1$、三阶行列式 $\begin{vmatrix}x&y&1\\x_1&y_1&1\\x_2&y_2&1\end{vmatrix}=0$ 与对偶函数 $f^*(x)$。`,
        stepBottleneckGuidance: String.raw`核心卡点在分段函数边界判别与高阶项 $a_{n+1}^{(k)}$ 递推下标对齐。`,
        boardContrastLatex: String.raw`\text{错：}\sqrt[3]{\sqrt{x^2+1}}=(x^2+1)^{\frac15},\quad x\in(-\infty,-1)\cup(2,+\infty)\\[4pt]\text{对：}\sqrt[3]{\sqrt{x^2+1}}=(x^2+1)^{\frac16},\quad f(x)=\begin{cases}x^2+1, & x\ge 0 \\ -x+1, & x<0\end{cases}\\[4pt]\text{核验：}\int_0^{+\infty}e^{-x^2}\,\mathrm{d}x=\frac{\sqrt{\pi}}{2},\quad \sum_{k=1}^n\frac{1}{k(k+1)}=1-\frac{1}{n+1}`,
        clusterReviews: [
          {
            clusterRank: 1,
            observedExpression: String.raw`(-\infty, -1) \cup (2, +\infty)`,
            shortErrorTag: "端点闭区间漏等号",
            whyWrong: String.raw`忽略了分母非零与分子可取零的差异，将 $x=-1$ 误排除在解集 $(-\infty,-1]\cup(2,+\infty)$ 之外。`,
            howToLeadBack: String.raw`把 $x=-1$ 直接代回不等式检验，用数轴实心点与空心点对比演示。`
          }
        ],
        processReviews: [
          {
            processRank: 1,
            quoteLatex: String.raw`\sqrt[3]{\sqrt{x^2+1}} = (x^2+1)^{1/5}`,
            whyWrong: String.raw`混淆了指数相乘与相加规则，误算 $\frac{1}{3}+\frac{1}{2}$。`,
            howToLeadBack: String.raw`板书 $(a^m)^n=a^{mn}$ 与 $a^m\cdot a^n=a^{m+n}$ 并排对比。`
          }
        ]
      },
      {
        subquestionId: "phys-2",
        questionEssenceAndOptionMap: String.raw`串联动力学微分式 $\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}$、洛伦兹力 $\vec{F}_{\text{合}}=q(\vec{E}+\vec{v}\times\vec{B})$、磁通量 $\Phi=BS\cos 30^\circ$、电阻 $R=12\,\Omega$ 与多段刹车位移 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$。`,
        stepBottleneckGuidance: String.raw`重点防范 $\Delta E_k=\frac{1}{2}mv^2-\frac{1}{2}mv_0^2$ 漏减初动能与单位 $\mathrm{m/s^2}$、$\mathrm{kg\cdot m/s}$ 混淆。`,
        boardContrastLatex: String.raw`\text{错：}\Delta E_k=\frac12mv^2,\quad S_{刹3}=2\sqrt{14}\,\mathrm{m}\\[4pt]\text{对：}\Delta E_k=\frac12mv^2-\frac12mv_0^2,\quad S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}\\[4pt]\text{矢量与量纲：}\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t},\quad c=3.0\times 10^8\,\mathrm{m/s},\quad \Phi=BS\cos 30^\circ`,
        clusterReviews: [
          {
            clusterRank: 1,
            observedExpression: String.raw`S_{刹3}=2\sqrt{14}\,\mathrm{m}`,
            shortErrorTag: "漏算反应匀速位移",
            whyWrong: String.raw`只计算了匀减速段 $2\sqrt{14}\,\mathrm{m}$，漏加反应时间内匀速前进的 $9\,\mathrm{m}$。`,
            howToLeadBack: String.raw`画出 $v\text{-}t$ 梯形图，标出矩形面积 $9\,\mathrm{m}$ 与三角形减速面积 $2\sqrt{14}\,\mathrm{m}$。`
          }
        ],
        processReviews: []
      },
      {
        subquestionId: "chem-3",
        questionEssenceAndOptionMap: String.raw`涵盖无机催化分解 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$、弱电解质电离 $\ce{CH3COOH <=> CH3COO- + H+}$、沉淀离子反应 $\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$、有机烯烃加成 $\ce{CH3-CH=CH-CH3}$ 与核裂变同位素 $\ce{^{235}_{92}U}$。`,
        stepBottleneckGuidance: String.raw`区分强/弱电解质箭头方向，检查 $\ce{^}$、$\ce{v}$ 与电荷守恒。`,
        boardContrastLatex: String.raw`\text{错：}\ce{CH3COOH -> CH3COO- + H+},\quad \ce{Fe^{3+} + 3OH- -> Fe(OH)3}\\[4pt]\text{对：}\ce{CH3COOH <=> CH3COO- + H+},\quad \ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}\\[4pt]\text{催化制氧：}\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^},\quad \Delta H = \pu{-89.4 kJ/mol}`,
        clusterReviews: [
          {
            clusterRank: 1,
            observedExpression: String.raw`\ce{CH3COOH -> CH3COO- + H+}`,
            shortErrorTag: "弱酸电离误写单箭头",
            whyWrong: String.raw`醋酸为弱电解质，在水中部分电离，必须使用可逆号 $\ce{<=>}$。`,
            howToLeadBack: String.raw`结合电离常数 $K_a = \frac{c(\ce{H+})c(\ce{CH3COO-})}{c(\ce{CH3COOH})}$ 强化动态平衡观念。`
          }
        ],
        processReviews: []
      },
      {
        subquestionId: "adv-4",
        questionEssenceAndOptionMap: String.raw`验证 Markdown 表格内绝对值 $|v|=\sqrt{v_x^2+v_y^2}$、范数 $\|\vec{a}\|\ge 0$、不等式 $x < y$ 且 $y > z$、单价 $10（区间 $5.50 ~ $12.80，价格 $100 美元）、代码 ${INLINE_CODE_SAMPLE} 以及 Part 2 / Unit 3 / well-known / and/or / snake_case_id / 2026/11/28 / 3/4 / 20 N/m 的无污染混排。`,
        boardContrastLatex: String.raw`\text{标量误用：}|v|=v_x+v_y\\[4pt]\text{矢量模长：}|v|=\sqrt{v_x^2+v_y^2},\quad \|\vec{a}\|=\sqrt{a_1^2+a_2^2}\ge 0`,
        clusterReviews: [],
        processReviews: []
      }
    ],
    lectureScript: [
      {
        stepOrder: 1,
        segmentTitle: String.raw`嵌套分式、多重根号与分段函数边界辨析`,
        suggestedMinutes: 6,
        priority: "critical",
        dataEvidence: String.raw`第(1)问 3/6 人失分，主要集中在 $(-\infty,-1]\cup(2,+\infty)$ 端点与 $\sqrt[3]{\sqrt{x^2+1}}$。`,
        boardAction: String.raw`板书展示 $\dfrac{1}{1+\frac{1}{x}}$、$\begin{cases}x^2+1,&x\ge 0\\-x+1,&x<0\end{cases}$ 与 $\begin{pmatrix}1&2\\3&4\end{pmatrix}$。`
      },
      {
        stepOrder: 2,
        segmentTitle: String.raw`动能定理 $\Delta E_k$、量纲 $\mathrm{kg\cdot m/s}$ 与刹车位移 $S_{刹3}$`,
        suggestedMinutes: 6,
        priority: "critical",
        dataEvidence: String.raw`第(2)问 3/6 人遗漏匀速段 $9\,\mathrm{m}$ 或初动能 $\frac{1}{2}mv_0^2$。`,
        boardAction: String.raw`对照 $\vec{F}=m\frac{\mathrm{d}\vec{v}}{\mathrm{d}t}$、$\Phi=BS\cos 30^\circ$ 与 $S_{刹3}=(2\sqrt{14}+9)\,\mathrm{m}$ 逐项检验量纲。`
      },
      {
        stepOrder: 3,
        segmentTitle: String.raw`化学方程式 $\ce{2KClO3}$、可逆平衡 $\ce{<=>}$ 与沉淀气体标记`,
        suggestedMinutes: 5,
        priority: "moderate",
        dataEvidence: String.raw`第(3)问 4/6 人在 $\ce{<=>}$、$\ce{^}$ 或 $\ce{v}$ 上出现格式失误。`,
        boardAction: String.raw`齐写 $\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$ 与 $\ce{CH3COOH <=> CH3COO- + H+}$，强调用 $\pu{-89.4 kJ/mol}$ 标注焓变。`
      }
    ],
    variantExercises: [
      {
        title: String.raw`同构变式一：广义积分、矩阵特征值与物理阻尼衰减`,
        targetedWeakness: String.raw`多重根号、积分换元与物理矢量微分方程联立`,
        problemStatementLatex: String.raw`已知质量 $m=2\,\mathrm{kg}$ 的滑块受阻尼力 $\vec{F}=-k\vec{v}$（$k=20\,\mathrm{N/m}$ 等效系数），初始速度 $v_0=4\,\mathrm{m/s}$，且满足特征行列式 $\begin{vmatrix}\lambda-2 & 1 \\ 1 & \lambda-2\end{vmatrix}=0$；实验器材单价 $10（区间 $5.50 ~ $12.80）。求 $\int_0^{+\infty} v_0 e^{-\alpha t}\,\mathrm{d}t$ 与特征值集合。`,
        referenceAnswerLatex: String.raw`x_{\text{总}} = \frac{v_0}{\alpha},\quad \lambda \in \{1, 3\}`,
        keyAnalysisLatex: String.raw`由 $\frac{\mathrm{d}v}{\mathrm{d}t}=-\alpha v$ 积分得 $v(t)=v_0 e^{-\alpha t}$，故 $x_{\text{总}}=\int_0^{+\infty}v_0 e^{-\alpha t}\,\mathrm{d}t=\frac{v_0}{\alpha}$；行列式 $(\lambda-2)^2-1=0\Rightarrow\lambda\in\{1,3\}$。`
      },
      {
        title: String.raw`同构变式二：化学平衡移动与离子沉淀综合`,
        targetedWeakness: String.raw`可逆符号 $\ce{<=>}$、沉淀 $\ce{v}$ 与气体 $\ce{^}$ 规范书写`,
        problemStatementLatex: String.raw`在恒温 $\pu{298.15 K}$ 条件下，向 $\ce{CH3COOH}$ 溶液中滴加 $\ce{NaOH}$ 并通入 $\ce{CO2}$，请写出醋酸电离平衡方程及 $\ce{CaCO3}$ 与稀盐酸反应的离子方程式。`,
        referenceAnswerLatex: String.raw`\ce{CH3COOH <=> CH3COO- + H+},\quad \ce{CaCO3 + 2H+ -> Ca^{2+} + H2O + CO2 ^}`,
        keyAnalysisLatex: String.raw`醋酸为弱酸不可拆且须写可逆号 $\ce{<=>}$；$\ce{CaCO3}$ 难溶保留化学式，产物 $\ce{CO2 ^}$ 标气体箭头。`
      }
    ]
  };

  const template = {
    id: templateId,
    title: rubric.title,
    totalScore: rubric.totalScore,
    builtIn: false,
    createdAt: createdBaseIso,
    updatedAt: latestAt,
    questionText,
    referenceText,
    rubric,
    questionImages: [],
    referenceImages: [],
    imageStorageKind: "figures_only",
    records: [],
    recordsShardFile: `history-records/${templateId}.json`,
    cachedGradingCount: records.length,
    cachedRecordCount: records.length
  };

  return { template, records, l2Briefing, assetDiskName };
}

async function main() {
  console.log(`[seed-formula-stress] source (read-only): ${sourceDataDir}`);
  console.log(`[seed-formula-stress] target (isolated):  ${targetDataDir}`);

  // Clean and recreate target dir
  await rm(targetDataDir, { recursive: true, force: true });
  await mkdir(path.join(targetDataDir, "history-records"), { recursive: true });
  await mkdir(path.join(targetDataDir, "history-assets"), { recursive: true });
  await mkdir(path.join(targetDataDir, "learning-analytics"), { recursive: true });

  // Copy minimal runtime config files (read-only from source)
  for (const cfgFile of ["master.key", "model-config.enc.json", "product-mode.json"]) {
    await copyIfExists(path.join(sourceDataDir, cfgFile), path.join(targetDataDir, cfgFile));
  }

  // Curated set of real production templates to preserve alongside synthetic stress data:
  // - 4 templates with authentic L2 learning-analytics caches
  // - 2 templates with real-world formula edge cases (truncated overallComment + damaged \r control char)
  // - 1 built-in pipeline fixture
  const KEEP_REAL_TEMPLATE_IDS = new Set([
    "43de5ef4-e0e6-4f25-aa04-976a52f889ea",
    "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    "fa8f8055-aec7-4ec7-956e-9bb2be632cf8",
    "6e4e5525-1da2-4e42-a7d4-1aea3828b86b",
    "bba96338-43a7-40a0-8e1f-74d7e46793fa",
    "ace13df0-f239-4e07-8fe4-c2b18e8bdd7a",
    "00000000-0000-4000-8000-000000000001"
  ]);
  const MAX_REAL_RECORDS_PER_TEMPLATE = 12;

  const preservedTemplates = [];
  let copiedAssetsCount = 0;

  try {
    const rawHistory = JSON.parse(await readFile(path.join(sourceDataDir, "history.json"), "utf8"));
    for (const tpl of rawHistory.templates ?? []) {
      if (!KEEP_REAL_TEMPLATE_IDS.has(tpl.id)) continue;

      // Copy template question/reference images if present
      for (const img of [...(tpl.questionImages ?? []), ...(tpl.referenceImages ?? [])]) {
        if (!img?.diskName) continue;
        const srcAsset = path.join(sourceDataDir, "history-assets", tpl.id, img.diskName);
        const dstAsset = path.join(targetDataDir, "history-assets", tpl.id, img.diskName);
        await mkdir(path.dirname(dstAsset), { recursive: true });
        if (await copyIfExists(srcAsset, dstAsset)) copiedAssetsCount += 1;
      }

      // Copy curated shard records (prioritizing records with interesting/dirty formulas)
      let shardRecords = [];
      if (tpl.recordsShardFile) {
        const shardSrc = path.join(sourceDataDir, tpl.recordsShardFile);
        try {
          const parsedShard = JSON.parse(await readFile(shardSrc, "utf8"));
          const allRecs = Array.isArray(parsedShard) ? parsedShard : (parsedShard.records ?? []);
          // Pin known baseline defect records (e.g. #13 `.transcript-original` & literal `\n`) plus truncated/damaged records
          const PINNED_RECORD_IDS = new Set([
            "1b7424ee-475c-4a80-8f08-6f2dcb4bfebc",
            "64c8"
          ]);
          const pinned = allRecs.filter((r) => PINNED_RECORD_IDS.has(r?.id) || String(r?.id ?? "").startsWith("64c8"));
          const prioritized = allRecs.filter((r) => {
            const s = JSON.stringify(r?.result?.teacherCommentary ?? "") + JSON.stringify(r?.result?.evidence?.lines ?? "");
            return s.includes("…") || /[\u0008\f\r]/.test(s) || s.includes("\\\\\\\\") || s.includes("\\\\n");
          });
          const seenIds = new Set();
          const chosen = [];
          for (const rec of [...pinned, ...prioritized, ...allRecs]) {
            if (chosen.length >= MAX_REAL_RECORDS_PER_TEMPLATE) break;
            if (!rec?.id || seenIds.has(rec.id)) continue;
            seenIds.add(rec.id);
            chosen.push(rec);
          }
          shardRecords = chosen;
          const shardDst = path.join(targetDataDir, tpl.recordsShardFile);
          await mkdir(path.dirname(shardDst), { recursive: true });
          await writeFile(
            shardDst,
            JSON.stringify({ version: 1, templateId: tpl.id, records: chosen }, null, 2),
            "utf8"
          );
          const shardStat = await stat(shardDst);
          tpl.cachedRecordCount = chosen.length;
          tpl.cachedGradingCount = chosen.length;
          tpl.cachedShardSize = String(shardStat.size);
          tpl.cachedShardMtimeNs = String(shardStat.mtimeMs * 1e6);
        } catch (err) {
          if (!err || err.code !== "ENOENT") throw err;
        }
      } else if (Array.isArray(tpl.records)) {
        shardRecords = tpl.records;
      }

      // Copy answer images only for the chosen records
      for (const rec of shardRecords) {
        const diskName = rec?.answerImage?.diskName;
        if (!diskName) continue;
        const srcAsset = path.join(sourceDataDir, "history-assets", tpl.id, diskName);
        const dstAsset = path.join(targetDataDir, "history-assets", tpl.id, diskName);
        await mkdir(path.dirname(dstAsset), { recursive: true });
        if (await copyIfExists(srcAsset, dstAsset)) copiedAssetsCount += 1;
      }

      // Copy matching L2 learning-analytics cache if present
      const laSrc = path.join(sourceDataDir, "learning-analytics", `${tpl.id}.json`);
      const laDst = path.join(targetDataDir, "learning-analytics", `${tpl.id}.json`);
      await copyIfExists(laSrc, laDst);

      preservedTemplates.push(tpl);
    }
  } catch (err) {
    console.warn(`[seed-formula-stress] Warning reading source .data (${err.message}); continuing with stress data only.`);
  }

  // Build and inject the Master Cross-Subject Formula Stress Template + Records + Non-Stale L2 Briefing
  const createdBaseIso = "2026-11-28T08:00:00.000Z";
  const master = buildMasterStressTemplateAndData(createdBaseIso);

  // Create synthetic clean answer sheet PNG
  const masterAssetDir = path.join(targetDataDir, "history-assets", master.template.id);
  await mkdir(masterAssetDir, { recursive: true });
  await createStressSheetPng(
    path.join(masterAssetDir, master.assetDiskName),
    "EquiGrade Formula Overhaul — Cross-Subject Stress Sample",
    "Math / Physics / Chemistry / Markdown / Currency / Streaming Verification"
  );

  // Write master shard
  const masterShardPath = path.join(targetDataDir, master.template.recordsShardFile);
  await writeFile(
    masterShardPath,
    JSON.stringify({ version: 1, templateId: master.template.id, records: master.records }, null, 2),
    "utf8"
  );
  const masterShardStat = await stat(masterShardPath);
  master.template.cachedShardSize = String(masterShardStat.size);
  master.template.cachedShardMtimeNs = String(masterShardStat.mtimeMs * 1e6);

  // Write master L2 learning-analytics cache
  await writeFile(
    path.join(targetDataDir, "learning-analytics", `${master.template.id}.json`),
    JSON.stringify(master.l2Briefing, null, 2),
    "utf8"
  );

  // Write combined history.json with stress template placed FIRST
  const finalHistory = {
    templates: [master.template, ...preservedTemplates]
  };
  await writeFile(path.join(targetDataDir, "history.json"), JSON.stringify(finalHistory, null, 2), "utf8");

  console.log(
    JSON.stringify(
      {
        ok: true,
        targetDataDir,
        stressTemplateId: master.template.id,
        stressRecordIds: master.records.map((r) => r.id),
        preservedRealTemplateCount: preservedTemplates.length,
        copiedRealAssetsCount: copiedAssetsCount,
        routesToInspect: [
          "/",
          "/templates",
          `/templates/${master.template.id}`,
          "/history",
          `/history/${master.records[0].id}`,
          `/history/${master.records[1].id}`,
          "/analytics",
          `/analytics/${master.template.id}`,
          `/analytics-print/${master.template.id}/full_report`
        ]
      },
      null,
      2
    )
  );
}

await main().catch((err) => {
  console.error("[seed-formula-stress] Failed:", err);
  process.exitCode = 1;
});
