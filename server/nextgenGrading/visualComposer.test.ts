import { beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import type { Rubric } from "../../shared/types.js";
import type { NextGenBlindPerception } from "./schemas.js";
import {
  clearBatchSlotPriorCacheForTests,
  composeExpandedArbiterCrop,
  composeNextGenVisuals,
  composeStrokeCalibrationCollage,
  computeSafeNextGenPixelBox,
  decodeStudentPageContext,
  mapViewportBlindPerceptionToFullImage,
  prepareStage1ContentViewport
} from "./visualComposer.js";

const threeBlankRubric: Rubric = {
  title: "电磁学三空小题",
  recognizedQuestionText: "填空题",
  version: 1,
  status: "locked",
  questionType: "small",
  totalScore: 6,
  warnings: [],
  subquestions: [
    {
      id: "1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "BD" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "BD" }],
      deductions: []
    },
    {
      id: "2",
      title: "(2)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "4" }],
      scorePoints: [{ id: "P2", title: "(2)", description: "", score: 2, type: "result", expected: "4" }],
      deductions: []
    },
    {
      id: "3",
      title: "(3)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "4\\sqrt{2}" }],
      scorePoints: [{ id: "P3", title: "(3)", description: "", score: 2, type: "result", expected: "4\\sqrt{2}" }],
      deductions: []
    }
  ]
};

async function createSyntheticImage(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 252, g: 252, b: 250 }
    }
  }).png().toBuffer();
}

function makeEmptySlots() {
  return {
    kind: "plain" as const,
    signOrDirection: "",
    primaryValueOrMantissa: "",
    radicandOrNumerator: "",
    exponentOrDenominator: "",
    unit: "",
    diagramObservation: ""
  };
}

describe("NextGen visualComposer", () => {
  beforeEach(() => {
    clearBatchSlotPriorCacheForTests();
  });

  it("locks 100% vertical height on flat strips, upscales small crops with Lanczos3, and renders a valid anchor map", async () => {
    const stripBuffer = await createSyntheticImage(942, 73);
    const blindPerception: NextGenBlindPerception = {
      isSheetEntirelyBlank: false,
      regions: [
        {
          subquestionId: "1",
          printedSlotBox: [40, 300, 220, 720],
          hasHandwrittenInk: true,
          inkBoundingBox: [75, 280, 175, 760],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [75, 280, 175, 760], visualNote: "" }],
          structureSlots: makeEmptySlots(),
          effectiveTranscription: "BD",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.96
        },
        {
          subquestionId: "2",
          printedSlotBox: [350, 320, 520, 720],
          hasHandwrittenInk: true,
          inkBoundingBox: [390, 300, 460, 750],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [390, 300, 460, 750], visualNote: "" }],
          structureSlots: makeEmptySlots(),
          effectiveTranscription: "4",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.95
        },
        {
          subquestionId: "3",
          // Simulate a dangerously narrow vertical bbox that used to produce <10px thin strips in legacy pipelines
          printedSlotBox: [720, 410, 810, 520],
          hasHandwrittenInk: true,
          inkBoundingBox: [730, 420, 805, 515],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "s3", layer: "active", text: "2\\sqrt{5}", latex: "2\\sqrt{5}", box: [730, 420, 805, 515], visualNote: "" }],
          structureSlots: makeEmptySlots(),
          effectiveTranscription: "2\\sqrt{5}",
          ambiguousCandidates: [],
          visualClarity: "legible_cursive",
          confidence: 0.9
        }
      ]
    };

    const bundle = await composeNextGenVisuals({
      imageBuffer: stripBuffer,
      rubric: threeBlankRubric,
      blindPerception
    });

    expect(bundle.imageWidth).toBe(942);
    expect(bundle.imageHeight).toBe(73);

    const anchorMeta = await sharp(bundle.anchorMapBuffer).metadata();
    expect(anchorMeta.format).toBe("webp");
    expect(anchorMeta.width).toBe(942);
    expect(anchorMeta.height).toBeGreaterThanOrEqual(73);

    const crop3 = bundle.crops.get("3")!;
    expect(crop3.cropAudit.pixelBox.top).toBe(0);
    expect(crop3.cropAudit.pixelBox.height).toBe(73);
    // Rightmost blank on flat strip extends generously toward right edge
    expect(crop3.cropAudit.pixelBox.left + crop3.cropAudit.pixelBox.width).toBeGreaterThan(880);
    // 73px short side triggers 3x Lanczos3 upscale (73 * 3 = 219)
    expect(crop3.cropAudit.upscaleFactor).toBe(3);
    expect(crop3.cropAudit.outputHeight).toBe(219);

    const crop3Meta = await sharp(crop3.cropBuffer).metadata();
    expect(crop3Meta.format).toBe("webp");
    expect(crop3Meta.height).toBe(219);
  });

  it("guards horizontal neighbor boundaries and supports 1.85x expanded arbiter crops", async () => {
    const stripBuffer = await createSyntheticImage(1000, 120);
    const allBoxes: Array<{ subquestionId: string; box: [number, number, number, number] }> = [
      { subquestionId: "1", box: [80, 100, 220, 900] },
      { subquestionId: "2", box: [260, 100, 440, 900] }
    ];

    const safe1 = computeSafeNextGenPixelBox({
      targetBox: [80, 100, 220, 900],
      allBoxes,
      subquestionId: "1",
      imageWidth: 1000,
      imageHeight: 120
    });
    // Fence between 220 and 260 keeps Q1 right edge around ~250px instead of intruding deep into Q2
    expect(safe1.left + safe1.width).toBeLessThanOrEqual(255);
    expect(safe1.height).toBe(120);

    const expanded = await composeExpandedArbiterCrop({
      imageBuffer: stripBuffer,
      imageWidth: 1000,
      imageHeight: 120,
      subquestionId: "1",
      title: "(1)",
      sourceBox: [80, 100, 220, 900],
      allBoxes
    });
    const expandedMeta = await sharp(expanded.buffer).metadata();
    expect(expanded.fileName).toBe("nextgen-arbiter-1-expanded.webp");
    expect(expandedMeta.format).toBe("webp");
    expect(expandedMeta.width).toBeGreaterThan(safe1.width);
  });

  it("recovers missing slot boxes from the batch median slot prior cache", async () => {
    const stripBuffer = await createSyntheticImage(900, 80);

    // Sheet 1 populates high-confidence slot priors
    await composeNextGenVisuals({
      imageBuffer: stripBuffer,
      rubric: threeBlankRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [50, 100, 240, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [60, 150, 200, 850],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          },
          {
            subquestionId: "2",
            printedSlotBox: [360, 100, 560, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [380, 150, 500, 850],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.92
          },
          {
            subquestionId: "3",
            printedSlotBox: [680, 100, 920, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [700, 150, 880, 850],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "4\\sqrt{2}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.94
          }
        ]
      }
    });

    // Sheet 2 omits subquestion "2" completely in Stage 1 output
    const bundle2 = await composeNextGenVisuals({
      imageBuffer: stripBuffer,
      rubric: threeBlankRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: []
      }
    });

    const recoveredCrop2 = bundle2.crops.get("2")!;
    expect(recoveredCrop2.cropAudit.usedBatchPriorFallback).toBe(true);
    expect(recoveredCrop2.cropAudit.sourceBox).toEqual([360, 100, 560, 900]);
  });

  it("guards vertical neighbor boundaries on multi-row answer cards (>240px height)", () => {
    const allBoxes: Array<{ subquestionId: string; box: [number, number, number, number] }> = [
      { subquestionId: "2_2", box: [30, 720, 215, 788] },
      { subquestionId: "3", box: [35, 826, 210, 927] }
    ];

    const safe22 = computeSafeNextGenPixelBox({
      targetBox: [30, 720, 215, 788],
      allBoxes,
      subquestionId: "2_2",
      imageWidth: 942,
      imageHeight: 461
    });
    const rawQ3TopPx = Math.floor((826 / 1000) * 461);
    expect(safe22.top + safe22.height).toBeLessThanOrEqual(rawQ3TopPx);
  });

  it("snaps shrunk large-question boxes outward across foreground ink until hitting a whitespace valley and extracts inkRowBands", async () => {
    // Create an 800x600 synthetic answer sheet with dark handwriting bands extending below y=65% down to y=78%,
    // followed by clean white paper below y=78%
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
      <rect width="800" height="600" fill="#fcfcfa" />
      <rect x="60" y="180" width="220" height="18" fill="#1e293b" />
      <rect x="60" y="250" width="240" height="18" fill="#1e293b" />
      <rect x="60" y="340" width="210" height="18" fill="#1e293b" />
      <rect x="60" y="425" width="280" height="20" fill="#1e293b" />
    </svg>`;
    const pageBuffer = await sharp(Buffer.from(svg)).png().toBuffer();

    const largeOneSqRubric: Rubric = {
      title: "力学大题",
      recognizedQuestionText: "求摩擦力做功 W",
      version: 1,
      status: "locked",
      questionType: "large",
      totalScore: 7,
      warnings: [],
      subquestions: [
        {
          id: "2",
          title: "第(2)问",
          maxScore: 7,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "48", unit: "J" }],
          scorePoints: [{ id: "P1", title: "结果", description: "", score: 7, type: "result", expected: "48J" }],
          deductions: []
        }
      ]
    };

    // Model shrunk bottom edge to y=640 (384px), cutting off the bottom equation band at y=425..445px (708..742 norm)!
    const bundle = await composeNextGenVisuals({
      imageBuffer: pageBuffer,
      rubric: largeOneSqRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "2",
            printedSlotBox: [50, 260, 420, 640],
            hasHandwrittenInk: true,
            inkBoundingBox: [50, 260, 420, 640],
            presence: "confirmed_answer",
            inkSegments: [
              { segmentId: "s1", layer: "active", text: "f=6N", latex: "f=6\\mathrm{N}", box: [0, 0, 0, 0], visualNote: "" },
              { segmentId: "s2", layer: "active", text: "W=48m", latex: "W=48\\mathrm{m}", box: [0, 0, 0, 0], visualNote: "" }
            ],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "W=48\\mathrm{m}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      }
    });

    const crop2 = bundle.crops.get("2")!;
    // Snapped sourceBox ymax must automatically expand past 742 (445px) to wrap the missed bottom equation!
    expect(crop2.cropAudit.sourceBox[3]).toBeGreaterThanOrEqual(742);
    expect(crop2.cropAudit.pixelBox.top + crop2.cropAudit.pixelBox.height).toBeGreaterThanOrEqual(445);
    expect((crop2.inkRowBands ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("auto-separates two-row short strips (<=240px height) vertically without cross-row horizontal fencing and omits blank-slot badges", async () => {
    const twoRowStrip = await createSyntheticImage(1000, 150);
    const allBoxes: Array<{ subquestionId: string; box: [number, number, number, number] }> = [
      { subquestionId: "1", box: [80, 110, 320, 390] },
      { subquestionId: "2", box: [420, 110, 620, 390] },
      { subquestionId: "3_1", box: [80, 470, 290, 810] },
      { subquestionId: "3_2", box: [320, 470, 540, 810] },
      { subquestionId: "4", box: [600, 470, 820, 810] }
    ];

    const boxRow1 = computeSafeNextGenPixelBox({
      targetBox: [420, 110, 620, 390],
      allBoxes,
      subquestionId: "2",
      imageWidth: 1000,
      imageHeight: 150
    });
    const boxRow2 = computeSafeNextGenPixelBox({
      targetBox: [320, 470, 540, 810],
      allBoxes,
      subquestionId: "3_2",
      imageWidth: 1000,
      imageHeight: 150
    });

    // Must NOT lock 100% full height (150px) on a two-row stacked strip!
    expect(boxRow1.height).toBeLessThan(150);
    expect(boxRow2.top).toBeGreaterThan(0);
    expect(boxRow2.height).toBeLessThan(150);
    // Row 2 right edge must only respect Row 2 neighbor ("4" at x=600), never cut off by Row 1 ("2" at x=420)
    expect(boxRow2.left + boxRow2.width).toBeGreaterThanOrEqual(560);

    // Pure untouched blank sheet should produce an unoccluded anchor map without adding top header badge padding
    const blankBundle = await composeNextGenVisuals({
      imageBuffer: twoRowStrip,
      rubric: threeBlankRubric,
      blindPerception: {
        isSheetEntirelyBlank: true,
        regions: threeBlankRubric.subquestions.map((sq, idx) => ({
          subquestionId: sq.id,
          printedSlotBox: [idx * 300 + 40, 100, idx * 300 + 250, 900],
          hasHandwrittenInk: false,
          inkBoundingBox: [0, 0, 0, 0],
          presence: "no_effective_answer",
          inkSegments: [],
          structureSlots: makeEmptySlots(),
          effectiveTranscription: "",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.99
        }))
      }
    });
    const blankAnchorMeta = await sharp(blankBundle.anchorMapBuffer).metadata();
    expect(blankAnchorMeta.height).toBe(150);
  });

  it("pre-crops large blank margins while ignoring isolated dust specks and remaps Stage 1 boxes back to full page", async () => {
    // 1000x500 sheet with actual handwriting & printed lines strictly inside x=30..410, y=20..410
    // plus an isolated 2x2 dust speck on the far right at x=850, y=250.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500">
      <rect width="1000" height="500" fill="#ffffff" />
      <rect x="40" y="30" width="180" height="24" fill="#111111" />
      <rect x="40" y="65" width="220" height="3" fill="#111111" />
      <rect x="40" y="340" width="170" height="26" fill="#111111" />
      <rect x="40" y="385" width="240" height="3" fill="#111111" />
      <rect x="240" y="340" width="140" height="26" fill="#111111" />
      <rect x="240" y="385" width="160" height="3" fill="#111111" />
      <rect x="850" y="250" width="2" height="2" fill="#111111" />
    </svg>`;
    const pageBuf = await sharp(Buffer.from(svg)).png().toBuffer();
    const viewport = await prepareStage1ContentViewport(pageBuf, {
      mimeType: "image/png",
      base64: pageBuf.toString("base64"),
      label: "full"
    });

    expect(viewport.applied).toBe(true);
    expect(viewport.cropRect.width).toBeLessThan(560);
    expect(viewport.cropRect.left + viewport.cropRect.width).toBeLessThan(600);

    const mapped = mapViewportBlindPerceptionToFullImage(
      {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [100, 100, 500, 300],
            hasHandwrittenInk: true,
            inkBoundingBox: [120, 120, 480, 280],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "A",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          }
        ]
      },
      viewport
    );
    const fullBox = mapped.regions[0]!.printedSlotBox;
    expect(fullBox[0]).toBeLessThan(100);
    expect(fullBox[2]).toBeLessThan(300);
  });

  it("recovers misaligned small-question boxes via single-box transpose and printed underline slots, and flags unrecoverable empty crops", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="940" height="460">
      <rect width="940" height="460" fill="#ffffff" />
      <line x1="100" y1="55" x2="260" y2="55" stroke="#111111" stroke-width="3" />
      <path d="M150 45 L162 20 L174 45 M154 36 L170 36" stroke="#111111" stroke-width="3" fill="none" />
      <line x1="40" y1="350" x2="200" y2="350" stroke="#111111" stroke-width="3" />
      <rect x="95" y="315" width="45" height="24" fill="#111111" />
      <line x1="250" y1="350" x2="410" y2="350" stroke="#111111" stroke-width="3" />
      <rect x="305" y="315" width="40" height="24" fill="#111111" />
      <line x1="40" y1="415" x2="200" y2="415" stroke="#111111" stroke-width="3" />
      <rect x="90" y="380" width="45" height="24" fill="#111111" />
    </svg>`;
    const sheetBuf = await sharp(Buffer.from(svg)).png().toBuffer();

    const fourSlotRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: [
        threeBlankRubric.subquestions[0]!,
        threeBlankRubric.subquestions[1]!,
        { ...threeBlankRubric.subquestions[2]!, id: "3", title: "(3)" },
        { ...threeBlankRubric.subquestions[0]!, id: "4", title: "(4)" }
      ]
    };

    const bundle = await composeNextGenVisuals({
      imageBuffer: sheetBuf,
      rubric: fourSlotRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            // Healthy slot 1
            subquestionId: "1",
            printedSlotBox: [100, 30, 280, 130],
            hasHandwrittenInk: true,
            inkBoundingBox: [140, 40, 200, 110],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "A",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            // Mid-array transposed [ymin, xmin, ymax, xmax] for slot 2 (row y=670..770, x=90..160)
            subquestionId: "2",
            printedSlotBox: [670, 80, 770, 175],
            hasHandwrittenInk: true,
            inkBoundingBox: [680, 95, 760, 160],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "20",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            // Completely drifted into right margin -> must recover onto underline slot (x=250..410, y=350)
            subquestionId: "3",
            printedSlotBox: [750, 680, 910, 770],
            hasHandwrittenInk: true,
            inkBoundingBox: [780, 690, 880, 760],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "3",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          },
          {
            // Completely drifted into right margin -> must recover onto underline slot (x=40..200, y=415)
            subquestionId: "4",
            printedSlotBox: [780, 820, 930, 910],
            hasHandwrittenInk: true,
            inkBoundingBox: [800, 830, 900, 900],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "AC",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      }
    });

    expect(bundle.crops.get("2")!.cropAudit.autoRecoveredFromMisalignment).toBe(true);
    expect(bundle.crops.get("2")!.cropAudit.foregroundInkPixels).toBeGreaterThanOrEqual(45);
    expect(bundle.crops.get("3")!.cropAudit.autoRecoveredFromMisalignment).toBe(true);
    expect(bundle.crops.get("3")!.cropAudit.pixelBox.left).toBeGreaterThanOrEqual(165);
    expect(bundle.crops.get("3")!.cropAudit.foregroundInkPixels).toBeGreaterThanOrEqual(45);
    expect(bundle.crops.get("4")!.cropAudit.autoRecoveredFromMisalignment).toBe(true);
    expect(bundle.crops.get("4")!.cropAudit.pixelBox.top).toBeGreaterThan(330);
    expect(bundle.crops.get("4")!.cropAudit.foregroundInkPixels).toBeGreaterThanOrEqual(45);

    // When a diagram subquestion misses onto blank margin (no underline fallback), cropEmptyOrMisaligned must be flagged
    const diagramRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: [
        threeBlankRubric.subquestions[0]!,
        {
          id: "2_diag",
          title: "(2) 作图",
          maxScore: 1,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "见图像" }],
          scorePoints: [{ id: "P_diag", title: "作图", description: "描点连线", score: 1, type: "result", expected: "直线" }],
          deductions: []
        }
      ]
    };
    const emptyDiagBundle = await composeNextGenVisuals({
      imageBuffer: sheetBuf,
      rubric: diagramRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [100, 30, 280, 130],
            hasHandwrittenInk: true,
            inkBoundingBox: [140, 40, 200, 110],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "A",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "2_diag",
            printedSlotBox: [720, 720, 920, 920],
            hasHandwrittenInk: true,
            inkBoundingBox: [740, 740, 900, 900],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: { ...makeEmptySlots(), kind: "diagram" },
            effectiveTranscription: "直线",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      }
    });
    expect(emptyDiagBundle.crops.get("2_diag")!.cropAudit.cropEmptyOrMisaligned).toBe(true);
  });

  it("detects diagonal strike-through on choice blanks without false positives on clean letters and builds lossless PNG calibration collage", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">
      <rect width="800" height="400" fill="#ffffff" />
      <!-- Blank 1: clean A + crossed-out B (with TL-to-BR diagonal strike) -->
      <line x1="80" y1="80" x2="240" y2="80" stroke="#111111" stroke-width="3" />
      <path d="M110 70 L122 38 L134 70 M114 58 L130 58" stroke="#111111" stroke-width="3" fill="none" />
      <path d="M165 38 L165 70 M165 38 C186 38 186 52 165 53 C188 53 188 70 165 70" stroke="#111111" stroke-width="3" fill="none" />
      <line x1="158" y1="34" x2="192" y2="74" stroke="#111111" stroke-width="4" />

      <!-- Blank 2: clean A + clean C (NO strike-through) -->
      <line x1="80" y1="260" x2="240" y2="260" stroke="#111111" stroke-width="3" />
      <path d="M110 250 L122 218 L134 250 M114 238 L130 238" stroke="#111111" stroke-width="3" fill="none" />
      <path d="M188 222 C170 214 162 230 165 244 C168 254 182 254 189 246" stroke="#111111" stroke-width="3" fill="none" />
    </svg>`;
    const buf = await sharp(Buffer.from(svg)).png().toBuffer();

    const choiceRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: [
        { ...threeBlankRubric.subquestions[0]!, id: "1", title: "(1)", finalAnswers: [{ expression: "ABC" }] },
        { ...threeBlankRubric.subquestions[0]!, id: "2", title: "(2)", finalAnswers: [{ expression: "AC" }] }
      ]
    };

    const bundle = await composeNextGenVisuals({
      imageBuffer: buf,
      rubric: choiceRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [80, 60, 320, 220],
            hasHandwrittenInk: true,
            inkBoundingBox: [110, 80, 250, 200],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: { ...makeEmptySlots(), kind: "choice_set" },
            effectiveTranscription: "AB",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 1
          },
          {
            subquestionId: "2",
            printedSlotBox: [80, 500, 320, 680],
            hasHandwrittenInk: true,
            inkBoundingBox: [110, 530, 250, 660],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: { ...makeEmptySlots(), kind: "choice_set" },
            effectiveTranscription: "AC",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 1
          }
        ]
      }
    });

    const crop1 = bundle.crops.get("1")!;
    const crop2 = bundle.crops.get("2")!;
    expect(crop1.cropAudit.suspectedStrikeThrough).toBe(true);
    expect(crop1.cropAudit.strikeThroughMetrics?.maxDiagonalCoverageY).toBeGreaterThanOrEqual(0.8);
    expect(crop1.cropAudit.strikeThroughMetrics?.dominantDirection).toBe("diagonal_tl_br");
    expect(crop2.cropAudit.suspectedStrikeThrough).toBeUndefined();

    const collage = await composeStrokeCalibrationCollage({
      imageBuffer: buf,
      imageWidth: bundle.imageWidth,
      imageHeight: bundle.imageHeight,
      targetSubquestionId: "1",
      targetTitle: "(1)",
      targetPixelBox: crop1.cropAudit.pixelBox,
      peerCrops: [{ subquestionId: "2", title: "(2)", pixelBox: crop2.cropAudit.pixelBox }]
    });
    const collageMeta = await sharp(collage.buffer).metadata();
    expect(collage.fileName).toBe("nextgen-arbiter-1-calibration.png");
    expect(collage.image.mimeType).toBe("image/png");
    expect(collageMeta.format).toBe("png");
    expect(collageMeta.width).toBeGreaterThanOrEqual(640);
    expect(collageMeta.height).toBeGreaterThan(200);
  });

  it("persists native dual boxes (printedSlotBox + inkBoundingBox) and extracts tight small crops without swallowing adjacent question numbers", async () => {
    const stripBuffer = await createSyntheticImage(942, 73);
    const bundle = await composeNextGenVisuals({
      imageBuffer: stripBuffer,
      rubric: threeBlankRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [112, 100, 288, 780],
            hasHandwrittenInk: true,
            inkBoundingBox: [155, 165, 237, 855],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "", box: [0, 0, 0, 0], visualNote: "" }],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "2",
            printedSlotBox: [340, 50, 510, 760],
            hasHandwrittenInk: true,
            inkBoundingBox: [408, 75, 452, 610],
            presence: "probable_answer",
            inkSegments: [{ segmentId: "s2", layer: "active", text: "13", latex: "", box: [0, 0, 0, 0], visualNote: "" }],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "13",
            ambiguousCandidates: [],
            visualClarity: "heavy_alteration",
            confidence: 0.45
          },
          {
            subquestionId: "3",
            printedSlotBox: [524, 50, 726, 760],
            hasHandwrittenInk: false,
            inkBoundingBox: [0, 0, 0, 0],
            presence: "no_effective_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.99
          }
        ]
      }
    });

    const c1 = bundle.crops.get("1")!;
    const c2 = bundle.crops.get("2")!;
    const c3 = bundle.crops.get("3")!;
    expect(c1.cropAudit.printedSlotBox).toEqual([112, 100, 288, 780]);
    expect(c1.cropAudit.inkBoundingBox).toEqual([155, 165, 237, 855]);
    // Tight crop around BD (146..223px) should stay compact (<140px wide) instead of swelling to 262px
    expect(c1.cropAudit.pixelBox.width).toBeLessThan(140);
    expect(c1.cropAudit.pixelBox.left).toBeGreaterThan(100);
    expect(c2.cropAudit.inkBoundingBox).toEqual([408, 75, 452, 610]);
    expect(c2.cropAudit.pixelBox.width).toBeLessThan(120);
    expect(c3.cropAudit.printedSlotBox).toEqual([524, 50, 726, 760]);
    expect(c3.cropAudit.inkBoundingBox).toBeUndefined();
  });

  it("prevents false page-wide transpose on two-row short strips (<=240px), shares batch prior across aspect-ratio bucket, and supports single-decode reuse + skipUpscale", async () => {
    // 2-row short strip (1000x180 <= 240px) where slot 2 sits on Row 2 left of slot 1's x-center
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="180">
      <rect width="1000" height="180" fill="#ffffff" />
      <rect x="350" y="25" width="120" height="32" fill="#111111" />
      <rect x="120" y="110" width="140" height="32" fill="#111111" />
    </svg>`;
    const stripBuf = await sharp(Buffer.from(svg)).png().toBuffer();
    const decoded = await decodeStudentPageContext(stripBuf);
    expect(decoded).not.toBeNull();
    expect(decoded!.width).toBe(1000);
    expect(decoded!.height).toBe(180);

    const twoSqRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: threeBlankRubric.subquestions.slice(0, 2)
    };

    const bundle = await composeNextGenVisuals({
      imageBuffer: stripBuf,
      rubric: twoSqRubric,
      decodedPage: decoded,
      skipUpscale: true,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [320, 80, 520, 420],
            hasHandwrittenInk: true,
            inkBoundingBox: [340, 110, 480, 360],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "2",
            printedSlotBox: [100, 560, 300, 880],
            hasHandwrittenInk: true,
            inkBoundingBox: [115, 590, 270, 820],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          }
        ]
      }
    });

    // Must NOT transpose boxes: slot 1 stays in top half, slot 2 stays in bottom half
    expect(bundle.crops.get("1")!.cropAudit.sourceBox[1]).toBeLessThan(200);
    expect(bundle.crops.get("2")!.cropAudit.sourceBox[1]).toBeGreaterThan(500);
    expect(bundle.crops.get("1")!.cropAudit.upscaleFactor).toBe(1);

    // Slightly different pixel dimensions with same aspect ratio bucket (1010x182 -> ar55 vs 1000x180 -> ar56; 996x179 -> ar56)
    const siblingBuf = await createSyntheticImage(996, 179);
    const recoveredBundle = await composeNextGenVisuals({
      imageBuffer: siblingBuf,
      rubric: twoSqRubric,
      blindPerception: { isSheetEntirelyBlank: false, regions: [] }
    });
    expect(recoveredBundle.crops.get("1")!.cropAudit.usedBatchPriorFallback).toBe(true);
    expect(recoveredBundle.crops.get("1")!.cropAudit.sourceBox).toEqual([320, 80, 520, 420]);
  });

  it("recovers wide single-blank underlines (>65% page width) and enforces symmetric midpoint fencing when nudging adjacent small crops", async () => {
    // Wide single-blank underline spanning 75% of page width (x=80..760 on 900x360)
    const wideSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="360">
      <rect width="900" height="360" fill="#ffffff" />
      <line x1="80" y1="220" x2="760" y2="220" stroke="#111111" stroke-width="3" />
      <rect x="260" y="180" width="90" height="28" fill="#111111" />
    </svg>`;
    const wideBuf = await sharp(Buffer.from(wideSvg)).png().toBuffer();
    const oneSqRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: [threeBlankRubric.subquestions[1]!]
    };
    const wideBundle = await composeNextGenVisuals({
      imageBuffer: wideBuf,
      rubric: oneSqRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "2",
          // Drifted into empty top corner -> must recover via wide underline slot
          printedSlotBox: [20, 20, 120, 100],
          hasHandwrittenInk: true,
          inkBoundingBox: [30, 30, 100, 90],
          presence: "confirmed_answer",
          inkSegments: [],
          structureSlots: makeEmptySlots(),
          effectiveTranscription: "4",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.9
        }]
      }
    });
    expect(wideBundle.crops.get("2")!.cropAudit.autoRecoveredFromMisalignment).toBe(true);
    expect(wideBundle.crops.get("2")!.cropAudit.foregroundInkPixels).toBeGreaterThanOrEqual(45);

    // Adjacent small crops grazing their facing edges must never overlap after edge nudging
    const adjSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="400">
      <rect width="900" height="400" fill="#ffffff" />
      <rect x="200" y="160" width="122" height="40" fill="#111111" />
      <rect x="342" y="160" width="122" height="40" fill="#111111" />
    </svg>`;
    const adjBuf = await sharp(Buffer.from(adjSvg)).png().toBuffer();
    const adjRubric: Rubric = {
      ...threeBlankRubric,
      subquestions: threeBlankRubric.subquestions.slice(0, 2)
    };
    const adjBundle = await composeNextGenVisuals({
      imageBuffer: adjBuf,
      rubric: adjRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [220, 390, 336, 510],
            hasHandwrittenInk: true,
            inkBoundingBox: [222, 400, 336, 500],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          },
          {
            subquestionId: "2",
            printedSlotBox: [400, 390, 520, 510],
            hasHandwrittenInk: true,
            inkBoundingBox: [400, 400, 516, 500],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      }
    });
    const box1 = adjBundle.crops.get("1")!.cropAudit.pixelBox;
    const box2 = adjBundle.crops.get("2")!.cropAudit.pixelBox;
    expect(box1.left + box1.width).toBeLessThanOrEqual(box2.left);
  });

  it("crops medium-margin sheets (areaRatio ~0.78 <= 0.86) as WebP q90 and caps oversized anchor map to 1600px", async () => {
    // 1000x800 sheet with content occupying x=60..840, y=50..680 -> ~0.76 areaRatio after padding
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="800">
      <rect width="1000" height="800" fill="#ffffff" />
      <rect x="60" y="50" width="60" height="26" fill="#111111" />
      <rect x="780" y="50" width="60" height="26" fill="#111111" />
      <rect x="60" y="654" width="60" height="26" fill="#111111" />
      <rect x="780" y="654" width="60" height="26" fill="#111111" />
    </svg>`;
    const mediumBuf = await sharp(Buffer.from(svg)).png().toBuffer();
    const viewport = await prepareStage1ContentViewport(mediumBuf, {
      mimeType: "image/png",
      base64: mediumBuf.toString("base64"),
      label: "full"
    });
    expect(viewport.applied).toBe(true);
    expect(viewport.image.mimeType).toBe("image/webp");

    // 2400x3200 page -> anchorMapBuffer should be capped to <= 1600px
    const largeBuf = await createSyntheticImage(2400, 3200);
    const largeBundle = await composeNextGenVisuals({
      imageBuffer: largeBuf,
      rubric: threeBlankRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [100, 100, 300, 200],
            hasHandwrittenInk: true,
            inkBoundingBox: [120, 120, 280, 180],
            presence: "confirmed_answer",
            inkSegments: [],
            structureSlots: makeEmptySlots(),
            effectiveTranscription: "A",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      }
    });
    const anchorMeta = await sharp(largeBundle.anchorMapBuffer).metadata();
    expect(anchorMeta.format).toBe("webp");
    expect(Math.max(anchorMeta.width ?? 0, anchorMeta.height ?? 0)).toBeLessThanOrEqual(1600);
  });
});
