import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  ZoomIn
} from "lucide-react";
import type { ModelConfigInput } from "../shared/types";
import {
  getDefaultQuestionTypeForMode,
  getGradingFlowPreset,
  getInitialStepForMode,
  getNextPlayableStep,
  getPrevPlayableStep,
  getStageStatus,
  resolveGradingFlowEngineMode,
  type GradingFlowPreset,
  type GradingFlowQuestionType,
  type GradingFlowScenarioId,
  type GradingFlowScenarioSpec,
  type GradingFlowStageIcon
} from "./gradingFlowDemoModel";
import "./gradingFlowDemo.css";

export interface GradingFlowDemoProps {
  workflow?: ModelConfigInput["largeQuestionWorkflow"];
  stagedLayoutEngine?: ModelConfigInput["stagedLayoutEngine"];
  gradingWorkflowVersion?: ModelConfigInput["gradingWorkflowVersion"];
  nextgenBlindPerceptionEnabled?: ModelConfigInput["nextgenBlindPerceptionEnabled"];
}

const STAGE_STATE_LABELS = {
  active: "当前",
  done: "完成",
  pending: "待运行",
  skipped: "本卷跳过"
} as const;

type NavDirection = "forward" | "backward";
type AccentPalette = { primary: string; soft: string; border: string };

const ACCENT_HEX: Record<GradingFlowPreset["accent"], AccentPalette> = {
  emerald: { primary: "#047857", soft: "#ecfdf5", border: "rgba(5, 150, 105, 0.35)" },
  cobalt: { primary: "#2b4acb", soft: "#eef2ff", border: "rgba(59, 91, 219, 0.35)" },
  slate: { primary: "#1e293b", soft: "#f1f5f9", border: "rgba(51, 65, 85, 0.3)" },
  indigo: { primary: "#4338ca", soft: "#eef2ff", border: "rgba(79, 70, 229, 0.35)" }
};

function renderStageIcon(icon: GradingFlowStageIcon) {
  switch (icon) {
    case "scan":
      return <ScanSearch size={13} />;
    case "crop":
      return <Crop size={13} />;
    case "loupe":
      return <ZoomIn size={13} />;
    case "shield":
      return <ShieldCheck size={13} />;
  }
}

function detectReducedMotion(el: HTMLDivElement | null): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.dataset.reduceMotion === "true") return true;
  if (el?.closest('[data-reduce-motion="true"]')) return true;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** 复用同一套手写路径确保原卷区、局部切图与 4× 微距视窗保持一致笔迹 */
function Handwritten18Crossed({ strokeColor, slashColor }: { strokeColor: string; slashColor: string }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M280 96 L283 93 L281 122" stroke={strokeColor} strokeWidth="2.1" />
      <path
        d="M297 106 C289 103 290 93 298 93 C306 93 306 103 298 106 C288 109 288 122 298 122 C307 122 307 109 298 106"
        stroke={strokeColor}
        strokeWidth="2.1"
      />
      <path d="M273 121 L312 91" stroke={slashColor} strokeWidth="1.9" />
      <path d="M275 125 L314 95" stroke={slashColor} strokeWidth="1.9" />
    </g>
  );
}

function Handwritten15({ strokeColor }: { strokeColor: string }) {
  return (
    <g fill="none" stroke={strokeColor} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M342 96 L345 93 L343 122" />
      <path d="M369 94 L355 94 L354 106 C363 103 372 108 370 117 C368 123 356 123 353 119" />
    </g>
  );
}

function SecurityLockChain({ xStart, yStart, width }: { xStart: number; yStart: number; width: number }) {
  const pillW = Math.floor((width - 22) / 3);
  const items = ["指纹核对 ✓", "网页写分 ✓", "提交回读 ✓"];
  const staggerClasses = ["gfd-stagger-1", "gfd-stagger-2", "gfd-stagger-3"] as const;
  return (
    <g className="gfd-stagger-2">
      <text x={xStart} y={yStart} fill="#64748b" fontSize="10" fontWeight="650">
        防串卷三重核验后写分提交：
      </text>
      {items.map((label, idx) => {
        const px = xStart + idx * (pillW + 11);
        return (
          <g key={label} className={staggerClasses[idx]}>
            <rect
              x={px}
              y={yStart + 9}
              width={pillW}
              height="26"
              rx="6"
              fill="#f8fafc"
              stroke="rgba(5, 150, 105, 0.35)"
            />
            <text
              x={px + pillW / 2}
              y={yStart + 25.5}
              textAnchor="middle"
              fill="#047857"
              fontSize="10"
              fontWeight="700"
            >
              {label}
            </text>
            {idx < items.length - 1 && (
              <text x={px + pillW + 5.5} y={yStart + 25.5} textAnchor="middle" fill="#94a3b8" fontSize="10.5">
                →
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

interface StageCanvasProps {
  preset: GradingFlowPreset;
  scenario: GradingFlowScenarioSpec;
  activeStep: number;
  navDirection: NavDirection;
  transitionTick: number;
  reducedMotion: boolean;
  accentStyle: AccentPalette;
  uid: string;
}

function SmallQuestionOpticalStage({
  preset,
  scenario,
  activeStep,
  navDirection,
  transitionTick,
  reducedMotion,
  accentStyle,
  uid
}: StageCanvasProps) {
  const dotPatternId = `gfd-s-dots-${uid}`;
  const paperClipId = `gfd-s-paper-${uid}`;
  const scanGradId = `gfd-s-scan-${uid}`;
  const coneGradId = `gfd-s-cone-${uid}`;

  const hasAlt = scenario.slot2HasAlteration;
  const slot3Answered = scenario.slot3Answered === true;
  const slot3AnswerText = scenario.slot3AnswerText ?? "AC";
  const focusSlot2 = hasAlt && (activeStep === 1 || activeStep === 2);
  const slot2InkXOffset = hasAlt ? 0 : -26;
  const slot2RedBoxX = hasAlt ? 335 : 309;
  const slot2RedBoxW = 46;
  const slot2BadgeX = slot2RedBoxX + slot2RedBoxW - 26;
  const currentStage = preset.stages[activeStep] ?? preset.stages[0];
  const panelKey = `s-${scenario.id}-${activeStep}-${transitionTick}`;
  const panelAnimClass = `gfd-panel-enter ${navDirection === "backward" ? "dir-backward" : "dir-forward"}`;

  return (
    <svg
      className="gfd-svg"
      viewBox="0 0 880 248"
      role="img"
      aria-label={`小题批改动态演示第 ${currentStage.code} 步：${currentStage.title}`}
    >
      <defs>
        <pattern id={dotPatternId} width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="0.85" fill="#cbd5e1" opacity="0.55" />
        </pattern>
        <clipPath id={paperClipId}>
          <rect x="24" y="58" width="516" height="124" rx="8" />
        </clipPath>
        <linearGradient id={scanGradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0" />
          <stop offset="50%" stopColor="#3b82f6" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={coneGradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#ef4444" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.06" />
        </linearGradient>
      </defs>

      <rect x="0" y="0" width="880" height="248" fill="#f8fafd" />
      <rect x="0" y="0" width="880" height="248" fill={`url(#${dotPatternId})`} />

      {/* 左侧顶栏图例 + 引擎场景标识 */}
      <g>
        <rect
          x="24"
          y="22"
          width="13"
          height="10"
          rx="1.5"
          fill="none"
          stroke="#2563eb"
          strokeWidth="1.4"
          strokeDasharray="3 2"
        />
        <text x="42" y="31" fill="#334155" fontSize="10.5" fontWeight="600">
          印刷作答区
        </text>

        <rect x="110" y="22" width="13" height="10" rx="1.5" fill="none" stroke="#dc2626" strokeWidth="1.5" />
        <text x="128" y="31" fill="#334155" fontSize="10.5" fontWeight="600">
          手写墨迹框
        </text>

        {hasAlt && (
          <g>
            <line x1="198" y1="32" x2="208" y2="22" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
            <line x1="202" y1="32" x2="212" y2="22" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
            <text x="217" y="31" fill="#b45309" fontSize="10.5" fontWeight="650">
              划改剥离
            </text>
          </g>
        )}

        <rect
          x="366"
          y="17"
          width="174"
          height="20"
          rx="10"
          fill={accentStyle.soft}
          stroke={accentStyle.border}
          strokeWidth="1"
        />
        <text x="453" y="30.5" textAnchor="middle" fill={accentStyle.primary} fontSize="10.2" fontWeight="700">
          {preset.sheetBannerTag}
        </text>
      </g>

      {/* 光学投影引导线（绕避第 (3) 空白空，仅连接第 (2) 存疑空与右侧放大镜） */}
      {focusSlot2 && (
        <g key={`s-ray-${scenario.id}-${activeStep === 1 ? "in" : "keep"}`}>
          <polygon className="gfd-svg-cone" points="544,46 574,32 574,220 544,227" fill={`url(#${coneGradId})`} />
          <path
            className="gfd-svg-ray"
            d="M 381 90 L 398 90 Q 405 90 405 83 L 405 53 Q 405 46 412 46 L 552 46 L 574 32"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.45"
            opacity="0.78"
          />
          <path
            className="gfd-svg-ray"
            d="M 381 126 L 398 126 Q 405 126 405 133 L 405 220 Q 405 227 412 227 L 552 227 L 574 220"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.45"
            opacity="0.78"
          />
          <circle cx="381" cy="90" r="2.6" fill="#2563eb" />
          <circle cx="381" cy="126" r="2.6" fill="#2563eb" />
        </g>
      )}

      {/* 极速直通光束 */}
      {!hasAlt && (activeStep === 1 || activeStep === 3) && (
        <g key={`s-fast-ray-${activeStep}`}>
          <line className="gfd-svg-ray" x1="540" y1="120" x2="572" y2="120" stroke="#059669" strokeWidth="2.2" />
          <polygon points="569,115 576,120 569,125" fill="#059669" />
        </g>
      )}

      {/* 模拟小题物理答卷纸条 */}
      <g>
        <rect
          x="24"
          y="58"
          width="516"
          height="124"
          rx="8"
          fill="#ffffff"
          stroke="rgba(15, 23, 42, 0.14)"
          strokeWidth="1"
        />

        <text x="38" y="122" fill="#0f172a" fontSize="16" fontWeight="800">
          12.
        </text>
        <text x="64" y="122" fill="#475569" fontSize="12" fontWeight="600">
          (6分)
        </text>

        {/* 空位 (1) */}
        <g className="gfd-dim-transition" opacity={focusSlot2 ? 0.45 : 1}>
          <text x="112" y="122" fill="#334155" fontSize="12.5" fontWeight="700">
            (1)
          </text>
          <line x1="138" y1="128" x2="228" y2="128" stroke="#64748b" strokeWidth="1.4" />
          <g fill="none" stroke="#0f172a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M163 94 L161 122 C161 94 181 92 179 102 C178 108 164 108 162 108 C164 108 183 108 181 118 C179 124 162 123 161 121" />
            <path d="M189 94 L188 122 C209 122 208 93 189 94" />
          </g>
          <rect
            className={activeStep === 0 ? "gfd-svg-box-draw" : undefined}
            x="136"
            y="81"
            width="94"
            height="56"
            rx="3"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <rect x="136" y="67" width="28" height="14" rx="2.5" fill="#2563eb" />
          <text x="150" y="77.2" textAnchor="middle" fill="#ffffff" fontSize="9.2" fontWeight="750">
            区(1)
          </text>
          <rect x="155" y="87" width="60" height="43" rx="2.5" fill="none" stroke="#dc2626" strokeWidth="1.8" />
          <rect x="189" y="73" width="26" height="14" rx="2.5" fill="#dc2626" />
          <text x="202" y="83.2" textAnchor="middle" fill="#ffffff" fontSize="9" fontWeight="750">
            墨迹
          </text>
        </g>

        {/* 空位 (2) */}
        <g>
          <text x="242" y="122" fill="#334155" fontSize="12.5" fontWeight="700">
            (2)
          </text>
          <line x1="266" y1="128" x2="396" y2="128" stroke="#64748b" strokeWidth="1.4" />
          {hasAlt && (
            <Handwritten18Crossed
              strokeColor={activeStep >= 2 ? "#94a3b8" : "#64748b"}
              slashColor={activeStep === 2 ? "#dc2626" : "#d97706"}
            />
          )}
          <g transform={`translate(${slot2InkXOffset}, 0)`}>
            <Handwritten15 strokeColor="#0f172a" />
          </g>
          <rect
            className={activeStep === 0 ? "gfd-svg-box-draw" : undefined}
            x="264"
            y="81"
            width="134"
            height="56"
            rx="3"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <rect x="264" y="67" width="28" height="14" rx="2.5" fill="#2563eb" />
          <text x="278" y="77.2" textAnchor="middle" fill="#ffffff" fontSize="9.2" fontWeight="750">
            区(2)
          </text>
          <rect
            x={slot2RedBoxX}
            y="87"
            width={slot2RedBoxW}
            height="43"
            rx="2.5"
            fill={focusSlot2 ? "rgba(220, 38, 38, 0.06)" : "none"}
            stroke="#dc2626"
            strokeWidth={focusSlot2 ? "2.3" : "1.8"}
          />
          <rect x={slot2BadgeX} y="73" width="26" height="14" rx="2.5" fill="#dc2626" />
          <text x={slot2BadgeX + 13} y="83.2" textAnchor="middle" fill="#ffffff" fontSize="9" fontWeight="750">
            墨迹
          </text>
        </g>

        {/* 空位 (3) —— 空白或全对清晰样例作答 */}
        <g className="gfd-dim-transition" opacity={focusSlot2 ? 0.45 : 1}>
          <text x="413" y="122" fill="#334155" fontSize="12.5" fontWeight="700">
            (3)
          </text>
          <line x1="434" y1="128" x2="524" y2="128" stroke="#64748b" strokeWidth="1.4" />
          {slot3Answered && (
            <g fill="none" stroke="#0f172a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M453 122 L463 94 L473 122 M457 113 L469 113" />
              <path d="M500 98 C492 92 480 96 480 108 C480 120 492 124 500 118" />
            </g>
          )}
          <rect
            className={activeStep === 0 ? "gfd-svg-box-draw" : undefined}
            x="432"
            y="81"
            width="94"
            height="56"
            rx="3"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <rect x="432" y="67" width="28" height="14" rx="2.5" fill="#2563eb" />
          <text x="446" y="77.2" textAnchor="middle" fill="#ffffff" fontSize="9.2" fontWeight="750">
            区(3)
          </text>
          {slot3Answered ? (
            <>
              <rect x="448" y="87" width="58" height="43" rx="2.5" fill="none" stroke="#dc2626" strokeWidth="1.8" />
              <rect x="480" y="73" width="26" height="14" rx="2.5" fill="#dc2626" />
              <text x="493" y="83.2" textAnchor="middle" fill="#ffffff" fontSize="9" fontWeight="750">
                墨迹
              </text>
            </>
          ) : (
            <text x="479" y="114" textAnchor="middle" fill="#94a3b8" fontSize="10" fontWeight="600">
              无手写墨迹
            </text>
          )}
        </g>

        {/* 第 1 步单次扫描光带（完成后静止于居中定位准线） */}
        {activeStep === 0 && (
          <g clipPath={`url(#${paperClipId})`} key={`s-scan-${panelKey}`}>
            {!reducedMotion && (
              <rect
                className="gfd-svg-scan-once"
                x="24"
                y="58"
                width="54"
                height="124"
                fill={`url(#${scanGradId})`}
              />
            )}
            <g className={!reducedMotion ? "gfd-reticle-settle" : undefined} opacity="0.72">
              <rect x="278" y="58" width="36" height="124" fill={`url(#${scanGradId})`} />
              <line
                x1="296"
                y1="60"
                x2="296"
                y2="180"
                stroke="#2563eb"
                strokeWidth="1.15"
                strokeDasharray="3 3"
                opacity="0.55"
              />
            </g>
          </g>
        )}
      </g>

      {/* 答卷底部分流锁定胶囊行 */}
      {activeStep >= 1 && (
        <g key={`s-pills-${scenario.id}`} className="gfd-pill-pop">
          <rect x="136" y="192" width="94" height="21" rx="10.5" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
          <text x="183" y="206" textAnchor="middle" fill="#047857" fontSize="10.2" fontWeight="700">
            ✓ BD · 已锁定
          </text>

          {hasAlt && activeStep < 3 ? (
            <g key="s-slot2-amber" className="gfd-pill-pop">
              <rect x="275" y="192" width="112" height="21" rx="10.5" fill="#fffbeb" stroke="rgba(217, 119, 6, 0.45)" />
              <text x="331" y="206" textAnchor="middle" fill="#b45309" fontSize="10.2" fontWeight="750">
                ↻ 仅裁本空复核
              </text>
            </g>
          ) : (
            <g key="s-slot2-green" className="gfd-pill-pop">
              <rect x="275" y="192" width="112" height="21" rx="10.5" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
              <text x="331" y="206" textAnchor="middle" fill="#047857" fontSize="10.2" fontWeight="700">
                {hasAlt ? "✓ 核准 15 · 定案" : "✓ 15 · 已锁定"}
              </text>
            </g>
          )}

          {slot3Answered ? (
            <>
              <rect x="432" y="192" width="94" height="21" rx="10.5" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
              <text x="479" y="206" textAnchor="middle" fill="#047857" fontSize="10.2" fontWeight="700">
                ✓ {slot3AnswerText} · 已锁定
              </text>
            </>
          ) : (
            <>
              <rect x="432" y="192" width="94" height="21" rx="10.5" fill="#f1f5f9" stroke="rgba(100, 116, 139, 0.28)" />
              <text x="479" y="206" textAnchor="middle" fill="#475569" fontSize="10.2" fontWeight="700">
                — 未答 · 已锁定
              </text>
            </>
          )}
        </g>
      )}

      {/* 右侧动态上下文检视窗 */}
      <g>
        <rect
          x="574"
          y="16"
          width="290"
          height="216"
          rx="12"
          fill="#ffffff"
          stroke={focusSlot2 ? "rgba(37, 99, 235, 0.38)" : "rgba(15, 23, 42, 0.12)"}
          strokeWidth="1.2"
        />

        <g key={panelKey} className={panelAnimClass}>
          {activeStep === 0 && (
            <g>
              <circle cx="596" cy="36" r="4" fill={accentStyle.primary} />
              <text x="606" y="40" fill="#0f172a" fontSize="12.8" fontWeight="750">
                首轮识别产物
              </text>
              <rect x="780" y="26" width="68" height="19" rx="9.5" fill={accentStyle.soft} />
              <text x="814" y="39" textAnchor="middle" fill={accentStyle.primary} fontSize="10" fontWeight="700">
                3 个作答位
              </text>
              <line x1="590" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-stagger-1">
                <rect x="590" y="63" width="258" height="34" rx="7" fill="#f8fafc" stroke="rgba(15, 23, 42, 0.08)" />
                <text x="602" y="84" fill="#2563eb" fontSize="11" fontWeight="750">
                  (1)
                </text>
                <text x="628" y="84" fill="#0f172a" fontSize="13" fontWeight="750">
                  BD
                </text>
                <rect x="774" y="70" width="64" height="20" rx="10" fill="#eef2ff" />
                <text x="806" y="83.5" textAnchor="middle" fill="#3b5bdb" fontSize="10" fontWeight="700">
                  手写清晰
                </text>
              </g>

              <g className="gfd-stagger-2">
                <rect
                  x="590"
                  y="104"
                  width="258"
                  height="34"
                  rx="7"
                  fill={hasAlt ? "#fffdf6" : "#f8fafc"}
                  stroke={hasAlt ? "rgba(217, 119, 6, 0.3)" : "rgba(15, 23, 42, 0.08)"}
                />
                <text x="602" y="125" fill="#2563eb" fontSize="11" fontWeight="750">
                  (2)
                </text>
                {hasAlt ? (
                  <g>
                    <text x="628" y="125" fill="#94a3b8" fontSize="12" textDecoration="line-through">
                      18
                    </text>
                    <text x="649" y="125" fill="#0f172a" fontSize="13" fontWeight="750">
                      → 15
                    </text>
                    <rect x="774" y="111" width="64" height="20" rx="10" fill="#fef3c7" />
                    <text x="806" y="124.5" textAnchor="middle" fill="#b45309" fontSize="10" fontWeight="700">
                      发现划改
                    </text>
                  </g>
                ) : (
                  <g>
                    <text x="628" y="125" fill="#0f172a" fontSize="13" fontWeight="750">
                      15
                    </text>
                    <rect x="774" y="111" width="64" height="20" rx="10" fill="#eef2ff" />
                    <text x="806" y="124.5" textAnchor="middle" fill="#3b5bdb" fontSize="10" fontWeight="700">
                      手写清晰
                    </text>
                  </g>
                )}
              </g>

              <g className="gfd-stagger-3">
                <rect x="590" y="145" width="258" height="34" rx="7" fill="#f8fafc" stroke="rgba(15, 23, 42, 0.08)" />
                <text x="602" y="166" fill={slot3Answered ? "#2563eb" : "#64748b"} fontSize="11" fontWeight="750">
                  (3)
                </text>
                {slot3Answered ? (
                  <>
                    <text x="628" y="166" fill="#0f172a" fontSize="13" fontWeight="750">
                      {slot3AnswerText}
                    </text>
                    <rect x="774" y="152" width="64" height="20" rx="10" fill="#eef2ff" />
                    <text x="806" y="165.5" textAnchor="middle" fill="#3b5bdb" fontSize="10" fontWeight="700">
                      手写清晰
                    </text>
                  </>
                ) : (
                  <>
                    <text x="628" y="166" fill="#64748b" fontSize="12">
                      无有效手写墨迹
                    </text>
                    <rect x="774" y="152" width="64" height="20" rx="10" fill="#f1f5f9" />
                    <text x="806" y="165.5" textAnchor="middle" fill="#475569" fontSize="10" fontWeight="700">
                      空白未答
                    </text>
                  </>
                )}
              </g>

              <g className="gfd-stagger-3">
                <rect x="590" y="190" width="258" height="28" rx="7" fill={accentStyle.soft} />
                <text x="719" y="207.5" textAnchor="middle" fill={accentStyle.primary} fontSize="10.2" fontWeight="650">
                  {preset.stage1FooterNote}
                </text>
              </g>
            </g>
          )}

          {activeStep === 1 && (
            <g>
              <circle cx="596" cy="36" r="4" fill={accentStyle.primary} />
              <text x="606" y="40" fill="#0f172a" fontSize="12.8" fontWeight="750">
                空位锁定与切图
              </text>
              <rect x="780" y="26" width="68" height="19" rx="9.5" fill={hasAlt ? "#fef3c7" : "#ecfdf5"} />
              <text
                x="814"
                y="39"
                textAnchor="middle"
                fill={hasAlt ? "#b45309" : "#047857"}
                fontSize="10"
                fontWeight="750"
              >
                {hasAlt ? "仅传 1 空" : "全空已锁"}
              </text>
              <line x1="590" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-stagger-1">
                <rect x="590" y="64" width="258" height="54" rx="8" fill="#f8fafc" stroke="rgba(15, 23, 42, 0.08)" />
                <text x="601" y="81" fill="#475569" fontSize="10.2" fontWeight="700">
                  已就地锁定（免重复送图）
                </text>
                {hasAlt ? (
                  <g>
                    <rect x="601" y="89" width="102" height="21" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="652" y="103" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                      ✓ 第 (1) 空 BD
                    </text>
                    <rect x="712" y="89" width="118" height="21" rx="6" fill="#f1f5f9" stroke="rgba(100, 116, 139, 0.25)" />
                    <text x="771" y="103" textAnchor="middle" fill="#475569" fontSize="10" fontWeight="700">
                      — 第 (3) 空 未答
                    </text>
                  </g>
                ) : (
                  <g>
                    <rect x="599" y="89" width="76" height="21" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="637" y="103" textAnchor="middle" fill="#047857" fontSize="9.8" fontWeight="700">
                      ✓ (1) BD
                    </text>
                    <rect x="681" y="89" width="76" height="21" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="719" y="103" textAnchor="middle" fill="#047857" fontSize="9.8" fontWeight="700">
                      ✓ (2) 15
                    </text>
                    <rect
                      x="763"
                      y="89"
                      width="76"
                      height="21"
                      rx="6"
                      fill={slot3Answered ? "#ecfdf5" : "#f1f5f9"}
                      stroke={slot3Answered ? "rgba(5, 150, 105, 0.3)" : "rgba(100, 116, 139, 0.25)"}
                    />
                    <text x="801" y="103" textAnchor="middle" fill={slot3Answered ? "#047857" : "#475569"} fontSize="9.8" fontWeight="700">
                      {slot3Answered ? `✓ (3) ${slot3AnswerText}` : "— (3) 空"}
                    </text>
                  </g>
                )}
              </g>

              <g className="gfd-stagger-2">
                {hasAlt ? (
                  <g>
                    <rect x="590" y="128" width="258" height="90" rx="8" fill="#fffdf6" stroke="rgba(217, 119, 6, 0.4)" />
                    <rect x="602" y="146" width="96" height="54" rx="5" fill="#ffffff" stroke="#dc2626" strokeWidth="1.6" />
                    <g transform="translate(393, 86.6) scale(0.8)">
                      <Handwritten18Crossed strokeColor="#94a3b8" slashColor="#d97706" />
                      <Handwritten15 strokeColor="#0f172a" />
                    </g>
                    <text x="710" y="152" fill="#0f172a" fontSize="11.5" fontWeight="750">
                      第 (2) 空局部切图
                    </text>
                    <text x="710" y="170" fill="#64748b" fontSize="10.2">
                      仅截取有效笔迹局部
                    </text>
                    <rect x="710" y="182" width="124" height="22" rx="6" fill="#fef3c7" />
                    <text x="772" y="196.5" textAnchor="middle" fill="#b45309" fontSize="10" fontWeight="750">
                      {preset.stage2CropButtonLabel}
                    </text>
                  </g>
                ) : (
                  <g>
                    <rect x="590" y="128" width="258" height="90" rx="8" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
                    <circle cx="719" cy="151" r="11" fill="#059669" />
                    <path
                      d="M714 151 L717.5 154.5 L724.5 147.5"
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <text x="719" y="179" textAnchor="middle" fill="#047857" fontSize="12.5" fontWeight="800">
                      {preset.fastPassSealTitle}
                    </text>
                    <text x="719" y="199" textAnchor="middle" fill="#065f46" fontSize="10.2" fontWeight="600">
                      {preset.fastPassSealSub}
                    </text>
                  </g>
                )}
              </g>
            </g>
          )}

          {activeStep === 2 && (
            <g>
              <circle cx="596" cy="36" r="4" fill="#dc2626" />
              <text x="606" y="40" fill="#0f172a" fontSize="11.5" fontWeight="750">
                {preset.stage3InspectorTitle}
              </text>
              <rect x="774" y="26" width="74" height="19" rx="9.5" fill="#fff1f2" stroke="rgba(220, 38, 38, 0.25)" />
              <text x="811" y="39" textAnchor="middle" fill="#dc2626" fontSize="9.8" fontWeight="750">
                {preset.stage3InspectorBadge}
              </text>
              <line x1="590" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-loupe-focus">
                <rect x="590" y="62" width="258" height="114" rx="8" fill="#f8fafc" stroke="rgba(37, 99, 235, 0.26)" />
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((tick) => (
                  <line
                    key={tick}
                    x1={604 + tick * 21}
                    y1="62"
                    x2={604 + tick * 21}
                    y2={tick % 2 === 0 ? "68" : "66"}
                    stroke="#94a3b8"
                    strokeWidth="1"
                  />
                ))}

                <rect
                  x="600"
                  y="74"
                  width="96"
                  height="92"
                  rx="6"
                  fill="#ffffff"
                  stroke="rgba(148, 163, 184, 0.55)"
                  strokeDasharray="3 2"
                />
                <g transform="translate(222.4, -48.6) scale(1.45)">
                  <Handwritten18Crossed strokeColor="#94a3b8" slashColor="#dc2626" />
                </g>
                <rect x="606" y="143" width="84" height="18" rx="5" fill="#fef2f2" />
                <text x="648" y="155.5" textAnchor="middle" fill="#b91c1c" fontSize="9.5" fontWeight="700">
                  划改作废 · 忽略
                </text>

                <text x="708" y="121" textAnchor="middle" fill="#64748b" fontSize="14" fontWeight="700">
                  →
                </text>

                <rect x="720" y="74" width="118" height="92" rx="6" fill="#ffffff" stroke="#059669" strokeWidth="1.5" />
                <path d="M726 85 L726 79 L732 79" fill="none" stroke="#059669" strokeWidth="1.4" />
                <path d="M832 85 L832 79 L826 79" fill="none" stroke="#059669" strokeWidth="1.4" />
                <g transform="translate(227.2, -59.4) scale(1.55)">
                  <Handwritten15 strokeColor="#0f172a" />
                </g>
                <rect x="730" y="143" width="98" height="18" rx="5" fill="#ecfdf5" />
                <text x="779" y="155.5" textAnchor="middle" fill="#047857" fontSize="9.5" fontWeight="750">
                  有效墨迹 · 采信
                </text>
              </g>

              {preset.stage3VerdictChips.map((chip, idx) => {
                const chipX = 590 + idx * 88;
                const stagger = idx === 0 ? "gfd-stagger-1" : idx === 1 ? "gfd-stagger-2" : "gfd-stagger-3";
                return (
                  <g key={chip} className={stagger}>
                    <rect x={chipX} y="188" width="82" height="26" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x={chipX + 41} y="204.5" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                      {chip}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          {activeStep === 3 && (
            <g>
              <circle cx="596" cy="36" r="4" fill="#059669" />
              <text x="606" y="40" fill="#0f172a" fontSize="12.5" fontWeight="750">
                本地权威计分与回写
              </text>
              <rect x="786" y="26" width="62" height="19" rx="9.5" fill="#ecfdf5" />
              <text x="817" y="39" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="750">
                已安全完结
              </text>
              <line x1="590" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-score-reveal">
                <rect x="590" y="63" width="258" height="92" rx="9" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.32)" />
                <text x="719" y="83" textAnchor="middle" fill="#065f46" fontSize="10.5" fontWeight="700">
                  本地计分引擎重算总分
                </text>
                <text x="719" y="117" textAnchor="middle" fill="#047857" fontSize="26" fontWeight="800">
                  {scenario.totalScoreLabel}
                </text>

                <rect x="606" y="129" width="70" height="19" rx="5" fill="#ffffff" />
                <text x="641" y="142" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                  (1) 2 分
                </text>
                <rect x="684" y="129" width="70" height="19" rx="5" fill="#ffffff" />
                <text x="719" y="142" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                  (2) 2 分
                </text>
                <rect x="762" y="129" width="70" height="19" rx="5" fill="#ffffff" />
                <text x="797" y="142" textAnchor="middle" fill={slot3Answered ? "#047857" : "#475569"} fontSize="10" fontWeight="700">
                  {scenario.slot3ScoreLabel ?? "(3) 0 分"}
                </text>
              </g>

              <SecurityLockChain xStart={590} yStart={177} width={258} />
            </g>
          )}
        </g>
      </g>
    </svg>
  );
}

function LargeQuestionOpticalStage({
  preset,
  scenario,
  activeStep,
  navDirection,
  transitionTick,
  reducedMotion,
  accentStyle,
  uid
}: StageCanvasProps) {
  const dotPatternId = `gfd-l-dots-${uid}`;
  const paperClipId = `gfd-l-paper-${uid}`;
  const scanGradYId = `gfd-l-scany-${uid}`;
  const coneGradId = `gfd-l-cone-${uid}`;

  const hasAlt = scenario.slot2HasAlteration;
  const focusBlock2 = hasAlt && (activeStep === 1 || activeStep === 2);
  const bypassesStage3 = !hasAlt && scenario.skipStageIndices.length > 0;
  const currentStage = preset.stages[activeStep] ?? preset.stages[0];
  const panelKey = `l-${scenario.id}-${activeStep}-${transitionTick}`;
  const panelAnimClass = `gfd-panel-enter ${navDirection === "backward" ? "dir-backward" : "dir-forward"}`;

  return (
    <svg
      className="gfd-svg"
      viewBox="0 0 880 264"
      role="img"
      aria-label={`大题批改动态演示第 ${currentStage.code} 步：${currentStage.title}`}
    >
      <defs>
        <pattern id={dotPatternId} width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="0.85" fill="#cbd5e1" opacity="0.55" />
        </pattern>
        <clipPath id={paperClipId}>
          <rect x="24" y="46" width="514" height="204" rx="9" />
        </clipPath>
        <linearGradient id={scanGradYId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0" />
          <stop offset="50%" stopColor="#3b82f6" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={coneGradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#ef4444" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.06" />
        </linearGradient>
      </defs>

      <rect x="0" y="0" width="880" height="264" fill="#f8fafd" />
      <rect x="0" y="0" width="880" height="264" fill={`url(#${dotPatternId})`} />

      {/* 顶部图例与大题场景标识 */}
      <g>
        <rect
          x="24"
          y="20"
          width="13"
          height="10"
          rx="1.5"
          fill="none"
          stroke="#2563eb"
          strokeWidth="1.4"
          strokeDasharray="3 2"
        />
        <text x="42" y="29" fill="#334155" fontSize="10.2" fontWeight="600">
          小问推导区
        </text>

        <rect x="110" y="20" width="13" height="10" rx="1.5" fill="none" stroke="#dc2626" strokeWidth="1.5" />
        <text x="128" y="29" fill="#334155" fontSize="10.2" fontWeight="600">
          行波谷对齐框
        </text>

        {hasAlt && (
          <g>
            <line x1="208" y1="30" x2="218" y2="20" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
            <line x1="212" y1="30" x2="222" y2="20" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
            <text x="227" y="29" fill="#b45309" fontSize="10.2" fontWeight="650">
              划改废式剥离
            </text>
          </g>
        )}

        <rect
          x="356"
          y="15"
          width="182"
          height="20"
          rx="10"
          fill={accentStyle.soft}
          stroke={accentStyle.border}
          strokeWidth="1"
        />
        <text x="447" y="28.5" textAnchor="middle" fill={accentStyle.primary} fontSize="10.2" fontWeight="700">
          {preset.sheetBannerTag}
        </text>
      </g>

      {/* 第 (2) 问扩视野光学引导线 */}
      {focusBlock2 && (
        <g key={`l-ray-${scenario.id}-${activeStep === 1 ? "in" : "keep"}`}>
          <polygon className="gfd-svg-cone" points="538,185 568,34 568,232 538,234" fill={`url(#${coneGradId})`} />
          <path
            className="gfd-svg-ray"
            d="M 320 185 L 538 185 L 568 34"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.45"
            opacity="0.78"
          />
          <path
            className="gfd-svg-ray"
            d="M 320 234 L 538 234 L 568 232"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.45"
            opacity="0.78"
          />
          <circle cx="320" cy="185" r="2.6" fill="#2563eb" />
          <circle cx="320" cy="234" r="2.6" fill="#2563eb" />
        </g>
      )}

      {/* 双问直通光束 */}
      {!hasAlt && (activeStep === 1 || activeStep === 3) && (
        <g key={`l-fast-ray-${activeStep}`}>
          <line className="gfd-svg-ray" x1="538" y1="148" x2="566" y2="148" stroke="#059669" strokeWidth="2.2" />
          <polygon points="563,143 570,148 563,153" fill="#059669" />
        </g>
      )}

      {/* 左侧模拟大题多行解答卡 */}
      <g>
        <rect
          x="24"
          y="46"
          width="514"
          height="204"
          rx="9"
          fill="#ffffff"
          stroke="rgba(15, 23, 42, 0.14)"
          strokeWidth="1"
        />

        <text x="36" y="65" fill="#0f172a" fontSize="12.5" fontWeight="800">
          16. (12分)
        </text>
        <text x="108" y="65" fill="#64748b" fontSize="11" fontWeight="600">
          竖直圆轨道综合计算题
        </text>
        <line x1="34" y1="74" x2="528" y2="74" stroke="rgba(15, 23, 42, 0.08)" />

        {/* 上半区块 · 第 (1) 问 */}
        <g className="gfd-dim-transition" opacity={focusBlock2 ? 0.52 : 1}>
          <text x="36" y="106" fill="#334155" fontSize="12" fontWeight="750">
            (1)
          </text>
          <text x="82" y="110" fill="#0f172a" fontSize="11" fontWeight="550">
            mgR = ½mv²
          </text>
          <text x="82" y="124" fill="#0f172a" fontSize="11" fontWeight="550">
            Fₙ − mg = mv² / R
          </text>
          <text x="82" y="138" fill="#0f172a" fontSize="11" fontWeight="750">
            解得 Fₙ = 3mg
          </text>

          <rect
            className={activeStep === 0 ? "gfd-svg-box-draw" : undefined}
            x="64"
            y="89"
            width="264"
            height="60"
            rx="3"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <rect x="64" y="77" width="32" height="13" rx="2.5" fill="#2563eb" />
          <text x="80" y="86.5" textAnchor="middle" fill="#ffffff" fontSize="8.8" fontWeight="750">
            问(1)
          </text>

          <rect x="72" y="94" width="248" height="50" rx="2.5" fill="none" stroke="#dc2626" strokeWidth="1.6" />
          <rect x="282" y="80" width="38" height="13" rx="2.5" fill="#dc2626" />
          <text x="301" y="89.5" textAnchor="middle" fill="#ffffff" fontSize="8.8" fontWeight="750">
            推导区
          </text>

          {activeStep >= 1 && (
            <g key={`l-p1-${scenario.id}`} className="gfd-pill-pop">
              <rect x="342" y="106" width="178" height="24" rx="12" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
              <text x="431" y="121.5" textAnchor="middle" fill="#047857" fontSize="10.2" fontWeight="700">
                ✓ 结论正确 · 满分 4/4
              </text>
            </g>
          )}
        </g>

        {/* 行间波谷分隔线 */}
        <line x1="64" y1="158" x2="520" y2="158" stroke="#cbd5e1" strokeWidth="1" strokeDasharray="3 3" />
        <text x="431" y="154.5" textAnchor="middle" fill="#94a3b8" fontSize="8.8" fontWeight="600">
          行间空白波谷分隔（防截断公式行）
        </text>

        {/* 下半区块 · 第 (2) 问 */}
        <g>
          <text x="36" y="194" fill="#334155" fontSize="12" fontWeight="750">
            (2)
          </text>
          <text x="82" y="198" fill="#0f172a" fontSize="11" fontWeight="550">
            ½mv² − ½mv₀² = −μmgx
          </text>

          {hasAlt ? (
            <g>
              <text x="82" y="214" fill={activeStep >= 2 ? "#94a3b8" : "#64748b"} fontSize="10.8" fontWeight="600">
                v = 2gR
              </text>
              <line
                x1="80"
                y1="216"
                x2="124"
                y2="204"
                stroke={activeStep === 2 ? "#dc2626" : "#d97706"}
                strokeWidth="1.6"
              />
              <line
                x1="82"
                y1="219"
                x2="126"
                y2="207"
                stroke={activeStep === 2 ? "#dc2626" : "#d97706"}
                strokeWidth="1.6"
              />
              <text x="131" y="214" fill="#64748b" fontSize="10.5">
                →
              </text>
              <text x="145" y="214" fill="#0f172a" fontSize="11" fontWeight="700">
                v = √(5gR)
              </text>
              <text x="82" y="230" fill="#64748b" fontSize="11" fontWeight="600">
                ∴ x = 2R / μ
              </text>
            </g>
          ) : (
            <g>
              <text x="82" y="214" fill="#0f172a" fontSize="11" fontWeight="550">
                v = √(5gR)
              </text>
              <text x="82" y="230" fill="#0f172a" fontSize="11" fontWeight="750">
                解得 x = 5R / (2μ)
              </text>
            </g>
          )}

          <rect
            className={activeStep === 0 ? "gfd-svg-box-draw" : undefined}
            x="64"
            y="177"
            width="264"
            height="65"
            rx="3"
            fill="none"
            stroke="#2563eb"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <rect x="64" y="165" width="32" height="13" rx="2.5" fill="#2563eb" />
          <text x="80" y="174.5" textAnchor="middle" fill="#ffffff" fontSize="8.8" fontWeight="750">
            问(2)
          </text>

          <rect
            x="72"
            y="182"
            width="248"
            height="55"
            rx="2.5"
            fill={focusBlock2 ? "rgba(220, 38, 38, 0.04)" : "none"}
            stroke="#dc2626"
            strokeWidth={focusBlock2 ? "2.1" : "1.6"}
          />
          <rect x="282" y="168" width="38" height="13" rx="2.5" fill="#dc2626" />
          <text x="301" y="177.5" textAnchor="middle" fill="#ffffff" fontSize="8.8" fontWeight="750">
            推导区
          </text>

          {activeStep >= 1 && (
            <g>
              {hasAlt && activeStep < 3 ? (
                <g key={`l-p2-amber-${scenario.id}`} className="gfd-pill-pop">
                  <rect
                    x="342"
                    y="196"
                    width="178"
                    height="24"
                    rx="12"
                    fill="#fffbeb"
                    stroke="rgba(217, 119, 6, 0.45)"
                  />
                  <text x="431" y="211.5" textAnchor="middle" fill="#b45309" fontSize="10.2" fontWeight="750">
                    ↻ 局部扩视野核分
                  </text>
                </g>
              ) : (
                <g key={`l-p2-green-${scenario.id}-${activeStep === 3 ? "fin" : "ok"}`} className="gfd-pill-pop">
                  <rect
                    x="342"
                    y="196"
                    width="178"
                    height="24"
                    rx="12"
                    fill="#ecfdf5"
                    stroke="rgba(5, 150, 105, 0.35)"
                  />
                  <text x="431" y="211.5" textAnchor="middle" fill="#047857" fontSize="10.2" fontWeight="700">
                    {hasAlt ? "✓ 步骤核分 · 得分 5/8" : "✓ 结论正确 · 满分 8/8"}
                  </text>
                </g>
              )}
            </g>
          )}
        </g>

        {/* 第 1 步纵向下扫光学线 */}
        {activeStep === 0 && (
          <g clipPath={`url(#${paperClipId})`} key={`l-scan-${panelKey}`}>
            {!reducedMotion && (
              <rect
                className="gfd-svg-scan-y-once"
                x="24"
                y="48"
                width="514"
                height="44"
                fill={`url(#${scanGradYId})`}
              />
            )}
            <g className={!reducedMotion ? "gfd-reticle-settle" : undefined} opacity="0.78">
              <rect x="24" y="141" width="514" height="32" fill={`url(#${scanGradYId})`} />
            </g>
          </g>
        )}
      </g>

      {/* 右侧大题动态检视窗 */}
      <g>
        <rect
          x="568"
          y="16"
          width="296"
          height="234"
          rx="12"
          fill="#ffffff"
          stroke={focusBlock2 ? "rgba(37, 99, 235, 0.38)" : "rgba(15, 23, 42, 0.12)"}
          strokeWidth="1.2"
        />

        <g key={panelKey} className={panelAnimClass}>
          {activeStep === 0 && (
            <g>
              <circle cx="588" cy="36" r="4" fill={accentStyle.primary} />
              <text x="598" y="40" fill="#0f172a" fontSize="12.5" fontWeight="750">
                分问识别产物
              </text>
              <rect x="780" y="26" width="68" height="19" rx="9.5" fill={accentStyle.soft} />
              <text x="814" y="39" textAnchor="middle" fill={accentStyle.primary} fontSize="10" fontWeight="700">
                2 个小问
              </text>
              <line x1="584" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-stagger-1">
                <rect x="584" y="63" width="264" height="54" rx="8" fill="#f8fafc" stroke="rgba(15, 23, 42, 0.08)" />
                <text x="596" y="84" fill="#2563eb" fontSize="11" fontWeight="750">
                  (1)
                </text>
                <text x="620" y="84" fill="#0f172a" fontSize="12" fontWeight="750">
                  结论 Fₙ = 3mg
                </text>
                <rect x="774" y="71" width="64" height="19" rx="9.5" fill="#eef2ff" />
                <text x="806" y="84" textAnchor="middle" fill="#3b5bdb" fontSize="9.8" fontWeight="700">
                  推导清晰
                </text>
                <text x="596" y="105" fill="#64748b" fontSize="10">
                  完整包含 3 行公式 · 行波谷未截断
                </text>
              </g>

              <g className="gfd-stagger-2">
                <rect
                  x="584"
                  y="125"
                  width="264"
                  height="54"
                  rx="8"
                  fill={hasAlt ? "#fffdf6" : "#f8fafc"}
                  stroke={hasAlt ? "rgba(217, 119, 6, 0.32)" : "rgba(15, 23, 42, 0.08)"}
                />
                <text x="596" y="146" fill="#2563eb" fontSize="11" fontWeight="750">
                  (2)
                </text>
                <text x="620" y="146" fill="#0f172a" fontSize="12" fontWeight="750">
                  {hasAlt ? "划改 2gR → √(5gR)" : "结论 x = 5R / (2μ)"}
                </text>
                <rect x="774" y="133" width="64" height="19" rx="9.5" fill={hasAlt ? "#fef3c7" : "#eef2ff"} />
                <text
                  x="806"
                  y="146"
                  textAnchor="middle"
                  fill={hasAlt ? "#b45309" : "#3b5bdb"}
                  fontSize="9.8"
                  fontWeight="700"
                >
                  {hasAlt ? "含涂改项" : "推导清晰"}
                </text>
                <text x="596" y="167" fill="#64748b" fontSize="10">
                  {hasAlt ? "末式 x = 2R/μ · 须核查采分点步骤分" : "动能定理与临界方程完整清晰"}
                </text>
              </g>

              <g className="gfd-stagger-3">
                <rect x="584" y="194" width="264" height="36" rx="8" fill={accentStyle.soft} />
                <text x="716" y="215.5" textAnchor="middle" fill={accentStyle.primary} fontSize="10" fontWeight="650">
                  {preset.stage1FooterNote}
                </text>
              </g>
            </g>
          )}

          {activeStep === 1 && (
            <g>
              <circle cx="588" cy="36" r="4" fill={accentStyle.primary} />
              <text x="598" y="40" fill="#0f172a" fontSize="12.5" fontWeight="750">
                分问锁定与切图
              </text>
              <rect
                x="772"
                y="26"
                width="76"
                height="19"
                rx="9.5"
                fill={bypassesStage3 ? "#ecfdf5" : hasAlt ? "#fef3c7" : "#eef2ff"}
              />
              <text
                x="810"
                y="39"
                textAnchor="middle"
                fill={bypassesStage3 ? "#047857" : hasAlt ? "#b45309" : "#2b4acb"}
                fontSize="9.8"
                fontWeight="750"
              >
                {bypassesStage3 ? "全问直通" : hasAlt ? "仅裁第(2)问" : "双区就绪"}
              </text>
              <line x1="584" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-stagger-1">
                <rect x="584" y="63" width="264" height="54" rx="8" fill="#f8fafc" stroke="rgba(15, 23, 42, 0.08)" />
                <text x="596" y="80" fill="#475569" fontSize="10.2" fontWeight="700">
                  结论判定与行波谷对齐
                </text>
                {hasAlt ? (
                  <g>
                    <rect x="596" y="88" width="240" height="22" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="716" y="102.5" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                      ✓ 问(1) 结论正确 · 直接满分 4/4（免重审）
                    </text>
                  </g>
                ) : (
                  <g>
                    <rect x="596" y="88" width="116" height="22" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="654" y="102.5" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                      ✓ 问(1) 4/4 满分
                    </text>
                    <rect x="720" y="88" width="116" height="22" rx="6" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.3)" />
                    <text x="778" y="102.5" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="700">
                      ✓ 问(2) 8/8 满分
                    </text>
                  </g>
                )}
              </g>

              <g className="gfd-stagger-2">
                {hasAlt ? (
                  <g>
                    <rect x="584" y="128" width="264" height="106" rx="8" fill="#fffdf6" stroke="rgba(217, 119, 6, 0.4)" />
                    <rect x="596" y="143" width="94" height="76" rx="5" fill="#ffffff" stroke="#dc2626" strokeWidth="1.5" />
                    <text x="604" y="160" fill="#0f172a" fontSize="7.8" fontWeight="600">
                      ½mv²−½mv₀²=−μmgx
                    </text>
                    <text x="604" y="179" fill="#94a3b8" fontSize="7.8">
                      2gR → √(5gR)
                    </text>
                    <line x1="603" y1="181" x2="623" y2="173" stroke="#d97706" strokeWidth="1.2" />
                    <text x="604" y="198" fill="#64748b" fontSize="7.8">
                      ∴ x = 2R / μ
                    </text>
                    <text x="643" y="213" textAnchor="middle" fill="#dc2626" fontSize="7.5" fontWeight="700">
                      波谷保边裁剪
                    </text>

                    <text x="702" y="156" fill="#0f172a" fontSize="11.5" fontWeight="750">
                      第 (2) 问宽视野切片
                    </text>
                    <text x="702" y="175" fill="#64748b" fontSize="10">
                      保留上下推导行与涂改上下文
                    </text>
                    <rect x="702" y="192" width="134" height="24" rx="6" fill="#fef3c7" />
                    <text x="769" y="207.5" textAnchor="middle" fill="#b45309" fontSize="10" fontWeight="750">
                      {preset.stage2CropButtonLabel}
                    </text>
                  </g>
                ) : (
                  <g>
                    <rect x="584" y="128" width="264" height="106" rx="8" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.35)" />
                    <circle cx="716" cy="155" r="12" fill="#059669" />
                    <path
                      d="M710.5 155 L714.5 159 L722 151"
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <text x="716" y="186" textAnchor="middle" fill="#047857" fontSize="12.5" fontWeight="800">
                      {preset.fastPassSealTitle}
                    </text>
                    <text x="716" y="207" textAnchor="middle" fill="#065f46" fontSize="10" fontWeight="600">
                      {preset.fastPassSealSub}
                    </text>
                  </g>
                )}
              </g>
            </g>
          )}

          {activeStep === 2 && (
            <g>
              <circle cx="586" cy="36" r="4" fill={hasAlt ? "#dc2626" : "#059669"} />
              <text x="595" y="40" fill="#0f172a" fontSize="11" fontWeight="750">
                {hasAlt ? preset.stage3InspectorTitle : "双视野直认满分"}
              </text>
              <rect
                x="774"
                y="26"
                width="74"
                height="19"
                rx="9.5"
                fill={hasAlt ? "#fff1f2" : "#ecfdf5"}
                stroke={hasAlt ? "rgba(220, 38, 38, 0.25)" : "rgba(5, 150, 105, 0.3)"}
              />
              <text
                x="811"
                y="39"
                textAnchor="middle"
                fill={hasAlt ? "#dc2626" : "#047857"}
                fontSize="9.6"
                fontWeight="750"
              >
                {hasAlt ? preset.stage3InspectorBadge : "免扩视野仲裁"}
              </text>
              <line x1="584" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              {hasAlt ? (
                <g>
                  <g className="gfd-loupe-focus">
                    <rect x="584" y="61" width="264" height="84" rx="8" fill="#f8fafc" stroke="rgba(37, 99, 235, 0.28)" />
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((tick) => (
                      <line
                        key={tick}
                        x1={598 + tick * 21}
                        y1="61"
                        x2={598 + tick * 21}
                        y2={tick % 2 === 0 ? "67" : "65"}
                        stroke="#94a3b8"
                        strokeWidth="1"
                      />
                    ))}

                    <text x="594" y="83" fill="#0f172a" fontSize="10.2" fontWeight="650">
                      ① ½mv² − ½mv₀² = −μmgx
                    </text>
                    <rect x="796" y="72" width="42" height="15" rx="4" fill="#ecfdf5" />
                    <text x="817" y="82.5" textAnchor="middle" fill="#047857" fontSize="8.8" fontWeight="700">
                      ✓ 清晰
                    </text>

                    <text x="594" y="105" fill="#94a3b8" fontSize="9.8">
                      ② v=2gR
                    </text>
                    <line x1="606" y1="107" x2="640" y2="96" stroke="#dc2626" strokeWidth="1.4" />
                    <line x1="608" y1="109" x2="642" y2="98" stroke="#dc2626" strokeWidth="1.4" />
                    <text x="645" y="105" fill="#64748b" fontSize="10">
                      →
                    </text>
                    <text x="658" y="105" fill="#0f172a" fontSize="10.4" fontWeight="750">
                      v = √(5gR)
                    </text>
                    <rect x="796" y="94" width="42" height="15" rx="4" fill="#ecfdf5" />
                    <text x="817" y="104.5" textAnchor="middle" fill="#047857" fontSize="8.8" fontWeight="700">
                      ✓ 采信
                    </text>

                    <text x="594" y="127" fill="#64748b" fontSize="10.2" fontWeight="600">
                      ③ ∴ x = 2R / μ
                    </text>
                    <rect x="784" y="116" width="54" height="15" rx="4" fill="#fef2f2" />
                    <text x="811" y="126.5" textAnchor="middle" fill="#b91c1c" fontSize="8.8" fontWeight="700">
                      化简有误
                    </text>
                  </g>

                  {[
                    { y: 154, title: "采分点 ①  动能定理方程", score: "+3 分", ok: true, cls: "gfd-stagger-1" },
                    { y: 182, title: "采分点 ②  临界速度等价式", score: "+2 分", ok: true, cls: "gfd-stagger-2" },
                    { y: 210, title: "采分点 ③  最终数值与化简", score: "0 分", ok: false, cls: "gfd-stagger-3" }
                  ].map((pt) => (
                    <g key={pt.title} className={pt.cls}>
                      <rect
                        x="584"
                        y={pt.y}
                        width="264"
                        height="24"
                        rx="6"
                        fill="#ffffff"
                        stroke="rgba(15, 23, 42, 0.1)"
                      />
                      <text x="594" y={pt.y + 15.5} fill="#0f172a" fontSize="10.2" fontWeight="650">
                        {pt.title}
                      </text>
                      <rect
                        x="788"
                        y={pt.y + 3.5}
                        width="52"
                        height="17"
                        rx="5"
                        fill={pt.ok ? "#ecfdf5" : "#fef2f2"}
                      />
                      <text
                        x="814"
                        y={pt.y + 15}
                        textAnchor="middle"
                        fill={pt.ok ? "#047857" : "#b91c1c"}
                        fontSize="9.8"
                        fontWeight="750"
                      >
                        {pt.score}
                      </text>
                    </g>
                  ))}
                </g>
              ) : (
                <g>
                  <g className="gfd-stagger-1">
                    <rect x="584" y="64" width="264" height="44" rx="8" fill="#f8fafc" stroke="rgba(5, 150, 105, 0.25)" />
                    <text x="596" y="83" fill="#0f172a" fontSize="11.2" fontWeight="750">
                      问(1) Fₙ = 3mg
                    </text>
                    <text x="596" y="99" fill="#047857" fontSize="9.8" fontWeight="650">
                      与参考答案一致 · 结论直通满分 4 / 4 分
                    </text>
                  </g>

                  <g className="gfd-stagger-2">
                    <rect x="584" y="116" width="264" height="44" rx="8" fill="#f8fafc" stroke="rgba(5, 150, 105, 0.25)" />
                    <text x="596" y="135" fill="#0f172a" fontSize="11.2" fontWeight="750">
                      问(2) x = 5R / (2μ)
                    </text>
                    <text x="596" y="151" fill="#047857" fontSize="9.8" fontWeight="650">
                      与参考答案一致 · 结论直通满分 8 / 8 分
                    </text>
                  </g>

                  <g className="gfd-stagger-3">
                    <rect x="584" y="168" width="264" height="28" rx="7" fill="#eef2ff" />
                    <text x="716" y="185.5" textAnchor="middle" fill="#2b4acb" fontSize="10" fontWeight="700">
                      已直接核准满分 · 无需追加 1.85× 扩视野复查
                    </text>

                    {["结论一致 ✓", "满分直通 ✓", "免扩视野仲裁"].map((chip, idx) => {
                      const chipX = 584 + idx * 90;
                      return (
                        <g key={chip}>
                          <rect
                            x={chipX}
                            y="206"
                            width="84"
                            height="26"
                            rx="6"
                            fill="#ecfdf5"
                            stroke="rgba(5, 150, 105, 0.3)"
                          />
                          <text x={chipX + 42} y="222.5" textAnchor="middle" fill="#047857" fontSize="9.8" fontWeight="700">
                            {chip}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                </g>
              )}
            </g>
          )}

          {activeStep === 3 && (
            <g>
              <circle cx="588" cy="36" r="4" fill="#059669" />
              <text x="598" y="40" fill="#0f172a" fontSize="12.5" fontWeight="750">
                本地权威计分与回写
              </text>
              <rect x="786" y="26" width="62" height="19" rx="9.5" fill="#ecfdf5" />
              <text x="817" y="39" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="750">
                已安全完结
              </text>
              <line x1="584" y1="53" x2="848" y2="53" stroke="rgba(15, 23, 42, 0.08)" />

              <g className="gfd-score-reveal">
                <rect x="584" y="63" width="264" height="108" rx="9" fill="#ecfdf5" stroke="rgba(5, 150, 105, 0.32)" />
                <text x="716" y="83" textAnchor="middle" fill="#065f46" fontSize="10.5" fontWeight="700">
                  本地计分引擎按采分点重算总分
                </text>
                <text x="716" y="117" textAnchor="middle" fill="#047857" fontSize="26" fontWeight="800">
                  {scenario.totalScoreLabel}
                </text>

                <rect x="596" y="129" width="116" height="32" rx="6" fill="#ffffff" />
                <text x="654" y="143" textAnchor="middle" fill="#047857" fontSize="10" fontWeight="750">
                  问(1) {scenario.slot1ScoreLabel ?? "4 / 4 分"}
                </text>
                <text x="654" y="156" textAnchor="middle" fill="#64748b" fontSize="8.8">
                  结论正确满分直通
                </text>

                <rect x="720" y="129" width="116" height="32" rx="6" fill="#ffffff" />
                <text x="778" y="143" textAnchor="middle" fill={hasAlt ? "#2b4acb" : "#047857"} fontSize="10" fontWeight="750">
                  问(2) {scenario.slot2ScoreLabel ?? "5 / 8 分"}
                </text>
                <text x="778" y="156" textAnchor="middle" fill="#64748b" fontSize="8.8">
                  {hasAlt ? "逐采分点步骤给分" : "结论正确满分直通"}
                </text>
              </g>

              <SecurityLockChain xStart={584} yStart={190} width={264} />
            </g>
          )}
        </g>
      </g>
    </svg>
  );
}

export function GradingFlowDemo({
  workflow,
  stagedLayoutEngine: _stagedLayoutEngine,
  gradingWorkflowVersion,
  nextgenBlindPerceptionEnabled
}: GradingFlowDemoProps) {
  const mode = resolveGradingFlowEngineMode({
    gradingWorkflowVersion,
    nextgenBlindPerceptionEnabled,
    workflow
  });
  const [questionType, setQuestionType] = useState<GradingFlowQuestionType>(() =>
    getDefaultQuestionTypeForMode(mode)
  );
  const preset = getGradingFlowPreset(mode, questionType);
  const [scenarioId, setScenarioId] = useState<GradingFlowScenarioId>("escalation");
  const scenario = preset.scenarios[scenarioId];

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => detectReducedMotion(null));
  const [activeStep, setActiveStep] = useState<number>(() =>
    getInitialStepForMode(scenario.skipStageIndices)
  );
  const [navDirection, setNavDirection] = useState<NavDirection>("forward");
  const [transitionTick, setTransitionTick] = useState<number>(0);

  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "");

  // 切换到自主局部链路（大题专用）时自动对齐至大题演示页
  useEffect(() => {
    if (mode === "responses_agent") {
      setQuestionType("large");
    }
  }, [mode]);

  useEffect(() => {
    const syncMotion = () => {
      setReducedMotion(detectReducedMotion(rootRef.current));
    };

    syncMotion();

    const observer = new MutationObserver(syncMotion);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-reduce-motion"]
    });
    const shell = rootRef.current?.closest("[data-reduce-motion]");
    if (shell && shell !== document.documentElement) {
      observer.observe(shell, {
        attributes: true,
        attributeFilter: ["data-reduce-motion"]
      });
    }

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    media?.addEventListener?.("change", syncMotion);

    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", syncMotion);
    };
  }, []);

  useEffect(() => {
    setActiveStep((current) => {
      if (scenario.skipStageIndices.includes(current)) {
        return getNextPlayableStep(current, scenario.skipStageIndices);
      }
      return current;
    });
  }, [scenario.skipStageIndices]);

  const handleSelectQuestionType = (nextType: GradingFlowQuestionType) => {
    if (nextType === questionType) return;
    setQuestionType(nextType);
    const nextPreset = getGradingFlowPreset(mode, nextType);
    const nextScenario = nextPreset.scenarios[scenarioId];
    setNavDirection("forward");
    setActiveStep(getInitialStepForMode(nextScenario.skipStageIndices));
    setTransitionTick((t) => t + 1);
  };

  const handleSelectScenario = (nextScenarioId: GradingFlowScenarioId) => {
    if (nextScenarioId === scenarioId) return;
    setScenarioId(nextScenarioId);
    const nextScenario = preset.scenarios[nextScenarioId];
    setNavDirection("forward");
    setActiveStep(getInitialStepForMode(nextScenario.skipStageIndices));
    setTransitionTick((t) => t + 1);
  };

  const handleSelectStage = (index: number) => {
    if (scenario.skipStageIndices.includes(index) || index === activeStep) return;
    setNavDirection(index < activeStep ? "backward" : "forward");
    setActiveStep(index);
    setTransitionTick((t) => t + 1);
  };

  const handleStepForward = () => {
    const next = getNextPlayableStep(activeStep, scenario.skipStageIndices);
    setNavDirection("forward");
    setActiveStep(next);
    setTransitionTick((t) => t + 1);
  };

  const handleStepBackward = () => {
    const prev = getPrevPlayableStep(activeStep, scenario.skipStageIndices);
    setNavDirection("backward");
    setActiveStep(prev);
    setTransitionTick((t) => t + 1);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tagName = (event.target as HTMLElement | null)?.tagName;
    if (tagName === "INPUT" || tagName === "SELECT" || tagName === "TEXTAREA") return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      handleStepForward();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      handleStepBackward();
    }
  };

  const currentStage = preset.stages[activeStep] ?? preset.stages[0];
  const accentStyle = ACCENT_HEX[preset.accent];
  const swapKey = `${mode}-${questionType}-${scenarioId}`;

  return (
    <div
      ref={rootRef}
      className={`gfd-shell accent-${preset.accent}`}
      aria-label="当前批改引擎交互流程演示"
      onKeyDown={handleKeyDown}
    >
      {/* 1. 双行紧凑控制区：引擎标题 + 题型页切换 / 样卷场景 + 手动切步 */}
      <div className="gfd-toolbar">
        <div className="gfd-header-row">
          <div className="gfd-title-group">
            <span className="gfd-engine-badge">
              <i className="gfd-pulse-dot" aria-hidden="true" />
              {preset.badge}
            </span>
            <strong>{preset.title}</strong>
          </div>

          <div className="gfd-qtype-switch" role="tablist" aria-label="题型流程演示切换">
            <button
              type="button"
              role="tab"
              aria-selected={questionType === "small"}
              className={questionType === "small" ? "active" : ""}
              onClick={() => handleSelectQuestionType("small")}
            >
              小题 · 填空 / 选择
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={questionType === "large"}
              className={questionType === "large" ? "active" : ""}
              onClick={() => handleSelectQuestionType("large")}
            >
              大题 · 计算 / 解答
            </button>
          </div>
        </div>

        <div className="gfd-subtoolbar">
          <div className="gfd-segmented" role="group" aria-label="演示样卷场景切换">
            {(["escalation", "fast_pass"] as const).map((id) => {
              const item = preset.scenarios[id];
              const isSelected = scenarioId === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={isSelected}
                  className={isSelected ? "active" : ""}
                  onClick={() => handleSelectScenario(id)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="gfd-step-nav">
            <button
              type="button"
              className="gfd-step-btn"
              onClick={handleStepBackward}
              aria-label="切换至上一步"
              title="上一步（方向键 ←）"
            >
              <ChevronLeft size={13} />
              <span>上一步</span>
            </button>
            <button
              type="button"
              className="gfd-step-btn primary"
              onClick={handleStepForward}
              aria-label="切换至下一步"
              title="下一步（方向键 →）"
            >
              <span>下一步</span>
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* 2. 四步横向流程轨 */}
      <div className="gfd-track-wrap">
        {scenario.bypassBannerText && (
          <div
            className={`gfd-bypass-banner ${scenario.bypassBannerTone === "cobalt" ? "tone-cobalt" : ""}`}
          >
            <Sparkles size={12} />
            <span>{scenario.bypassBannerText}</span>
          </div>
        )}
        <div className="gfd-track" role="tablist" aria-label="批改流程步骤">
          {preset.stages.map((stage) => {
            const status = getStageStatus(stage.index, activeStep, scenario.skipStageIndices);
            const skipped = status === "skipped";
            return (
              <button
                key={stage.code}
                type="button"
                role="tab"
                aria-selected={status === "active"}
                disabled={skipped}
                className={`gfd-node is-${status}`}
                onClick={() => handleSelectStage(stage.index)}
              >
                <div className="gfd-node-head">
                  <span className="gfd-node-code">
                    {renderStageIcon(stage.icon)}
                    <span>{stage.code}</span>
                  </span>
                  <span className="gfd-node-state-pill">{STAGE_STATE_LABELS[status]}</span>
                </div>
                <strong className="gfd-node-title">{stage.title}</strong>
                <span className="gfd-node-tag">{stage.tag}</span>
                {status === "active" && (
                  <span className="gfd-node-progress" aria-hidden="true">
                    <i key={`${swapKey}-${activeStep}`} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. 按题型切换的光学阅卷主舞台 */}
      <div key={swapKey} className="gfd-stage-canvas gfd-stage-swap">
        {questionType === "large" ? (
          <LargeQuestionOpticalStage
            preset={preset}
            scenario={scenario}
            activeStep={activeStep}
            navDirection={navDirection}
            transitionTick={transitionTick}
            reducedMotion={reducedMotion}
            accentStyle={accentStyle}
            uid={uid}
          />
        ) : (
          <SmallQuestionOpticalStage
            preset={preset}
            scenario={scenario}
            activeStep={activeStep}
            navDirection={navDirection}
            transitionTick={transitionTick}
            reducedMotion={reducedMotion}
            accentStyle={accentStyle}
            uid={uid}
          />
        )}
      </div>

      {/* 4. 底栏单句解读 + 数值芯片 */}
      <div className="gfd-footer">
        <div className="gfd-caption">
          <span className="gfd-step-counter">
            {currentStage.code} / 04 · {currentStage.title}
          </span>
          <span>{currentStage.caption}</span>
        </div>

        <div className="gfd-metrics">
          <span className="gfd-metric-chip">
            模型调用 <strong>{scenario.modelCallsLabel}</strong>
          </span>
          <span className="gfd-metric-chip">
            局部放大 <strong>{scenario.zoomedSlotsLabel}</strong>
          </span>
          <span className="gfd-metric-chip">
            计分方式 <strong>本地重算</strong>
          </span>
        </div>
      </div>
    </div>
  );
}
