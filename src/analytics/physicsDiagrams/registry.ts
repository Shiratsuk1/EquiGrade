import { conveyorBeltTemplate } from "./templates/conveyorBelt";
import { emRailInductionTemplate } from "./templates/emRailInduction";
import { magneticDeflectionTemplate } from "./templates/magneticDeflection";
import { projectileArcTemplate } from "./templates/projectileArc";
import { springBlockCouplingTemplate } from "./templates/springBlockCoupling";
import type {
  PhysicsDiagramId,
  PhysicsDiagramTemplate,
  PhysicsTemplateMatchResult
} from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const PHYSICS_DIAGRAM_TEMPLATES: ReadonlyArray<PhysicsDiagramTemplate<any>> = [
  conveyorBeltTemplate,
  projectileArcTemplate,
  magneticDeflectionTemplate,
  springBlockCouplingTemplate,
  emRailInductionTemplate
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getPhysicsDiagramTemplate(id: PhysicsDiagramId): PhysicsDiagramTemplate<any> {
  return PHYSICS_DIAGRAM_TEMPLATES.find((tpl) => tpl.id === id) ?? conveyorBeltTemplate;
}

/**
 * Matches a question title / stem / rubric text to the best-fitting parameterized physics template.
 */
export function matchPhysicsDiagramTemplate(context: {
  title?: string;
  questionText?: string;
  rubricText?: string;
  preferredId?: PhysicsDiagramId;
}): PhysicsTemplateMatchResult {
  if (context.preferredId) {
    const found = PHYSICS_DIAGRAM_TEMPLATES.find((tpl) => tpl.id === context.preferredId);
    if (found) {
      return {
        templateId: found.id,
        score: 100,
        matchedKeywords: [found.shortName],
        reason: `已按模板指定载入「${found.name}」`
      };
    }
  }

  const titleText = (context.title ?? "").toLowerCase();
  const bodyText = `${context.questionText ?? ""}\n${context.rubricText ?? ""}`.toLowerCase();

  let best: PhysicsTemplateMatchResult = {
    templateId: "conveyor-belt",
    score: 0,
    matchedKeywords: [],
    reason: "已载入默认母题模板，可在上方自由切换全部 5 套核心物理模型"
  };

  for (const tpl of PHYSICS_DIAGRAM_TEMPLATES) {
    let score = 0;
    const matched: string[] = [];
    for (const kw of tpl.keywords) {
      const k = kw.toLowerCase();
      const inTitle = titleText.includes(k);
      const inBody = bodyText.includes(k);
      if (inTitle || inBody) {
        matched.push(kw);
        score += inTitle ? 3 : 2;
      }
    }
    if (score > best.score) {
      best = {
        templateId: tpl.id,
        score,
        matchedKeywords: matched,
        reason: `根据题干关键词「${matched.slice(0, 3).join("、")}」自动推荐「${tpl.name}」`
      };
    }
  }

  return best;
}
