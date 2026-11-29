import {
  AlertTriangle,
  Award,
  BookOpen,
  CheckCircle2,
  GitBranch,
  Layers,
  Scale,
  Sparkles
} from "lucide-react";
import {
  DEFAULT_SUBJECT_ID,
  GRADING_PARADIGMS,
  PAPER_STYLES,
  type GradingParadigm,
  type GradingResult,
  type PaperStyle,
  type QuestionType,
  type Rubric,
  type SubjectId,
  type SubquestionRubric
} from "../shared/types";
import {
  HUMANITIES_SUBJECT_IDS,
  PAPER_STYLE_UI_META,
  PARADIGM_UI_META,
  STEM_SUBJECT_IDS,
  SUBJECT_UI_META,
  buildDefaultEssayBandTemplate,
  describeSubquestionPolicy,
  formatGlobalDeductionKindLabel,
  getParadigmUiMeta,
  getRecommendedPaperStyle,
  getRecommendedParadigm,
  getSupportedParadigmsForSubject,
  hasMissingEssayBandMatrix,
  shouldShowPaperStyleSelector,
  type ParadigmSelection,
  type SubjectSelection
} from "../shared/multiSubjectHelpers";
import { MathText } from "./Formula";

export function SubjectBadge({
  subject,
  size = "default"
}: {
  subject?: SubjectId;
  size?: "default" | "compact";
}) {
  const effective: SubjectId = subject ?? DEFAULT_SUBJECT_ID;
  const meta = SUBJECT_UI_META[effective];
  return (
    <span
      className={`ms-badge ms-subject-badge tone-${meta.tone}${size === "compact" ? " compact" : ""}`}
      title={`${meta.groupLabel} · ${meta.displayName}（${meta.summary}）`}
    >
      {meta.displayName}
    </span>
  );
}

export function ParadigmBadge({
  paradigm,
  questionType = "large",
  subject,
  size = "default"
}: {
  paradigm?: GradingParadigm;
  questionType?: QuestionType;
  subject?: SubjectId;
  size?: "default" | "compact";
}) {
  const meta = getParadigmUiMeta(paradigm, questionType, subject);
  return (
    <span
      className={`ms-badge ms-paradigm-badge${size === "compact" ? " compact" : ""}`}
      title={`${meta.label}：${meta.description}`}
    >
      {size === "compact" ? meta.shortLabel : meta.label}
    </span>
  );
}

export function PaperStyleBadge({ paperStyle }: { paperStyle?: PaperStyle }) {
  if (!paperStyle || paperStyle === "lined") return null;
  const meta = PAPER_STYLE_UI_META[paperStyle];
  return (
    <span className="ms-badge ms-paper-style-badge compact" title={meta.description}>
      {meta.label}
    </span>
  );
}

export function SubjectParadigmSelector({
  subject,
  gradingParadigm,
  paperStyle,
  questionType,
  allowAuto = true,
  disabled = false,
  compact = false,
  idPrefix = "ms",
  onChange
}: {
  subject: SubjectSelection;
  gradingParadigm: ParadigmSelection;
  paperStyle?: PaperStyle;
  questionType: QuestionType;
  allowAuto?: boolean;
  disabled?: boolean;
  compact?: boolean;
  idPrefix?: string;
  onChange: (next: {
    subject: SubjectSelection;
    gradingParadigm: ParadigmSelection;
    paperStyle?: PaperStyle;
  }) => void;
}) {
  const concreteSubject: SubjectId | undefined = subject === "auto" ? undefined : subject;
  const supportedParadigms = concreteSubject
    ? getSupportedParadigmsForSubject(concreteSubject)
    : GRADING_PARADIGMS;
  const extraParadigms = concreteSubject
    ? GRADING_PARADIGMS.filter((p) => !supportedParadigms.includes(p))
    : [];
  const showPaperStyle = shouldShowPaperStyleSelector(subject, gradingParadigm);

  const effectiveParadigmForHint: GradingParadigm | undefined =
    gradingParadigm !== "auto"
      ? gradingParadigm
      : concreteSubject
        ? getRecommendedParadigm(concreteSubject, questionType)
        : undefined;

  const hintText = subject === "auto" && gradingParadigm === "auto"
    ? "将根据题干与参考答案中的学科关键词匹配学科与推荐评分方式；特征不足时默认按物理处理并提醒核对。"
    : effectiveParadigmForHint
      ? `${PARADIGM_UI_META[effectiveParadigmForHint].label}：${PARADIGM_UI_META[effectiveParadigmForHint].description}`
      : "选择所属学科后会自动匹配该学科推荐的评分方式。";

  const handleSubjectChange = (nextSubject: SubjectSelection) => {
    if (nextSubject === "auto") {
      onChange({ subject: "auto", gradingParadigm: "auto", paperStyle: undefined });
      return;
    }
    const nextParadigm = getRecommendedParadigm(nextSubject, questionType);
    const nextPaperStyle = shouldShowPaperStyleSelector(nextSubject, nextParadigm)
      ? getRecommendedPaperStyle(nextSubject, nextParadigm)
      : undefined;
    onChange({
      subject: nextSubject,
      gradingParadigm: nextParadigm,
      paperStyle: nextPaperStyle
    });
  };

  const handleParadigmChange = (nextParadigm: ParadigmSelection) => {
    const nextShowPaper = shouldShowPaperStyleSelector(subject, nextParadigm);
    const nextPaperStyle = nextShowPaper
      ? (paperStyle ?? (concreteSubject && nextParadigm !== "auto"
          ? getRecommendedPaperStyle(concreteSubject, nextParadigm)
          : nextParadigm === "visual_diagram"
            ? "blank"
            : "grid_800"))
      : undefined;
    onChange({
      subject,
      gradingParadigm: nextParadigm,
      paperStyle: nextPaperStyle
    });
  };

  const handlePaperStyleChange = (nextPaperStyle: PaperStyle) => {
    onChange({
      subject,
      gradingParadigm,
      paperStyle: nextPaperStyle
    });
  };

  return (
    <div className={`ms-selector-card${compact ? " compact" : ""}`}>
      <div className={`ms-selector-fields${showPaperStyle ? " has-paper-style" : ""}`}>
        <label className="ms-selector-field" htmlFor={`${idPrefix}-subject`}>
          <span>
            <BookOpen size={13} />
            学科
          </span>
          <select
            id={`${idPrefix}-subject`}
            aria-label="选择学科"
            value={subject}
            disabled={disabled}
            onChange={(event) => handleSubjectChange(event.target.value as SubjectSelection)}
          >
            {allowAuto && <option value="auto">自动识别（按题干关键词）</option>}
            <optgroup label="理科">
              {STEM_SUBJECT_IDS.map((id) => (
                <option key={id} value={id}>
                  {SUBJECT_UI_META[id].displayName}
                </option>
              ))}
            </optgroup>
            <optgroup label="文科">
              {HUMANITIES_SUBJECT_IDS.map((id) => (
                <option key={id} value={id}>
                  {SUBJECT_UI_META[id].displayName}
                </option>
              ))}
            </optgroup>
          </select>
        </label>

        <label className="ms-selector-field" htmlFor={`${idPrefix}-paradigm`}>
          <span>
            <Scale size={13} />
            评分方式
          </span>
          <select
            id={`${idPrefix}-paradigm`}
            aria-label="选择评分方式"
            value={gradingParadigm}
            disabled={disabled}
            onChange={(event) => handleParadigmChange(event.target.value as ParadigmSelection)}
          >
            {allowAuto && <option value="auto">按学科自动推荐</option>}
            <optgroup label={concreteSubject ? `${SUBJECT_UI_META[concreteSubject].displayName}常用方式` : "评分方式"}>
              {supportedParadigms.map((p) => (
                <option key={p} value={p}>
                  {PARADIGM_UI_META[p].label}
                </option>
              ))}
            </optgroup>
            {extraParadigms.length > 0 && (
              <optgroup label="其他评分方式">
                {extraParadigms.map((p) => (
                  <option key={p} value={p}>
                    {PARADIGM_UI_META[p].label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>

        {showPaperStyle && (
          <label className="ms-selector-field" htmlFor={`${idPrefix}-paper-style`}>
            <span>
              <Layers size={13} />
              答题纸样式
            </span>
            <select
              id={`${idPrefix}-paper-style`}
              aria-label="选择答题纸样式"
              value={paperStyle ?? (concreteSubject && gradingParadigm !== "auto"
                ? getRecommendedPaperStyle(concreteSubject, gradingParadigm)
                : gradingParadigm === "visual_diagram"
                  ? "blank"
                  : "grid_800")}
              disabled={disabled}
              onChange={(event) => handlePaperStyleChange(event.target.value as PaperStyle)}
            >
              {PAPER_STYLES.map((style) => (
                <option key={style} value={style}>
                  {PAPER_STYLE_UI_META[style].label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <p className="ms-selector-hint">
        <Sparkles size={12} />
        <span>{hintText}</span>
      </p>
    </div>
  );
}

export function SubquestionPolicyBar({
  subquestion,
  rubric
}: {
  subquestion: SubquestionRubric;
  rubric?: Pick<Rubric, "subject" | "gradingParadigm" | "questionType">;
}) {
  const policy = describeSubquestionPolicy(subquestion, rubric);
  const paths = subquestion.alternativePaths ?? [];
  const bands = subquestion.bandDefinitions ?? [];
  const globalDeductions = subquestion.globalDeductions ?? [];

  return (
    <div className="ms-subquestion-policy-wrap">
      <div className={`ms-policy-strip ${policy.isProcessRequired ? "process-required" : "full-credit"}`}>
        <span className="ms-policy-pill">{policy.policyBadge}</span>
        {policy.aggregationBadge && (
          <span className="ms-policy-pill secondary">{policy.aggregationBadge}</span>
        )}
        <small>{policy.ruleText}</small>
      </div>

      {paths.length > 0 && (
        <div className="ms-paths-strip" aria-label="多解法互斥路径">
          <span className="ms-subpanel-label">
            <GitBranch size={13} />
            多解法互斥路径（择优取高分，不重复叠加）
          </span>
          <div className="ms-paths-list">
            {paths.map((path) => (
              <div className="ms-path-chip" key={path.pathId}>
                <strong>{path.title}</strong>
                <span>要点：{path.scorePointIds.join("、")}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {bands.length > 0 && (
        <div className="ms-band-matrix-card" aria-label="分档评分矩阵">
          <div className="ms-subpanel-label">
            <Award size={13} />
            分档评分矩阵（共 {bands.length} 档）
          </div>
          <div className="ms-band-matrix-table-wrap">
            <table className="ms-band-matrix-table">
              <thead>
                <tr>
                  <th>档位</th>
                  <th>分值区间</th>
                  <th>评判标准摘要</th>
                </tr>
              </thead>
              <tbody>
                {bands.map((band) => (
                  <tr key={band.bandId}>
                    <td><strong>{band.label}</strong></td>
                    <td className="ms-band-range">
                      {band.minScore === band.maxScore ? `${band.minScore} 分` : `${band.minScore} ~ ${band.maxScore} 分`}
                    </td>
                    <td>
                      <MathText value={band.criteriaSummary} detectUnwrappedLatex subject={rubric?.subject} />
                      {band.anchorDescriptors && band.anchorDescriptors.length > 0 && (
                        <div className="ms-band-anchors">
                          {band.anchorDescriptors.map((desc, idx) => (
                            <span key={`${band.bandId}-a-${idx}`}>{desc}</span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {globalDeductions.length > 0 && (
        <div className="ms-global-deductions-card" aria-label="全局扣分与封顶项">
          <div className="ms-subpanel-label">
            <AlertTriangle size={13} />
            全局扣分与封顶项（{globalDeductions.length} 项）
          </div>
          <ul className="ms-global-deductions-list">
            {globalDeductions.map((rule) => (
              <li key={rule.id}>
                <span className="ms-deduction-kind">{formatGlobalDeductionKindLabel(rule.kind)}</span>
                <span className="ms-deduction-desc">{rule.description}</span>
                {rule.maxDeduct !== undefined && (
                  <em className="ms-deduction-cap">最高扣 {rule.maxDeduct} 分</em>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function SubquestionResultMultiSubjectMeta({
  subquestion,
  subject,
  compact = false
}: {
  subquestion: GradingResult["subquestions"][number];
  subject?: SubjectId;
  compact?: boolean;
}) {
  const band = subquestion.bandResult;
  const pathScores = subquestion.pathScores ?? [];
  const anyKCap = subquestion.anyKCapApplied;

  if (!band && pathScores.length === 0 && !anyKCap) return null;

  return (
    <div className={`ms-result-meta${compact ? " compact" : ""}`}>
      {band && (
        <div className="ms-result-band-box">
          <div className="ms-result-band-head">
            <span className="ms-result-tag primary">
              <Award size={12} />
              命中档位：{band.selectedBandLabel || band.selectedBandId || "已定档"}
              {band.expectedRange ? `（${band.expectedRange[0]}~${band.expectedRange[1]} 分）` : ""}
            </span>
            <span className="ms-result-tag neutral">
              扣分前得分：{band.rawScoreBeforeGlobalDeductions} 分
            </span>
            {band.wordCountCapApplied !== undefined && (
              <span className="ms-result-tag warn">字数封顶 ≤ {band.wordCountCapApplied} 分</span>
            )}
            {band.offTopicCapApplied !== undefined && (
              <span className="ms-result-tag warn">偏题封顶 ≤ {band.offTopicCapApplied} 分</span>
            )}
            {!band.bandConsistent && (
              <span className="ms-result-tag warn">
                <AlertTriangle size={12} />
                档位与分值存在偏差
              </span>
            )}
          </div>
          {!band.bandConsistent && band.inconsistencyReason && (
            <p className="ms-result-band-warn">
              <MathText value={band.inconsistencyReason} detectUnwrappedLatex subject={subject} />
            </p>
          )}
          {band.appliedGlobalDeductions.length > 0 && (
            <ul className="ms-result-deduction-list">
              {band.appliedGlobalDeductions.map((item) => (
                <li key={item.ruleId}>
                  <b>{formatGlobalDeductionKindLabel(item.kind)}</b>
                  <span>
                    <MathText value={item.reason} detectUnwrappedLatex subject={subject} />
                  </span>
                  <em>-{item.deductedScore} 分</em>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {pathScores.length > 0 && (
        <div className="ms-result-paths-box">
          <span className="ms-result-sublabel">
            <GitBranch size={12} />
            多解法择优路径：
          </span>
          <div className="ms-result-paths-pills">
            {pathScores.map((entry) => (
              <span
                key={entry.pathId}
                className={`ms-result-tag ${entry.selected || entry.pathId === subquestion.selectedPathId ? "primary" : "neutral"}`}
              >
                {(entry.selected || entry.pathId === subquestion.selectedPathId) && <CheckCircle2 size={11} />}
                {entry.title}：{entry.score} 分
                {entry.selected || entry.pathId === subquestion.selectedPathId ? "（已采用）" : "（未采用）"}
              </span>
            ))}
          </div>
        </div>
      )}

      {anyKCap && anyKCap.cappedPointIds.length > 0 && (
        <div className="ms-result-cap-box">
          <span className="ms-result-tag info">
            <Scale size={12} />
            任答 {anyKCap.capCount ?? anyKCap.awardedPointCount} 点封顶：已计 {anyKCap.awardedPointCount} 点，另有 {anyKCap.cappedPointIds.length} 点达上限不重复计分
          </span>
        </div>
      )}
    </div>
  );
}

export function EssayBandMatrixMissingBanner({
  rubric,
  disabled = false,
  onApplyDefaultTemplate,
  onEditCustom
}: {
  rubric: Rubric;
  disabled?: boolean;
  onApplyDefaultTemplate: () => void;
  onEditCustom?: () => void;
}) {
  if (!hasMissingEssayBandMatrix(rubric)) return null;
  const effectiveSubject: SubjectId = rubric.subject ?? DEFAULT_SUBJECT_ID;
  const sampleMaxScore = rubric.subquestions[0]?.maxScore ?? rubric.totalScore;
  const defaultTemplate = buildDefaultEssayBandTemplate(effectiveSubject, sampleMaxScore);

  return (
    <div className="ms-band-missing-banner" role="alert">
      <div className="ms-band-missing-content">
        <AlertTriangle size={16} />
        <div>
          <strong>当前已切换为「分档作文评分」，但细则缺少分档评分矩阵</strong>
          <p>
            仅切换评分方式并保存不会自动补齐档位区间与字数/缺题扣分项。请一键套用「{defaultTemplate.templateLabel}」（将按当前各题满分自动换算分档），或在下方补充要求中自定义档位后再保存。
          </p>
        </div>
      </div>
      <div className="ms-band-missing-actions">
        <button
          type="button"
          className="desktop-save-button"
          disabled={disabled}
          onClick={onApplyDefaultTemplate}
        >
          <Award size={14} />
          一键套用{defaultTemplate.templateLabel}
        </button>
        {onEditCustom && (
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={disabled}
            onClick={onEditCustom}
          >
            自定义档位
          </button>
        )}
      </div>
    </div>
  );
}
