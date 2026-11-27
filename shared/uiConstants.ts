import type { PluginAccent, PluginPhase, PluginPosition, UiFontFamily, UiMonoFontFamily, WindowMaterial, MotionIntensity } from "./electron.js";
import type { SystemLogEntry } from "./types.js";

/**
 * 跨端共享的 UI/策略常量。
 * 此前在 electron/plugins/runtime.ts、electron/main.ts、src/DesktopApp.tsx、src/App.tsx
 * 中重复定义；统一在此维护，避免样式与白名单漂移。
 */

/** 答卷图片安全上限（字节）。主进程、渲染进程与流水线读图路径共用。 */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_RUBRIC_MATERIAL_IMAGES = 10;

/** Teacher workspace hierarchy; semantic colors remain independent of the chosen accent. */
export const teacherUiTokens = {
  "--teacher-text": "#17233b",
  "--teacher-muted": "#59697e",
  "--teacher-success-text": "#087b58",
  "--teacher-warning-text": "#87520d",
  "--teacher-error-text": "#b33643",
  "--teacher-neutral-surface": "#f3f5f8",
  "--teacher-disabled-text": "#8993a2",
  "--teacher-warning-surface": "#fff5dd",
  "--teacher-score-xl": "36px",
  "--teacher-score-md": "18px",
  "--teacher-score-list": "16px",
  "--teacher-task-title": "16px",
  "--teacher-control-height": "36px"
} as const;

export const pluginAccents: PluginAccent[] = ["teal", "blue", "green", "graphite"];
export const pluginPositions: PluginPosition[] = ["bottom-right", "bottom-left"];
export const windowMaterials: WindowMaterial[] = ["solid", "mica", "acrylic"];
export const motionIntensities: MotionIntensity[] = ["off", "comfortable", "lively"];
export const uiFontFamilies: UiFontFamily[] = ["system", "inter", "noto-sans-sc", "source-han-sans", "microsoft-yahei"];
export const uiMonoFontFamilies: UiMonoFontFamily[] = ["cascadia", "consolas", "system"];
export const uiFontWeights = [400, 500, 600, 700] as const;

export const pluginThemes: Record<PluginAccent, { accent: string; hover: string; soft: string; ring: string }> = {
  teal: { accent: "#0ca678", hover: "#099268", soft: "rgba(12,166,120,.10)", ring: "rgba(12,166,120,.16)" },
  blue: { accent: "#3b5bdb", hover: "#2b4acb", soft: "rgba(59,91,219,.10)", ring: "rgba(59,91,219,.16)" },
  green: { accent: "#12b886", hover: "#0ca678", soft: "rgba(18,184,134,.10)", ring: "rgba(18,184,134,.16)" },
  graphite: { accent: "#334155", hover: "#1e293b", soft: "rgba(51,65,85,.10)", ring: "rgba(51,65,85,.16)" }
};

export const pluginFontStacks: Record<UiFontFamily, string> = {
  system: '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", sans-serif',
  inter: '"Segoe UI Variable Text", Inter, "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", sans-serif',
  "noto-sans-sc": '"Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei UI", sans-serif',
  "source-han-sans": '"Segoe UI Variable Text", "Source Han Sans SC", "思源黑体", "Noto Sans SC", "Microsoft YaHei UI", sans-serif',
  "microsoft-yahei": '"Segoe UI Variable Text", "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif'
};

export const pluginMonoFontStacks: Record<UiMonoFontFamily, string> = {
  cascadia: '"Cascadia Code", "Cascadia Mono", "Noto Sans SC", Consolas, monospace',
  consolas: 'Consolas, "Cascadia Mono", "Noto Sans SC", monospace',
  system: 'ui-monospace, "Cascadia Code", Consolas, "Noto Sans SC", monospace'
};

/** 流水线阶段的中文标签（插件悬浮窗与桌面端共用）。 */
export const pluginPhaseLabels: Record<PluginPhase, string> = {
  disconnected: "未连接",
  handshaking: "连接中",
  idle: "待机",
  preflight: "页面检查",
  ready: "已就绪",
  extracting: "读取答卷",
  grading: "模型批改",
  writing_score: "写入分数",
  submitting: "提交分数",
  verifying: "校验提交",
  navigating_next: "进入下一份",
  completed: "批次完成",
  skipped: "跳过当前",
  paused: "已暂停",
  failed: "异常"
};

/** 系统日志作用域的中文标签。 */
export const systemLogScopeLabels: Record<SystemLogEntry["scope"], string> = {
  rubric: "评分标准",
  grading: "答卷批改",
  equivalence: "答案判定审计",
  scoring: "规则计分",
  storage: "数据保存",
  model: "模型调用",
  system: "系统"
};
