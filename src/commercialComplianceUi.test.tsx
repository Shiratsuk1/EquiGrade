import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMMERCIAL_COMPLIANCE_BANNER, resolveProductMode } from "../shared/productMode";
import type { GradingHistoryRecord } from "../shared/types";
import {
  ComplianceStatusChip,
  ProductModeSettingsCard,
  StandaloneCommercialWorkbench
} from "./CommercialComplianceWorkbench";
import { FourStateScoreCard, HumanReviewPanel } from "./HumanReviewPanel";

function sampleRecord(): GradingHistoryRecord {
  return {
    id: "rec-commercial-1",
    createdAt: "2026-11-27T00:00:00.000Z",
    answerImage: {
      id: "img-1",
      fileName: "student-01.png",
      mimeType: "image/png",
      url: "/api/history-assets/tpl-1/student-01.png"
    },
    result: {
      id: "rec-commercial-1",
      studentId: "样本 #01",
      fileName: "student-01.png",
      score: 8,
      maxScore: 10,
      status: "needs_review",
      reviewReasons: ["存在涂改笔迹"],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [],
      metrics: {
        ruleCoverage: 1,
        evidenceTraceability: 1,
        autoDecisionRate: 0.8,
        ambiguityRate: 0.2,
        durationMs: 1200
      },
      modelName: "vision-model",
      rubricVersion: 1
    },
    modelCallCount: 2,
    sourceContext: {
      sourceType: "local_images",
      adapterId: "local-images",
      adapterName: "本机导入答卷"
    }
  };
}

describe("commercial compliance UI rendering", () => {
  const commercialLocked = resolveProductMode({ env: { HENGZHUN_COMMERCIAL_MODE: "1" } });
  const internalDefault = resolveProductMode();

  it("renders compliance status chip with the required teacher sign-off positioning", () => {
    const html = renderToStaticMarkup(<ComplianceStatusChip productMode={commercialLocked} />);
    expect(html).toContain(COMMERCIAL_COMPLIANCE_BANNER);
    expect(html).toContain("standalone_commercial");
  });

  it("renders StandaloneCommercialWorkbench without third-party browser or auto-submit controls", () => {
    const html = renderToStaticMarkup(<StandaloneCommercialWorkbench productMode={commercialLocked} />);
    expect(html).toContain("standalone_commercial");
    expect(html).toContain("开始本地 AI 证据级预判分");
    expect(html).toContain("待教师终审");
    expect(html).not.toContain("开始批改");
    expect(html).not.toContain("正在连接内嵌浏览器窗口");
    expect(html).not.toContain("返回智学网网页");
    expect(html).not.toContain("E_COMMERCIAL_COMPLIANCE_BLOCKED");
  });

  it("renders ProductModeSettingsCard with env lock indicator and zero machine jargon", () => {
    const lockedHtml = renderToStaticMarkup(
      <ProductModeSettingsCard productMode={commercialLocked} onProductModeChanged={() => undefined} />
    );
    expect(lockedHtml).toContain("环境变量锁定 (HENGZHUN_COMMERCIAL_MODE)");
    expect(lockedHtml).toContain("已物理隔离");
    expect(lockedHtml).toContain("已全面禁用");
    expect(lockedHtml).not.toContain("E_COMMERCIAL_COMPLIANCE_BLOCKED");
    expect(lockedHtml).not.toContain("IPC");
    expect(lockedHtml).not.toContain("DOM 注入");

    const unlockedHtml = renderToStaticMarkup(
      <ProductModeSettingsCard productMode={internalDefault} onProductModeChanged={() => undefined} />
    );
    expect(unlockedHtml).toContain("内部全功能模式");
    expect(unlockedHtml).toContain("内部调试可用");
  });

  it("adapts FourStateScoreCard and HumanReviewPanel wording and hides Zhixue jump in commercial mode", () => {
    const record = sampleRecord();
    const commercialCard = renderToStaticMarkup(<FourStateScoreCard record={record} commercialStandalone />);
    expect(commercialCard).toContain("合规隔离边界");
    expect(commercialCard).toContain("仅本地预判");
    expect(commercialCard).toContain("教师终审放行状态");
    expect(commercialCard).not.toContain("智学网提交状态");

    const commercialReview = renderToStaticMarkup(
      <HumanReviewPanel
        record={record}
        onUpdated={() => undefined}
        onJumpToBrowser={() => undefined}
        commercialStandalone
      />
    );
    expect(commercialReview).toContain("教师终审确认放行");
    expect(commercialReview).not.toContain("我已在智学网手动改分");
    expect(commercialReview).not.toContain("切到智学网网页");
  });
});
