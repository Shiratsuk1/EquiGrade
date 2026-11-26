export type NormalizedRect = [number, number, number, number];

export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface PiiMaskRegion {
  id: string;
  label: string;
  /** Normalized [x, y, w, h] coordinates in [0, 1]. */
  rect: NormalizedRect;
  /** Optional 0-based page offset within each student booklet; omit to mask every page. */
  pageOffset?: number;
}

export interface PiiMaskConfig {
  enabled: boolean;
  /** Top header ratio in [0, 0.5] masked across full page width (name / exam ID / QR bar). */
  headerMaskRatio?: number;
  /** Additional custom normalized regions to mask before slicing or VLM dispatch. */
  regions?: PiiMaskRegion[];
  /** Solid fill color for masked pixels. Defaults to white { r: 255, g: 255, b: 255 }. */
  fillColor?: RgbColor;
}

export interface QuestionRegionTemplate {
  questionId: string;
  questionLabel: string;
  /** 0-based page offset within each student booklet (0 .. pagesPerStudent - 1). */
  pageOffset: number;
  /** Normalized [x, y, w, h] crop rectangle in [0, 1]. */
  rect: NormalizedRect;
  /** Optional crop-local PII mask regions applied inside the cropped question image. */
  localPiiMaskRegions?: PiiMaskRegion[];
}

export interface PageMappingRule {
  pageOffset: number;
  questionId: string;
  questionLabel: string;
}

export type BatchSlicingMode = "region_boxes" | "page_mapping";
export type BatchSliceOutputFormat = "webp" | "png" | "jpeg";

export interface StudentPiiInput {
  realStudentId: string;
  studentName?: string;
  examNumber?: string;
  className?: string;
  sourceFileName?: string;
  metadata?: Record<string, string>;
}

/** Local-only real student identity mapping entry. Never serialized into external VLM payloads. */
export interface PiiMappingEntry {
  anonymousId: string;
  anonymousLabel: string;
  bookletIndex: number;
  realStudentId: string;
  studentName?: string;
  examNumber?: string;
  className?: string;
  sourceFileName?: string;
  sourcePageRange?: [number, number];
  createdAt: string;
  metadata?: Record<string, string>;
}

export interface BatchSlicingConfig {
  templateName: string;
  mode: BatchSlicingMode;
  pagesPerStudent: number;
  regions?: QuestionRegionTemplate[];
  pageMappings?: PageMappingRule[];
  piiMask: PiiMaskConfig;
  /** Optional student roster aligned by booklet index; stored exclusively in local encrypted PII vault. */
  studentRoster?: StudentPiiInput[];
  anonymousLabelPrefix?: string;
  shuffleAnonymousOrder?: boolean;
  outputFormat?: BatchSliceOutputFormat;
  chunkSize?: number;
  maxConcurrency?: number;
  maxTotalPages?: number;
}

/** Model-safe slice descriptor. Structurally excludes all real student PII. */
export interface SanitizedSliceItem {
  sliceId: string;
  batchId: string;
  anonymousId: string;
  anonymousLabel: string;
  questionId: string;
  questionLabel: string;
  sourcePageIndex: number;
  pageOffset: number;
  cropNormalizedRect: NormalizedRect;
  cropPixelRect: PixelRect;
  appliedPiiMaskRects: PixelRect[];
  width: number;
  height: number;
  mimeType: string;
  bytes: number;
  sha256: string;
  fileName: string;
  assetUrl: string;
}

export interface SlicingBatchSummary {
  batchId: string;
  templateName: string;
  mode: BatchSlicingMode;
  status: "completed" | "failed";
  createdAt: string;
  completedAt: string;
  pagesPerStudent: number;
  totalSourcePages: number;
  totalBooklets: number;
  totalSlices: number;
  chunkSize: number;
  chunksProcessed: number;
  maxConcurrency: number;
  maxTotalPages: number;
  peakInFlightPages: number;
  outputFormat: BatchSliceOutputFormat;
  piiMaskEnabled: boolean;
  piiVaultEncrypted: boolean;
  questionIds: string[];
  warnings: string[];
}

export interface SlicingBatchManifest extends SlicingBatchSummary {
  slices: SanitizedSliceItem[];
}

export interface PaginatedSlicesResponse {
  batchId: string;
  total: number;
  offset: number;
  limit: number;
  questionId?: string;
  slices: SanitizedSliceItem[];
}

export interface AnonymousGradingResultInput {
  anonymousId?: string;
  anonymousLabel?: string;
  questionId?: string;
  score?: number;
  maxScore?: number;
  status?: string;
  [key: string]: unknown;
}

export interface BackfilledGradingResult extends AnonymousGradingResultInput {
  matched: boolean;
  realPii?: {
    realStudentId: string;
    studentName?: string;
    examNumber?: string;
    className?: string;
    sourcePageRange?: [number, number];
    metadata?: Record<string, string>;
  };
}

export interface BatchPiiBackfillResponse {
  batchId: string;
  total: number;
  matchedCount: number;
  unmatchedCount: number;
  results: BackfilledGradingResult[];
}
