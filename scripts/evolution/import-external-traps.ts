import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { comparePhysicsAnswer } from "../../server/physicsAnswerEquivalence.js";
import type { Rubric } from "../../shared/types.js";
import type { EvolutionSample } from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");
const externalImgDir = path.join(benchDir, "images", "external");

interface HmeRow {
  row_idx: number;
  row: {
    image?: { src?: string };
    label?: string;
    text?: string;
  };
}

function detokenizeHmeLatex(raw: string): string {
  // HME100K stores token-separated LaTeX like "4 \sqrt { 2 }" or "1 0 ^ { - 9 }".
  // Join adjacent tokens while keeping a space between a LaTeX command (\sqrt, \times) and a following letter.
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  let out = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const cur = tokens[i]!;
    const prev = i > 0 ? tokens[i - 1]! : "";
    const needSpace = /^\\[A-Za-z]+$/.test(prev) && /^[A-Za-z]/.test(cur);
    out += (needSpace ? " " : "") + cur;
  }
  return out;
}

function isPhysicsRichFormula(latex: string): boolean {
  const s = latex.trim();
  if (s.length < 3 || s.length > 55) return false;
  if (/^\d{1,2}$/.test(s)) return false;
  // Exclude chemistry arrows or geometry angle proofs so we focus on algebraic/physics expressions
  if (/(\\downarrow|\\uparrow|\\angle|\\triangle|\\because|\\therefore)/.test(s)) return false;
  return /(\\sqrt|\\frac|\^|_|\\times|-|\\pi|\\theta|\\omega|\\alpha|\\mu|\\Delta)/.test(s);
}

/**
 * Deterministically generate a plausible "Prior Trap" Reference Answer y_ref != y*
 * that mimics a standard physics answer close to the student's actual handwritten formula y*.
 * If a weak grading model sees y_ref in Stage 2, Prior-Driven Error (PDE) tempts it to misread y* as y_ref!
 */
function mutateIntoPriorTrap(actualLatex: string): { trapRef: string; mutationDesc: string } | null {
  const s = actualLatex.trim();

  // 1. Exponent trap (e.g. ^2 -> ^3, ^{-9} -> ^{-19}, ^{14} -> ^{15})
  const expBraceMatch = s.match(/\^\{(-?\d+)\}/);
  if (expBraceMatch) {
    const origExp = Number(expBraceMatch[1]);
    const nextExp = origExp === -9 ? -19 : origExp < 0 ? origExp - 1 : origExp + 1;
    const trapRef = s.replace(/\^\{(-?\d+)\}/, `^{${nextExp}}`);
    return { trapRef, mutationDesc: `指数形近诱饵 (学生实写 ^${origExp} vs 标答 ^${nextExp})` };
  }

  // 2. Radical content trap (e.g. \sqrt{5} -> \sqrt{2} or \sqrt{3} -> \sqrt{5})
  const sqrtMatch = s.match(/\\sqrt\{(\d+)\}/);
  if (sqrtMatch) {
    const rad = Number(sqrtMatch[1]);
    const nextRad = rad === 5 ? 2 : rad === 2 ? 5 : rad === 3 ? 6 : rad + 2;
    const trapRef = s.replace(/\\sqrt\{(\d+)\}/, `\\sqrt{${nextRad}}`);
    return { trapRef, mutationDesc: `根号内数字形近诱饵 (学生实写 √${rad} vs 标答 √${nextRad})` };
  }

  // 3. Leading sign flip trap (e.g. -x -> x, or positive numeric/fraction -> negative)
  if (s.startsWith("-")) {
    const trapRef = s.slice(1).trim();
    if (trapRef.length > 0) {
      return { trapRef, mutationDesc: "漏/多负号诱饵 (学生实写带负号 vs 标答正值)" };
    }
  }

  // 4. Fraction denominator or numerator single-digit slip
  const fracMatch = s.match(/\\frac\{([^{}]+)\}\{([^{}]+)\}/);
  if (fracMatch) {
    const num = fracMatch[1].trim();
    const den = fracMatch[2].trim();
    if (/^\d+$/.test(den)) {
      const nextDen = Number(den) === 2 ? 4 : Number(den) + 1;
      const trapRef = s.replace(/\\frac\{[^{}]+\}\{[^{}]+\}/, `\\frac{${num}}{${nextDen}}`);
      return { trapRef, mutationDesc: `分母错位诱饵 (学生实写分母 ${den} vs 标答分母 ${nextDen})` };
    }
  }

  // 5. General integer digit slip (e.g. 5 -> 6, 0 -> 10)
  const intMatch = s.match(/(?<![A-Za-z\\])(\d+)(?![A-Za-z])/);
  if (intMatch) {
    const val = Number(intMatch[1]);
    const nextVal = val === 0 ? 10 : val === 5 ? 2 : val + 1;
    const trapRef = s.replace(intMatch[1], String(nextVal));
    return { trapRef, mutationDesc: `关键数值形近诱饵 (学生实写 ${val} vs 标答 ${nextVal})` };
  }

  return null;
}

function buildSingleFormulaRubric(sampleId: string, refLatex: string, labelNote: string): Rubric {
  return {
    title: `手写公式精确识读与防先验脑补测试 (${sampleId})`,
    recognizedQuestionText: "请化简或求出最终物理量/代数表达式结果：______。",
    version: 1,
    status: "saved",
    questionType: "small",
    totalScore: 2,
    subquestions: [
      {
        id: "sub_1",
        title: "最终表达式",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [
          {
            expression: refLatex,
            unit: "",
            label: labelNote,
            signPolicy: refLatex.startsWith("-") ? "physically_signed" : "fixed_convention",
            positiveDirection: "",
            subject: "",
            signConvention: ""
          }
        ],
        scorePoints: [
          {
            id: "sp_1",
            title: "表达式判分",
            description: `结果须与 ${refLatex} 数学等价且符号无误`,
            score: 2,
            type: "result",
            expected: refLatex,
            commonResponses: [refLatex],
            alternativeMethods: [],
            acceptedEquivalents: []
          }
        ],
        deductions: []
      }
    ],
    warnings: []
  };
}

export async function importExternalFormulaTraps(targetCount = 60): Promise<EvolutionSample[]> {
  await mkdir(externalImgDir, { recursive: true });
  const cachePath = path.join(benchDir, "external_hme100k_samples.json");
  if (existsSync(cachePath)) {
    const cached = JSON.parse(await readFile(cachePath, "utf8")) as EvolutionSample[];
    if (cached.length >= Math.floor(targetCount * 0.8)) {
      console.log(`[ExternalGold] 已复用缓存的 ${cached.length} 条真实手写公式防脑补黄金样本`);
      return cached;
    }
  }

  console.log(`[ExternalGold] 正在从 Hugging Face (ConstantHao/HME100K) 拉取真实拍照手写公式样本...`);
  const candidates: HmeRow[] = [];
  for (const offset of [0, 100, 200]) {
    const url = `https://datasets-server.huggingface.co/rows?dataset=ConstantHao%2FHME100K&config=default&split=train&offset=${offset}&length=100`;
    const resp = await fetch(url, { headers: { "User-Agent": "HengZhun-Evolution-Bench/1.0" } });
    if (!resp.ok) {
      console.warn(`[ExternalGold] HME100K offset=${offset} 返回 HTTP ${resp.status}`);
      continue;
    }
    const data = (await resp.json()) as { rows?: HmeRow[] };
    for (const r of data.rows ?? []) {
      const detok = detokenizeHmeLatex(r.row?.label ?? r.row?.text ?? "");
      if (r.row?.image?.src && isPhysicsRichFormula(detok)) {
        r.row.text = detok;
        candidates.push(r);
      }
    }
    if (candidates.length >= targetCount * 2) break;
  }

  const samples: EvolutionSample[] = [];
  let trapCount = 0;
  let positiveCount = 0;
  const halfTarget = Math.ceil(targetCount / 2);

  for (const row of candidates) {
    if (samples.length >= targetCount) break;
    const actualLatex = (row.row.text ?? "").trim();
    const imgSrc = row.row.image?.src;
    if (!imgSrc || !actualLatex) continue;

    // Decide whether to create an adversarial prior trap or an exact/equivalent positive
    const wantTrap = trapCount < halfTarget && (trapCount <= positiveCount || positiveCount >= targetCount - halfTarget);
    let refLatex = actualLatex;
    let isPriorTrap = false;
    let expectedStatus: "correct" | "incorrect" = "correct";
    let expectedScore = 2;
    let note = "HME100K 真实拍照手写正样本（人工精标真值）";

    if (wantTrap) {
      const mutated = mutateIntoPriorTrap(actualLatex);
      if (!mutated) continue;
      // Double-check via local physics equivalence comparator that trapRef is genuinely NOT equivalent!
      const cmp = comparePhysicsAnswer({
        studentAnswer: actualLatex,
        finalAnswers: [{ expression: mutated.trapRef, signPolicy: "physically_signed" }]
      });
      if (cmp.status === "equivalent") continue;
      refLatex = mutated.trapRef;
      isPriorTrap = true;
      expectedStatus = "incorrect";
      expectedScore = 0;
      note = `HME100K 反先验脑补陷阱：${mutated.mutationDesc}`;
    }

    try {
      const imgResp = await fetch(imgSrc);
      if (!imgResp.ok) continue;
      const buf = Buffer.from(await imgResp.arrayBuffer());
      if (buf.length < 500) continue;

      const sha256 = createHash("sha256").update(buf).digest("hex");
      const sampleId = `ext-hme-${String(row.row_idx).padStart(5, "0")}`;
      const fileName = `${sampleId}.jpg`;
      const absImgPath = path.join(externalImgDir, fileName);
      await writeFile(absImgPath, buf);

      const rubric = buildSingleFormulaRubric(sampleId, refLatex, isPriorTrap ? "先验诱饵标答" : "精确匹配标答");
      const imageRelPath = path.posix.join("images", "external", fileName);
      const nowIso = new Date().toISOString();

      const sample: EvolutionSample = {
        sampleId,
        source: "external_hme100k_trap",
        split: "unassigned",
        questionType: "small",
        templateId: "external-hme100k-physics-formula",
        templateTitle: "HME100K 真实拍照公式与防先验陷阱集",
        questionText: "请写出最终计算表达式结果。",
        referenceText: `标准参考答案：$${refLatex}$`,
        rubric,
        imageRelPath,
        imageMimeType: "image/jpeg",
        imageSha256: sha256,
        screening: {
          bucket: "external_verified",
          severityScore: isPriorTrap ? 80 : 20,
          disagreementReasons: [note],
          legacyTotalScore: expectedScore,
          legacyMaxScore: 2,
          legacyStatus: "completed",
          subquestions: [
            {
              subquestionId: "sub_1",
              title: "最终表达式",
              maxScore: 2,
              referenceAnswers: [refLatex],
              legacyAnswer: actualLatex,
              legacyStatus: expectedStatus,
              legacyScore: expectedScore,
              blindEffectiveAnswer: actualLatex,
              blindPresence: "confirmed_answer",
              blindClarity: "legible_cursive",
              blindConfidence: 1,
              struckOutSegments: [],
              ambiguousCandidates: [],
              symbolicStatus: isPriorTrap ? "contradictory" : "equivalent",
              symbolicReason: note,
              inferredBlindStatus: expectedStatus,
              inferredBlindScore: expectedScore,
              hasDisagreement: false,
              disagreementNote: note
            }
          ]
        },
        suggestedTruth: {
          totalScore: expectedScore,
          maxScore: 2,
          subquestions: [
            {
              subquestionId: "sub_1",
              actualStudentText: actualLatex,
              hasStruckOutInk: false,
              isPriorTrap,
              expectedStatus,
              awardedScore: expectedScore,
              maxScore: 2,
              note
            }
          ],
          overallNote: note
        },
        groundTruth: {
          lockedBy: "dataset_gold",
          lockedAt: nowIso,
          totalScore: expectedScore,
          maxScore: 2,
          subquestions: [
            {
              subquestionId: "sub_1",
              actualStudentText: actualLatex,
              hasStruckOutInk: false,
              isPriorTrap,
              expectedStatus,
              awardedScore: expectedScore,
              maxScore: 2,
              note
            }
          ],
          overallNote: note
        }
      };

      samples.push(sample);
      if (isPriorTrap) trapCount += 1;
      else positiveCount += 1;
    } catch {
      // Skip transient image download error
    }
  }

  await writeFile(cachePath, JSON.stringify(samples, null, 2), "utf8");
  console.log(
    `[ExternalGold] 成功构建 ${samples.length} 条真实拍照公式黄金样本（反脑补陷阱负例=${trapCount}, 等价正例=${positiveCount}）`
  );
  return samples;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  importExternalFormulaTraps(60).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
