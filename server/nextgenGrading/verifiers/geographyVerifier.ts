import type { FinalAnswerRule, NextGenConflictTrigger } from "../../../shared/types.js";
import { GEOGRAPHY_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/geography.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import type { SymbolicPrecheckSummary, SymbolicValueRelation } from "../types.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

type ExtendedTrigger =
  | NextGenConflictTrigger
  | "keypoint_hallucination_audit"
  | "band_score_inconsistency"
  | "word_count_threshold_audit";

function asConflictTrigger(trigger: ExtendedTrigger): NextGenConflictTrigger {
  return trigger as NextGenConflictTrigger;
}

const EPS = 1e-4;

function normalizeGeoInput(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:circ|degree)/g, "°")
    .replace(/\\(?:prime)/g, "'")
    .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[＋]/g, "+")
    .replace(/[∶：]/g, ":")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[【]/g, "[")
    .replace(/[】]/g, "]")
    .replace(/[，]/g, ",")
    .replace(/[；]/g, ";")
    .replace(/[＜]/g, "<")
    .replace(/[＞]/g, ">")
    .replace(/[≤]/g, "<=")
    .replace(/[≥]/g, ">=")
    .replace(/[′’]/g, "'")
    .replace(/[″”]/g, "\"")
    .trim();
}

function normalizeCjk(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\s\u3000"'“”‘’《》〈〉「」『』()（）[\]【】{}<>.,，。、;；:：!！?？·—–\-…~]/g, "")
    .trim();
}

function countCjk(raw: string): number {
  const m = raw.match(/[\u4e00-\u9fff]/g);
  return m ? m.length : 0;
}

function computeNgramContainment(query: string, source: string, n = 3): number {
  const q = normalizeCjk(query);
  const s = normalizeCjk(source);
  if (!q || !s) return 0;
  if (q.length < n) return s.includes(q) ? 1 : 0;
  const set = new Set<string>();
  for (let i = 0; i <= s.length - n; i += 1) {
    set.add(s.slice(i, i + n));
  }
  let hits = 0;
  const total = q.length - n + 1;
  for (let i = 0; i < total; i += 1) {
    if (set.has(q.slice(i, i + n))) hits += 1;
  }
  return total > 0 ? hits / total : 0;
}

// ============================================================================
// 1. Latitude / Longitude Coordinate Verifier (Mandatory E/W/N/S Enforcement)
// ============================================================================

export type GeoDirection = "N" | "S" | "E" | "W";

export interface ParsedSingleCoordinate {
  axis: "lat" | "lon" | "unknown";
  direction?: GeoDirection;
  degrees: number;
  minutes: number;
  seconds: number;
  decimalDegrees: number;
  validRange: boolean;
}

export interface ParsedGeoCoordinate {
  kind: "single" | "pair";
  items: ParsedSingleCoordinate[];
}

function parseDmsNumber(degStr: string, minStr?: string, secStr?: string): {
  degrees: number;
  minutes: number;
  seconds: number;
  decimalDegrees: number;
} | null {
  const degrees = Number(degStr);
  const minutes = minStr ? Number(minStr) : 0;
  const seconds = secStr ? Number(secStr) : 0;
  if (!Number.isFinite(degrees) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null;
  if (degrees < 0 || minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60) return null;
  return {
    degrees,
    minutes,
    seconds,
    decimalDegrees: degrees + minutes / 60 + seconds / 3600
  };
}

function mapChineseDir(token: string): GeoDirection | undefined {
  if (token === "北纬" || token === "N") return "N";
  if (token === "南纬" || token === "S") return "S";
  if (token === "东经" || token === "E") return "E";
  if (token === "西经" || token === "W") return "W";
  return undefined;
}

export function parseSingleGeoCoordinate(raw: string): ParsedSingleCoordinate | null {
  const s = normalizeGeoInput(raw).replace(/\s+/g, "");
  if (!s) return null;

  // Pattern A: Chinese prefix (e.g. 北纬30°15', 东经120.5°, 南纬23度26分)
  const cnPrefix = /^(北纬|南纬|东经|西经)(\d+(?:\.\d+)?)(?:°|度)(?:(\d+(?:\.\d+)?)(?:'|分)(?:(\d+(?:\.\d+)?)(?:"|秒))?)?$/.exec(s);
  if (cnPrefix) {
    const dir = mapChineseDir(cnPrefix[1]!);
    const dms = parseDmsNumber(cnPrefix[2]!, cnPrefix[3], cnPrefix[4]);
    if (!dir || !dms) return null;
    const axis = dir === "N" || dir === "S" ? "lat" : "lon";
    const maxVal = axis === "lat" ? 90 : 180;
    return {
      axis,
      direction: dir,
      ...dms,
      validRange: dms.decimalDegrees <= maxVal + EPS
    };
  }

  // Pattern B: Letter suffix or prefix (e.g. 30°N, 120°15'E, N30°, 23.5°S, 116°24'30"E)
  const letterSuffix = /^(\d+(?:\.\d+)?)(?:°|度)(?:(\d+(?:\.\d+)?)(?:'|分)(?:(\d+(?:\.\d+)?)(?:"|秒))?)?([NSEW])$/i.exec(s);
  if (letterSuffix) {
    const dir = letterSuffix[4]!.toUpperCase() as GeoDirection;
    const dms = parseDmsNumber(letterSuffix[1]!, letterSuffix[2], letterSuffix[3]);
    if (!dms) return null;
    const axis = dir === "N" || dir === "S" ? "lat" : "lon";
    const maxVal = axis === "lat" ? 90 : 180;
    return {
      axis,
      direction: dir,
      ...dms,
      validRange: dms.decimalDegrees <= maxVal + EPS
    };
  }

  const letterPrefix = /^([NSEW])(\d+(?:\.\d+)?)(?:°|度)(?:(\d+(?:\.\d+)?)(?:'|分)(?:(\d+(?:\.\d+)?)(?:"|秒))?)?$/i.exec(s);
  if (letterPrefix) {
    const dir = letterPrefix[1]!.toUpperCase() as GeoDirection;
    const dms = parseDmsNumber(letterPrefix[2]!, letterPrefix[3], letterPrefix[4]);
    if (!dms) return null;
    const axis = dir === "N" || dir === "S" ? "lat" : "lon";
    const maxVal = axis === "lat" ? 90 : 180;
    return {
      axis,
      direction: dir,
      ...dms,
      validRange: dms.decimalDegrees <= maxVal + EPS
    };
  }

  // Pattern C: Bare degree without direction (e.g. 30°, 120°15', 0°, 180°)
  const bare = /^(\d+(?:\.\d+)?)(?:°|度)(?:(\d+(?:\.\d+)?)(?:'|分)(?:(\d+(?:\.\d+)?)(?:"|秒))?)?$/.exec(s);
  if (bare) {
    const dms = parseDmsNumber(bare[1]!, bare[2], bare[3]);
    if (!dms) return null;
    return {
      axis: "unknown",
      ...dms,
      validRange: dms.decimalDegrees <= 180 + EPS
    };
  }

  return null;
}

export function parseGeoCoordinate(raw: string): ParsedGeoCoordinate | null {
  let s = normalizeGeoInput(raw);
  if (!s) return null;
  // Unwrap outer parentheses e.g. "(30°N, 120°E)"
  const parenMatch = /^\((.+)\)$/.exec(s);
  if (parenMatch) {
    s = parenMatch[1]!.trim();
  }

  // Try pair split by comma / Chinese dunhao / semicolon / whitespace between two degree items
  const pairParts = s.split(/\s*[,、;]\s*/).filter(Boolean);
  if (pairParts.length === 2) {
    const first = parseSingleGeoCoordinate(pairParts[0]!);
    const second = parseSingleGeoCoordinate(pairParts[1]!);
    if (first && second) {
      return { kind: "pair", items: [first, second] };
    }
  }
  // Whitespace-separated pair like "30°N 120°E" or "北纬30° 东经120°"
  const wsParts = s.split(/\s+/).filter(Boolean);
  if (wsParts.length === 2) {
    const first = parseSingleGeoCoordinate(wsParts[0]!);
    const second = parseSingleGeoCoordinate(wsParts[1]!);
    if (first && second) {
      return { kind: "pair", items: [first, second] };
    }
  }

  const single = parseSingleGeoCoordinate(s);
  if (single) {
    return { kind: "single", items: [single] };
  }
  return null;
}

function isNeutralDegree(val: number): boolean {
  return Math.abs(val) <= EPS || Math.abs(val - 180) <= EPS;
}

function isOppositeDirection(a?: GeoDirection, b?: GeoDirection): boolean {
  return (a === "N" && b === "S")
    || (a === "S" && b === "N")
    || (a === "E" && b === "W")
    || (a === "W" && b === "E");
}

function compareSingleCoord(
  student: ParsedSingleCoordinate,
  ref: ParsedSingleCoordinate
): { status: PhysicsAnswerComparisonStatus; valueRelation: SymbolicValueRelation; reason: string; missingDirection?: boolean } {
  if (!student.validRange) {
    return {
      status: "contradictory",
      valueRelation: "unequal",
      reason: `经纬度数值超出有效地理范围（${student.decimalDegrees}°）。`
    };
  }

  const valueMatches = Math.abs(student.decimalDegrees - ref.decimalDegrees) <= 0.01;

  // Mandatory E/W/N/S direction check (except 0° and 180°)
  if (ref.direction && !isNeutralDegree(ref.decimalDegrees)) {
    if (!student.direction) {
      return {
        status: "contradictory",
        valueRelation: "unequal",
        missingDirection: true,
        reason: `缺少经纬度方向标识（E/W/N/S）：标准答案为 ${ref.degrees}°${ref.minutes ? `${ref.minutes}'` : ""}${ref.direction}，卷面未标注方向。`
      };
    }
    if (isOppositeDirection(student.direction, ref.direction)) {
      return {
        status: "contradictory",
        valueRelation: "sign_inverted",
        reason: `经纬度方向相反：卷面为 ${student.direction}，标准答案为 ${ref.direction}。`
      };
    }
    if (student.direction !== ref.direction) {
      return {
        status: "contradictory",
        valueRelation: "unequal",
        reason: `经纬度方向不匹配：卷面为 ${student.direction}，标准答案为 ${ref.direction}。`
      };
    }
  }

  if (!valueMatches) {
    return {
      status: "contradictory",
      valueRelation: "unequal",
      reason: `经纬度数值不相等（卷面 ${student.decimalDegrees.toFixed(2)}°，标答 ${ref.decimalDegrees.toFixed(2)}°）。`
    };
  }

  return {
    status: "equivalent",
    valueRelation: "exact_equal",
    reason: "经纬度数值与方向标识完全等价。"
  };
}

export interface GeoAtomicCheckResult {
  matchedKind: "coordinate" | "zone_time" | "elevation_interval" | "solar_altitude" | "choice" | "confusable_veto";
  status: PhysicsAnswerComparisonStatus;
  valueRelation: SymbolicValueRelation;
  reason: string;
  vetoReason?: string;
  advisoryNotes?: string[];
}

export function verifyGeoCoordinate(
  studentRaw: string,
  rules: readonly FinalAnswerRule[]
): GeoAtomicCheckResult | null {
  // Only trigger coordinate matcher if at least one rule parses as a directional coordinate (has E/W/N/S) or a coordinate pair
  const parsedRules = rules
    .map((r) => parseGeoCoordinate(r.expression))
    .filter((p): p is ParsedGeoCoordinate =>
      Boolean(p && (p.kind === "pair" || p.items.some((it) => Boolean(it.direction))))
    );
  if (parsedRules.length === 0) return null;

  const student = parseGeoCoordinate(studentRaw);
  if (!student) return null;

  let bestMismatch: GeoAtomicCheckResult | null = null;

  for (const ref of parsedRules) {
    if (ref.kind !== student.kind) continue;

    if (ref.kind === "single") {
      const cmp = compareSingleCoord(student.items[0]!, ref.items[0]!);
      if (cmp.status === "equivalent") {
        return {
          matchedKind: "coordinate",
          status: "equivalent",
          valueRelation: "exact_equal",
          reason: cmp.reason
        };
      }
      bestMismatch = {
        matchedKind: "coordinate",
        status: cmp.status,
        valueRelation: cmp.valueRelation,
        reason: cmp.reason,
        ...(cmp.missingDirection ? { vetoReason: cmp.reason } : {})
      };
      continue;
    }

    // Coordinate pair: allow (lat, lon) or (lon, lat) when both axes are explicitly tagged
    const [s0, s1] = student.items as [ParsedSingleCoordinate, ParsedSingleCoordinate];
    const [r0, r1] = ref.items as [ParsedSingleCoordinate, ParsedSingleCoordinate];

    const direct0 = compareSingleCoord(s0, r0);
    const direct1 = compareSingleCoord(s1, r1);
    if (direct0.status === "equivalent" && direct1.status === "equivalent") {
      return {
        matchedKind: "coordinate",
        status: "equivalent",
        valueRelation: "exact_equal",
        reason: "经纬度坐标对数值与 E/W/N/S 方向完全匹配。"
      };
    }

    const swapped0 = compareSingleCoord(s0, r1);
    const swapped1 = compareSingleCoord(s1, r0);
    if (
      s0.axis !== "unknown"
      && s1.axis !== "unknown"
      && s0.axis !== s1.axis
      && swapped0.status === "equivalent"
      && swapped1.status === "equivalent"
    ) {
      return {
        matchedKind: "coordinate",
        status: "equivalent",
        valueRelation: "exact_equal",
        reason: "经纬度坐标对（经纬顺序互换且方向标识完整）完全等价。"
      };
    }

    const missingDirReason = direct0.missingDirection
      ? direct0.reason
      : direct1.missingDirection
        ? direct1.reason
        : undefined;
    const inverted = direct0.valueRelation === "sign_inverted" || direct1.valueRelation === "sign_inverted";
    bestMismatch = {
      matchedKind: "coordinate",
      status: "contradictory",
      valueRelation: inverted ? "sign_inverted" : "unequal",
      reason: missingDirReason ?? `${direct0.status !== "equivalent" ? direct0.reason : direct1.reason}`,
      ...(missingDirReason ? { vetoReason: missingDirReason } : {})
    };
  }

  return bestMismatch;
}

// ============================================================================
// 2. Time Zone / Local Time Format Equivalence Verifier
// ============================================================================

export interface ParsedGeoZoneTime {
  /** Minutes since 00:00 (0..1440; 1440 represents explicit 24:00) */
  totalMinutes: number;
  dayOffset?: number;
  dateLabel?: string;
  normalizedLabel: string;
}

export function parseGeoZoneTime(raw: string): ParsedGeoZoneTime | null {
  let s = normalizeGeoInput(raw);
  if (!s) return null;

  // Strip optional leading time-zone label like "北京时间" / "区时" / "地方时"
  s = s.replace(/^(?:北京时间|当地时间|区时|地方时|东[一二三四五六七八九十\d]+区|西[一二三四五六七八九十\d]+区)\s*[:=]?\s*/, "").trim();

  let dayOffset: number | undefined;
  let dateLabel: string | undefined;

  const datePrefix = /^(\d{1,2}月\d{1,2}[日号])\s*/.exec(s);
  if (datePrefix) {
    dateLabel = datePrefix[1]!.replace("号", "日");
    s = s.slice(datePrefix[0].length).trim();
  } else if (/^(?:次日|第二天|明天)\s*/.test(s)) {
    dayOffset = 1;
    s = s.replace(/^(?:次日|第二天|明天)\s*/, "").trim();
  } else if (/^(?:前一日|前一天|昨日|昨天)\s*/.test(s)) {
    dayOffset = -1;
    s = s.replace(/^(?:前一日|前一天|昨日|昨天)\s*/, "").trim();
  } else if (/^(?:当日|当天|今日|今天)\s*/.test(s)) {
    dayOffset = 0;
    s = s.replace(/^(?:当日|当天|今日|今天)\s*/, "").trim();
  }

  let meridiem: "am" | "pm" | "noon" | "midnight" | undefined;
  if (/^(?:凌晨|早上|早晨|上午)\s*/.test(s)) {
    meridiem = "am";
    s = s.replace(/^(?:凌晨|早上|早晨|上午)\s*/, "").trim();
  } else if (/^(?:中午)\s*/.test(s)) {
    meridiem = "noon";
    s = s.replace(/^(?:中午)\s*/, "").trim();
  } else if (/^(?:下午|傍晚|晚上|晚|夜里|夜间)\s*/.test(s)) {
    meridiem = "pm";
    s = s.replace(/^(?:下午|傍晚|晚上|晚|夜里|夜间)\s*/, "").trim();
  } else if (/^(?:午夜|半夜|子夜)\s*/.test(s)) {
    meridiem = "midnight";
    s = s.replace(/^(?:午夜|半夜|子夜)\s*/, "").trim();
  }

  let trailingMeridiem: "am" | "pm" | undefined;
  if (/\s*a\.?m\.?$/i.test(s)) {
    trailingMeridiem = "am";
    s = s.replace(/\s*a\.?m\.?$/i, "").trim();
  } else if (/\s*p\.?m\.?$/i.test(s)) {
    trailingMeridiem = "pm";
    s = s.replace(/\s*p\.?m\.?$/i, "").trim();
  }
  const effectiveMeridiem = meridiem ?? trailingMeridiem;

  let hours: number | null = null;
  let minutes = 0;

  // Format 1: HH:MM(:SS)?
  const colonMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (colonMatch) {
    hours = Number(colonMatch[1]);
    minutes = Number(colonMatch[2]);
  }

  // Format 2: H时(M分|半|整)? / H点(M分|半|整)?
  if (hours === null) {
    const cnMatch = /^(\d{1,2})\s*(?:时|点)(?:\s*(?:(\d{1,2})\s*分?|半|整))?$/.exec(s);
    if (cnMatch) {
      hours = Number(cnMatch[1]);
      if (cnMatch[2] !== undefined) {
        minutes = Number(cnMatch[2]);
      } else if (s.includes("半")) {
        minutes = 30;
      } else {
        minutes = 0;
      }
    }
  }

  // Format 3: bare integer hour ONLY when explicit AM/PM meridiem was present (e.g. "2 PM")
  if (hours === null && trailingMeridiem) {
    const bareMatch = /^(\d{1,2})$/.exec(s);
    if (bareMatch) {
      hours = Number(bareMatch[1]);
      minutes = 0;
    }
  }

  if (hours === null || !Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (minutes < 0 || minutes >= 60) return null;

  if (effectiveMeridiem === "pm") {
    if (hours >= 1 && hours <= 11) hours += 12;
  } else if (effectiveMeridiem === "am") {
    if (hours === 12) hours = 0;
  } else if (effectiveMeridiem === "midnight") {
    if (hours === 12) hours = 0;
  } else if (effectiveMeridiem === "noon") {
    if (hours < 11 || hours > 13) return null;
  }

  if (hours < 0 || hours > 24 || (hours === 24 && minutes > 0)) return null;

  const totalMinutes = hours * 60 + minutes;
  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  return {
    totalMinutes,
    ...(dayOffset !== undefined ? { dayOffset } : {}),
    ...(dateLabel ? { dateLabel } : {}),
    normalizedLabel: `${dateLabel ? `${dateLabel} ` : dayOffset === 1 ? "次日 " : dayOffset === -1 ? "前一日 " : ""}${hh}:${mm}`
  };
}

export function verifyGeoZoneTime(
  studentRaw: string,
  rules: readonly FinalAnswerRule[]
): GeoAtomicCheckResult | null {
  const parsedRules = rules
    .map((r) => parseGeoZoneTime(r.expression))
    .filter((p): p is ParsedGeoZoneTime => Boolean(p));
  if (parsedRules.length === 0) return null;

  const student = parseGeoZoneTime(studentRaw);
  if (!student) return null;

  for (const ref of parsedRules) {
    // Check explicit date / day-offset conflicts
    if (ref.dateLabel && student.dateLabel && ref.dateLabel !== student.dateLabel) {
      continue;
    }
    if (ref.dateLabel && !student.dateLabel) {
      return {
        matchedKind: "zone_time",
        status: "contradictory",
        valueRelation: "unequal",
        reason: `区时缺少日期标识：标准答案为 ${ref.normalizedLabel}，卷面仅写 ${student.normalizedLabel}。`
      };
    }
    if (ref.dayOffset !== undefined && ref.dayOffset !== 0) {
      if (student.dayOffset !== ref.dayOffset) {
        return {
          matchedKind: "zone_time",
          status: "contradictory",
          valueRelation: "unequal",
          reason: `区时跨日偏移不匹配：标准答案为 ${ref.normalizedLabel}，卷面为 ${student.normalizedLabel}。`
        };
      }
    }

    const sameClock =
      student.totalMinutes === ref.totalMinutes
      || (student.totalMinutes === 0 && ref.totalMinutes === 1440)
      || (student.totalMinutes === 1440 && ref.totalMinutes === 0);

    if (sameClock) {
      return {
        matchedKind: "zone_time",
        status: "equivalent",
        valueRelation: "exact_equal",
        reason: `区时格式等价匹配（${student.normalizedLabel} ≡ ${ref.normalizedLabel}）。`
      };
    }
  }

  return {
    matchedKind: "zone_time",
    status: "contradictory",
    valueRelation: "unequal",
    reason: `区时数值不匹配（卷面 ${student.normalizedLabel}，标答 ${parsedRules.map((r) => r.normalizedLabel).join(" / ")}）。`
  };
}

// ============================================================================
// 3. Relative Elevation Difference / Geographic Range Interval Verifier
// ============================================================================

export interface ParsedGeoRangeInterval {
  low: number;
  high: number;
  lowInclusive: boolean;
  highInclusive: boolean;
  /** True when written with tilde/dash like "400~600m" where endpoints are conventional open/range notation */
  isTildeRange: boolean;
  canonicalUnit: "m" | "degC" | "mm" | "percent" | "none";
}

function normalizeUnitMultiplier(unitRaw?: string): { unit: ParsedGeoRangeInterval["canonicalUnit"]; factor: number } {
  const u = (unitRaw ?? "").trim().toLowerCase();
  if (!u) return { unit: "none", factor: 1 };
  if (u === "m" || u === "米") return { unit: "m", factor: 1 };
  if (u === "km" || u === "千米" || u === "公里") return { unit: "m", factor: 1000 };
  if (u === "℃" || u === "°c" || u === "度") return { unit: "degC", factor: 1 };
  if (u === "mm" || u === "毫米") return { unit: "mm", factor: 1 };
  if (u === "%") return { unit: "percent", factor: 1 };
  return { unit: "none", factor: 1 };
}

export function parseGeoRangeInterval(raw: string): ParsedGeoRangeInterval | null {
  const s = normalizeGeoInput(raw).replace(/\s+/g, "");
  if (!s) return null;

  // Format 1: Bracket interval e.g. "(400,600)m", "[400,600]米", "(0.4,0.6)km"
  const bracketMatch = /^([(\[])([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)([)\]])(km|千米|公里|m|米|℃|°c|mm|毫米|%)?$/i.exec(s);
  if (bracketMatch) {
    const { unit, factor } = normalizeUnitMultiplier(bracketMatch[5]);
    const low = Number(bracketMatch[2]) * factor;
    const high = Number(bracketMatch[3]) * factor;
    if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
    return {
      low,
      high,
      lowInclusive: bracketMatch[1] === "[",
      highInclusive: bracketMatch[4] === "]",
      isTildeRange: false,
      canonicalUnit: unit
    };
  }

  // Format 2: Compound inequality e.g. "400<H<600", "400m<ΔH<600m", "400<=h<=600米"
  const ineqMatch = /^([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米|℃|mm|%)?(<=|<)(?:[A-Za-zΔ△\u4e00-\u9fff]{1,6})(<=|<)([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米|℃|mm|%)?$/i.exec(s);
  if (ineqMatch) {
    const uLeft = normalizeUnitMultiplier(ineqMatch[2] ?? ineqMatch[6]);
    const uRight = normalizeUnitMultiplier(ineqMatch[6] ?? ineqMatch[2]);
    if (uLeft.unit !== uRight.unit) return null;
    const low = Number(ineqMatch[1]) * uLeft.factor;
    const high = Number(ineqMatch[5]) * uRight.factor;
    if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
    return {
      low,
      high,
      lowInclusive: ineqMatch[3] === "<=",
      highInclusive: ineqMatch[4] === "<=",
      isTildeRange: false,
      canonicalUnit: uLeft.unit
    };
  }

  // Format 3: Tilde/dash/Chinese range e.g. "400~600m", "400-600米", "400米到600米", "大于400米小于600米"
  const cnIneq = /^(?:大于|高于|超过)([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米)?(?:且|,|、)?(?:小于|低于|不超过)([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米)?$/i.exec(s);
  if (cnIneq) {
    const uL = normalizeUnitMultiplier(cnIneq[2] ?? cnIneq[4]);
    const uR = normalizeUnitMultiplier(cnIneq[4] ?? cnIneq[2]);
    if (uL.unit !== uR.unit) return null;
    const low = Number(cnIneq[1]) * uL.factor;
    const high = Number(cnIneq[3]) * uR.factor;
    if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
    return {
      low,
      high,
      lowInclusive: false,
      highInclusive: s.includes("不超过"),
      isTildeRange: false,
      canonicalUnit: uL.unit
    };
  }

  const tildeMatch = /^([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米|℃|mm|%)?(?:~|～|-|到|至)([+-]?\d+(?:\.\d+)?)(km|千米|公里|m|米|℃|mm|%)?$/i.exec(s);
  if (tildeMatch) {
    const uL = normalizeUnitMultiplier(tildeMatch[2] ?? tildeMatch[4]);
    const uR = normalizeUnitMultiplier(tildeMatch[4] ?? tildeMatch[2]);
    if (uL.unit !== uR.unit) return null;
    const low = Number(tildeMatch[1]) * uL.factor;
    const high = Number(tildeMatch[3]) * uR.factor;
    if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
    return {
      low,
      high,
      lowInclusive: false,
      highInclusive: false,
      isTildeRange: true,
      canonicalUnit: uL.unit
    };
  }

  return null;
}

export function verifyGeoRangeInterval(
  studentRaw: string,
  rules: readonly FinalAnswerRule[]
): GeoAtomicCheckResult | null {
  const parsedRules = rules
    .map((r) => parseGeoRangeInterval(r.unit ? `${r.expression}${r.unit}` : r.expression))
    .filter((p): p is ParsedGeoRangeInterval => Boolean(p));
  if (parsedRules.length === 0) return null;

  const student = parseGeoRangeInterval(studentRaw);
  if (!student) return null;

  for (const ref of parsedRules) {
    const unitConflict =
      ref.canonicalUnit !== "none"
      && student.canonicalUnit !== "none"
      && ref.canonicalUnit !== student.canonicalUnit;
    if (unitConflict) continue;

    const boundsMatch =
      Math.abs(student.low - ref.low) <= EPS
      && Math.abs(student.high - ref.high) <= EPS;
    if (!boundsMatch) continue;

    const endpointsMatch =
      (student.lowInclusive === ref.lowInclusive && student.highInclusive === ref.highInclusive)
      || (student.isTildeRange && !ref.lowInclusive && !ref.highInclusive)
      || (ref.isTildeRange && !student.lowInclusive && !student.highInclusive);

    if (endpointsMatch) {
      return {
        matchedKind: "elevation_interval",
        status: "equivalent",
        valueRelation: "exact_equal",
        reason: `高差/地理区间端点等价匹配（${student.lowInclusive ? "[" : "("}${student.low}, ${student.high}${student.highInclusive ? "]" : ")"}）。`
      };
    }

    return {
      matchedKind: "elevation_interval",
      status: "contradictory",
      valueRelation: "unequal",
      reason: `区间数值上下界一致，但开闭端点不匹配（卷面 ${student.lowInclusive ? "[" : "("}${student.low},${student.high}${student.highInclusive ? "]" : ")"} vs 标答 ${ref.lowInclusive ? "[" : "("}${ref.low},${ref.high}${ref.highInclusive ? "]" : ")"}）。`
    };
  }

  return {
    matchedKind: "elevation_interval",
    status: "contradictory",
    valueRelation: "unequal",
    reason: `高差/地理区间上下界不匹配（卷面 [${student.low}, ${student.high}]）。`
  };
}

// ============================================================================
// 4. Solar Altitude Angle Verifier (正午太阳高度角 0°–90°)
// ============================================================================

export interface ParsedSolarAltitude {
  decimalDegrees: number;
  validRange: boolean;
}

export function parseSolarAltitude(raw: string): ParsedSolarAltitude | null {
  let s = normalizeGeoInput(raw).replace(/\s+/g, "");
  if (!s) return null;
  s = s.replace(/^(?:H|h|正午太阳高度角?|太阳高度角?)=/i, "");
  // Reject directional coordinates (those belong to coordinate verifier)
  if (/[NSEW北南东西]/i.test(s)) return null;

  const m = /^([+-]?\d+(?:\.\d+)?)(?:°|度)(?:(\d+(?:\.\d+)?)(?:'|分))?$/.exec(s);
  if (!m) return null;
  const deg = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (!Number.isFinite(deg) || !Number.isFinite(min) || min < 0 || min >= 60) return null;
  const decimalDegrees = deg >= 0 ? deg + min / 60 : deg - min / 60;
  return {
    decimalDegrees,
    validRange: decimalDegrees >= -EPS && decimalDegrees <= 90 + EPS
  };
}

export function verifySolarAltitude(
  studentRaw: string,
  rules: readonly FinalAnswerRule[],
  contextText?: string
): GeoAtomicCheckResult | null {
  const isSolarContext = /(?:太阳高度|正午太阳|直射点|纬度差)/.test(contextText ?? "");
  const parsedRules = rules
    .map((r) => parseSolarAltitude(r.expression))
    .filter((p): p is ParsedSolarAltitude => Boolean(p));
  if (parsedRules.length === 0) return null;

  const student = parseSolarAltitude(studentRaw);
  if (!student) return null;

  if (!student.validRange && isSolarContext) {
    const reason = `正午太阳高度角物理越界（${student.decimalDegrees.toFixed(2)}° 不在 [0°, 90°] 区间内）。`;
    return {
      matchedKind: "solar_altitude",
      status: "contradictory",
      valueRelation: "unequal",
      reason,
      vetoReason: reason
    };
  }

  for (const ref of parsedRules) {
    if (Math.abs(student.decimalDegrees - ref.decimalDegrees) <= 0.02) {
      return {
        matchedKind: "solar_altitude",
        status: "equivalent",
        valueRelation: "exact_equal",
        reason: `太阳高度角等价匹配（${student.decimalDegrees.toFixed(2)}° ≡ ${ref.decimalDegrees.toFixed(2)}°）。`
      };
    }
    // Huang-Chi obliquity 23°26' vs 23.5° produces a 0.067° convention delta (e.g. 66°34' vs 66.5°)
    if (isSolarContext && Math.abs(student.decimalDegrees - ref.decimalDegrees) <= 0.08) {
      return {
        matchedKind: "solar_altitude",
        status: "convention_unclear",
        valueRelation: "unparsed",
        reason: `太阳高度角差值 ${(Math.abs(student.decimalDegrees - ref.decimalDegrees)).toFixed(3)}° 疑似源于黄赤交角 23°26' 与 23.5° 取值约定差异，需结合题干约定复核。`,
        advisoryNotes: ["检测为 23°26' 与 23.5° 近似约定微小偏差，请按题干精度约定裁决。"]
      };
    }
  }

  return {
    matchedKind: "solar_altitude",
    status: "contradictory",
    valueRelation: "unequal",
    reason: `角度数值不匹配（卷面 ${student.decimalDegrees.toFixed(2)}°，标答 ${parsedRules.map((r) => `${r.decimalDegrees.toFixed(2)}°`).join(" / ")}）。`
  };
}

// ============================================================================
// 5. Combined Atomic Verifier Entry
// ============================================================================

function checkConfusableTerms(
  studentExpr: string,
  rules: readonly FinalAnswerRule[]
): { correct: string; wrong: string; note?: string } | null {
  const entries = GEOGRAPHY_SUBJECT_PACK.confusableCharacters ?? [];
  const ruleText = rules.map((r) => r.expression).join(" ");
  for (const entry of entries) {
    if (!ruleText.includes(entry.correct)) continue;
    for (const wrong of entry.confusables) {
      if (studentExpr.includes(wrong) && !studentExpr.includes(entry.correct)) {
        return { correct: entry.correct, wrong, note: entry.note };
      }
    }
  }
  return null;
}

function normalizeChoice(raw: string, patternStr: string): string | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned) return null;
  let regex: RegExp;
  try {
    regex = new RegExp(patternStr, "i");
  } catch {
    regex = /^[A-F]{1,6}$/i;
  }
  if (!regex.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

function toAtomicOutput(
  input: AtomicAnswerVerifyInput,
  res: GeoAtomicCheckResult
): AtomicAnswerVerifyOutput {
  const matchingCandidates = res.status === "equivalent" ? [input.studentExpr.trim()] : [];
  const nonMatchingCandidates = res.status === "contradictory" ? [input.studentExpr.trim()] : [];
  return {
    summary: {
      subquestionId: input.subquestion.id,
      effectiveExpression: input.studentExpr.trim(),
      effectiveMatchStatus: res.status,
      effectiveReason: res.reason,
      valueRelation: res.valueRelation,
      precisionRelation: "not_applicable",
      significantFiguresExpected: null,
      significantFiguresObserved: null,
      significantFiguresSatisfied: null,
      matchingCandidates,
      nonMatchingCandidates,
      promptDigest: `[${input.subquestion.id}] 地理确定性预检(${res.matchedKind})="${input.studentExpr.trim()}" -> ${res.status}（${res.reason}）`
    },
    ...(res.vetoReason ? { vetoReason: res.vetoReason } : {}),
    ...(res.advisoryNotes ? { advisoryNotes: res.advisoryNotes } : {}),
    ...(res.status === "convention_unclear" || res.vetoReason
      ? { extraConflictTriggers: ["score_sensitive_ambiguity"] as NextGenConflictTrigger[] }
      : {})
  };
}

export function verifyGeographyAtomicAnswer(
  input: AtomicAnswerVerifyInput
): AtomicAnswerVerifyOutput | null {
  const trimmed = input.studentExpr.trim();
  if (!trimmed || input.rules.length === 0) return null;

  // 1. Confusable geography terminology veto (冲积扇/冲击扇, 鞍部/安部, 陡崖/陡涯, 锋面/峰面...)
  const confusable = checkConfusableTerms(trimmed, input.rules);
  if (confusable) {
    const vetoReason = `地理专名错别字拦截：卷面作答含「${confusable.wrong}」，规范术语为「${confusable.correct}」${confusable.note ? `（${confusable.note}）` : ""}。`;
    return toAtomicOutput(input, {
      matchedKind: "confusable_veto",
      status: "contradictory",
      valueRelation: "unequal",
      reason: vetoReason,
      vetoReason
    });
  }

  // 2. Coordinate (lat/lon with mandatory E/W/N/S)
  const coordRes = verifyGeoCoordinate(trimmed, input.rules);
  if (coordRes) return toAtomicOutput(input, coordRes);

  // 3. Time zone / local time equivalence
  const timeRes = verifyGeoZoneTime(trimmed, input.rules);
  if (timeRes) return toAtomicOutput(input, timeRes);

  // 4. Relative elevation difference / range interval
  const rangeRes = verifyGeoRangeInterval(trimmed, input.rules);
  if (rangeRes) return toAtomicOutput(input, rangeRes);

  // 5. Solar altitude angle (0°–90°)
  const solarRes = verifySolarAltitude(
    trimmed,
    input.rules,
    `${input.subquestion.title} ${input.questionText ?? ""}`
  );
  if (solarRes) return toAtomicOutput(input, solarRes);

  // 6. Choice question
  const domainPattern = input.subquestion.choiceDomainPattern
    ?? GEOGRAPHY_SUBJECT_PACK.verifierPolicy.defaultChoiceDomainPattern;
  const normalizedRules = input.rules
    .map((r) => normalizeChoice(r.expression, domainPattern))
    .filter((v): v is string => Boolean(v));
  if (normalizedRules.length === input.rules.length) {
    const studentChoice = normalizeChoice(trimmed, domainPattern);
    if (studentChoice) {
      const matched = normalizedRules.includes(studentChoice);
      return toAtomicOutput(input, {
        matchedKind: "choice",
        status: matched ? "equivalent" : "contradictory",
        valueRelation: matched ? "exact_equal" : "unequal",
        reason: matched ? `选项匹配（${studentChoice}）。` : `选项不匹配（卷面 ${studentChoice}，标答 ${normalizedRules.join("/")}）。`
      });
    }
  }

  return null;
}

// ============================================================================
// 6. Subjective Auditors: Causal Chain, Regional Anchoring, Diagram Checklist
// ============================================================================

const PHYSICAL_PROCESS_MECHANISMS = [
  "抬升", "冷却", "凝结", "下沉", "增温", "降温", "增湿", "减湿", "辐合", "辐散",
  "侵蚀", "搬运", "堆积", "沉积", "风化", "溶蚀", "断裂", "隆起", "下切", "溯源",
  "下渗", "蒸发", "蒸腾", "径流", "补给", "顶托", "挟沙", "结冰", "融水",
  "地转偏向", "气压梯度", "海陆热力", "上升流", "寒暖流", "焚风", "逆温", "洋流"
] as const;

const CAUSAL_CONNECTORS = [
  "导致", "促使", "使得", "造成", "引发", "因而", "因此", "从而", "故", "所以", "受", "由于", "随着", "进而", "→", "->"
] as const;

export interface GeoCausalChainAudit {
  hasPhysicalMechanism: boolean;
  hasCausalConnector: boolean;
  isCompleteChain: boolean;
  matchedMechanisms: string[];
  reason: string;
}

export function auditGeographyCausalChain(studentEvidenceText: string): GeoCausalChainAudit {
  const matchedMechanisms = PHYSICAL_PROCESS_MECHANISMS.filter((m) => studentEvidenceText.includes(m));
  const hasCausalConnector = CAUSAL_CONNECTORS.some((c) => studentEvidenceText.includes(c));
  const charCount = countCjk(studentEvidenceText);
  const hasPhysicalMechanism = matchedMechanisms.length > 0;
  const isCompleteChain = hasPhysicalMechanism && (hasCausalConnector || matchedMechanisms.length >= 2);

  if (isCompleteChain) {
    return {
      hasPhysicalMechanism: true,
      hasCausalConnector,
      isCompleteChain: true,
      matchedMechanisms,
      reason: `自然地理因果链完整（含机理词：${matchedMechanisms.slice(0, 3).join("、")}）。`
    };
  }

  return {
    hasPhysicalMechanism,
    hasCausalConnector,
    isCompleteChain: false,
    matchedMechanisms,
    reason: charCount < 10
      ? "自然地理成因作答过于简略，缺少完整“环境前提→物理机制→结果”因果链条。"
      : !hasPhysicalMechanism
        ? "未见明确自然地理物理/地质/气候作用机制词，疑似仅抛结论跳过成因过程。"
        : "虽含地理机理词但缺乏因果过渡链条，需核查是否漏掉关键中间环节。"
  };
}

const UNIVERSAL_LOCATION_TEMPLATES = [
  "交通便利", "市场广阔", "政策支持", "劳动力丰富", "资金充足", "科技发达", "水源充足", "地形平坦"
] as const;

const ENVIRONMENT_CONTRADICTION_PAIRS: ReadonlyArray<{
  stemPattern: RegExp;
  studentContradictionPattern: RegExp;
  label: string;
}> = [
  {
    stemPattern: /(?:荒漠|沙漠|干旱|内流区|塔里木|柴达木|撒哈拉|戈壁|降水量(?:不足|小于|低于)(?:200|100))/,
    studentContradictionPattern: /(?:降水丰富|雨热同期|水网密布|河网密布|气候湿润|水运发达)/,
    label: "干旱荒漠区题干与“降水丰富/水网密布”套话矛盾"
  },
  {
    stemPattern: /(?:横断山|高山峡谷|喀斯特峰丛|地势起伏大|坡度陡|陡峻|青藏高原|海拔(?:4000|5000))/,
    studentContradictionPattern: /(?:地势平坦开阔|平原广阔|一马平川|热量充足|终年高温)/,
    label: "高山/高寒/陡峻地形题干与“地势平坦/热量充足”套话矛盾"
  },
  {
    stemPattern: /(?:高纬|极地|冻土|苔原|西伯利亚|南极|北极)/,
    studentContradictionPattern: /(?:终年高温|热量丰富|生长期长)/,
    label: "高纬高寒区题干与“终年高温/热量丰富”套话矛盾"
  }
];

export interface GeoRegionalAnchoringAudit {
  isHumanLocationContext: boolean;
  usesGenericTemplateOnly: boolean;
  environmentalContradictions: string[];
  matchedTemplatePhrases: string[];
  matchedRegionAnchors: string[];
  reason: string;
}

export function auditGeographyRegionalAnchoring(params: {
  questionText: string;
  studentTranscription: string;
}): GeoRegionalAnchoringAudit {
  const isHumanLocationContext = /(?:区位|布局|选址|农业|工业|城市|城镇化|交通线|港口|措施|可持续发展|产业)/.test(
    params.questionText
  );

  const environmentalContradictions: string[] = [];
  for (const pair of ENVIRONMENT_CONTRADICTION_PAIRS) {
    if (pair.stemPattern.test(params.questionText) && pair.studentContradictionPattern.test(params.studentTranscription)) {
      environmentalContradictions.push(pair.label);
    }
  }

  const matchedTemplatePhrases = UNIVERSAL_LOCATION_TEMPLATES.filter((t) =>
    params.studentTranscription.includes(t)
  );

  // Extract regional map/chart/entity anchors from question stem
  const regionAnchors = new Set<string>();
  const anchorRegexes = [
    /([\u4e00-\u9fff]{2,6}(?:平原|高原|盆地|山地|山脉|丘陵|河|江|湖|海|湾|岛|半岛|港|省|市|国|洲|区|带|谷))/g,
    /(等高线|等温线|等压线|等降水量线|铁路|高速|运河|港口|矿产|煤矿|铁矿|油田|绿洲|梯田|冰川|冻土|荒漠|湿地)/g
  ];
  for (const re of anchorRegexes) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(params.questionText)) !== null) {
      if (m[1]) regionAnchors.add(m[1]);
    }
  }
  const matchedRegionAnchors = [...regionAnchors].filter((a) => params.studentTranscription.includes(a));
  const hasMapRefPhrase = /(?:读图|图示|图中|据图|由图可知|沿河|沿海|沿铁路|西部|东部|南部|北部|上游|下游|迎风坡|背风坡)/.test(
    params.studentTranscription
  );

  const usesGenericTemplateOnly =
    isHumanLocationContext
    && matchedTemplatePhrases.length >= 2
    && matchedRegionAnchors.length === 0
    && !hasMapRefPhrase
    && regionAnchors.size > 0;

  let reason = "区域图文特征锚定核验通过。";
  if (environmentalContradictions.length > 0) {
    reason = `检测到人文/自然区位套话与题图区域特征直接矛盾：${environmentalContradictions.join("；")}。`;
  } else if (usesGenericTemplateOnly) {
    reason = `疑似死背万能区位模板（命中：${matchedTemplatePhrases.join("、")}），未结合题图具体区域地理特征落地分析。`;
  }

  return {
    isHumanLocationContext,
    usesGenericTemplateOnly,
    environmentalContradictions,
    matchedTemplatePhrases,
    matchedRegionAnchors,
    reason
  };
}

export type GeoDiagramSubtype = "isoline" | "profile" | "flow_arrow" | "terminator" | "general";

export interface GeoDiagramChecklistItem {
  id: string;
  label: string;
  patterns: readonly RegExp[];
}

export interface GeoDiagramChecklistAudit {
  subtype: GeoDiagramSubtype;
  requiredElements: string[];
  matchedElements: string[];
  missingElements: string[];
  reason: string;
}

const DIAGRAM_CHECKLISTS: Readonly<Record<GeoDiagramSubtype, readonly GeoDiagramChecklistItem[]>> = {
  isoline: [
    { id: "bend_direction", label: "等值线弯曲方向（凸高为低/凸低为高）", patterns: [/弯曲|凸高|凸低|向高|向低|走向|形态/] },
    { id: "value_label", label: "等值线数值标注与等值距一致", patterns: [/数值|标注|等值距|等高距|刻度|\d+/] },
    { id: "closure_non_intersect", label: "线条闭合/延伸至边界且不相交", patterns: [/闭合|边界|相交|平滑|连续/] }
  ],
  profile: [
    { id: "endpoints", label: "剖面起止点高程", patterns: [/起点|终点|起止|端点|海拔|高程/] },
    { id: "extrema", label: "山峰/谷地/鞍部/陡崖等关键拐点高程", patterns: [/山峰|山顶|山谷|谷地|鞍部|陡崖|最高|最低|极值|拐点/] },
    { id: "slope_curve", label: "坡度陡缓变化与平滑剖面曲线", patterns: [/坡度|陡|缓|平滑|曲线|起伏|走势/] }
  ],
  flow_arrow: [
    { id: "arrow_direction", label: "风向/洋流流向箭头方向", patterns: [/箭头|方向|流向|风向|偏转|西北|东北|西南|东南|偏右|偏左|顺时针|逆时针|向上|向下|向左|向右|斜交/] },
    { id: "position_legend", label: "箭头起止位置与寒暖流/高低压/受力图例区分", patterns: [/高压|低压|气压梯度|F1|F_1|寒流|暖流|实线|虚线|图例|位置|赤道|气压带|风带|等压线|等高线|山谷|河流|垂直|hPa|起点/] }
  ],
  terminator: [
    { id: "morning_evening", label: "晨线/昏线标识与倾斜方向", patterns: [/晨线|昏线|晨昏线|倾斜|切线/] },
    { id: "equator_pole", label: "与赤道交点（6时/18时）及极圈极昼夜范围", patterns: [/赤道|极圈|极昼|极夜|阴影|夜半球|6时|18时|切点/] }
  ],
  general: [
    { id: "core_feature", label: "底图对齐与核心地理作图要素标注", patterns: [/标注|方向|箭头|线条|位置|图例/] }
  ]
};

export function detectGeoDiagramSubtype(contextText: string): GeoDiagramSubtype {
  // Prioritize explicit drawing targets over background base-map terms (e.g. "等压线分布图中画风向" -> flow_arrow,
  // "等高线地形图中绘剖面图" -> profile, "补绘500米等高线" -> isoline).
  if (/(?:补绘|绘制|画出|补全)[^。；;\n]{0,12}(?:等高线|等压线|等温线|等降水量线|等值线)/.test(contextText)) {
    return "isoline";
  }
  if (/(?:地形剖面|剖面图)/.test(contextText)) return "profile";
  if (/(?:晨昏线|晨线|昏线|夜半球)/.test(contextText)) return "terminator";
  if (/(?:风向|洋流|水平气压梯度力|气压梯度力|地转偏向力|热力环流|环流|气旋|反气旋|风带|流向|箭头)/.test(contextText)) {
    return "flow_arrow";
  }
  if (/(?:等高线|等压线|等温线|等降水量线|等值线)/.test(contextText)) return "isoline";
  return "general";
}

export function auditGeographyDiagramChecklist(params: {
  contextText: string;
  diagramObservationText: string;
}): GeoDiagramChecklistAudit {
  const subtype = detectGeoDiagramSubtype(params.contextText);
  const checklist = DIAGRAM_CHECKLISTS[subtype];
  const matchedElements: string[] = [];
  const missingElements: string[] = [];

  for (const item of checklist) {
    if (item.patterns.some((p) => p.test(params.diagramObservationText))) {
      matchedElements.push(item.label);
    } else {
      missingElements.push(item.label);
    }
  }

  return {
    subtype,
    requiredElements: checklist.map((c) => c.label),
    matchedElements,
    missingElements,
    reason: missingElements.length === 0
      ? `地理作图要素清单（${subtype}）核验完备。`
      : `地理作图（${subtype}）清单缺失未观测要素：${missingElements.join("；")}。`
  };
}

function isGeoDiagramSubquestion(input: SubjectivePointAuditInput): boolean {
  if (input.gradingParadigm === "visual_diagram") return true;
  const keywords = GEOGRAPHY_SUBJECT_PACK.diagramKeywords ?? [];
  const titleAndDesc = `${input.subquestion.title} ${input.subquestion.scorePoints.map((p) => p.title).join(" ")}`;
  return keywords.some((kw) => titleAndDesc.includes(kw))
    && /(?:绘|画|作图|补全|标注|剖面|箭头)/.test(titleAndDesc);
}

function isPhysicalCauseContext(text: string): boolean {
  return /(?:成因|形成过程|演变过程|降水|气候|气温|地貌|河流|径流|水循环|洋流|风向|气压|侵蚀|堆积|雪线|林线)/.test(text);
}

export function auditGeographySubjectiveResponse(
  input: SubjectivePointAuditInput
): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();

  const questionText = input.questionText ?? input.rubric.recognizedQuestionText ?? "";
  const transcription = input.studentTranscription.trim();
  const computedWordCount = countCjk(transcription);
  const pointMap = new Map(input.subquestion.scorePoints.map((pt) => [pt.id, pt]));

  // 1. Visual Diagram Checklist Audit
  if (isGeoDiagramSubquestion(input)) {
    const diagramContext = `${input.rubric.title} ${input.subquestion.title} ${questionText}`;
    const observationCorpus = [
      transcription,
      ...input.pointDecisions.map((d) => `${d.evidenceQuote} ${d.reason}`)
    ].join(" ");
    const checklistAudit = auditGeographyDiagramChecklist({
      contextText: diagramContext,
      diagramObservationText: observationCorpus
    });
    if (checklistAudit.missingElements.length > 0) {
      findings.push({
        kind: "diagram_feature_missing",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason: checklistAudit.reason,
        conflictTrigger: "judge_uncertain_or_risk",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("judge_uncertain_or_risk");
      extraReviewReasons.push(checklistAudit.reason);
    }
    return {
      findings,
      computedWordCount,
      extraReviewReasons: [...new Set(extraReviewReasons)],
      extraConflictTriggers: [...extraConflictTriggers]
    };
  }

  // 2. Per-point quote hallucination + physical geography causal chain check
  for (const decision of input.pointDecisions) {
    const point = pointMap.get(decision.pointId);
    if (!point) continue;

    if (
      (decision.status === "satisfied" || decision.awardedScore > 0)
      && decision.evidenceQuote.trim().length >= 6
      && transcription.length >= 6
    ) {
      const grounding = computeNgramContainment(decision.evidenceQuote, transcription, 3);
      if (grounding < 0.3) {
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "keypoint_hallucination",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "review_required",
          reason: `地理采分点「${point.title}」的 evidenceQuote 未在卷面转录中有效锚定（重合度 ${(grounding * 100).toFixed(0)}%）。`,
          conflictTrigger: trigger,
          requiresHumanReview: true
        });
        extraReviewReasons.push(`地理采分点「${point.title}」引文与卷面不符，需人工复核。`);
      }
    }

    if (
      (decision.status === "satisfied" || decision.awardedScore > 0)
      && point.score >= 2
      && isPhysicalCauseContext(`${input.subquestion.title} ${point.title} ${point.description}`)
    ) {
      const evidenceText = decision.evidenceQuote.trim() || transcription;
      const causal = auditGeographyCausalChain(evidenceText);
      if (!causal.isCompleteChain) {
        findings.push({
          kind: "causal_chain_gap",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "warning",
          reason: `自然地理成因点「${point.title}」${causal.reason}`
        });
      }
    }
  }

  // 3. Human geography regional map feature anchoring & environmental contradiction audit
  if (transcription.length > 0 && questionText.trim().length > 0) {
    const regionalAudit = auditGeographyRegionalAnchoring({
      questionText: `${input.subquestion.title} ${questionText}`,
      studentTranscription: transcription
    });
    if (regionalAudit.environmentalContradictions.length > 0) {
      const cap = Math.floor(input.subquestion.maxScore * 0.5);
      const trigger = asConflictTrigger("keypoint_hallucination_audit");
      extraConflictTriggers.add(trigger);
      findings.push({
        kind: "causal_chain_gap",
        subquestionId: input.subquestion.id,
        severity: "cap_score",
        reason: regionalAudit.reason,
        conflictTrigger: trigger,
        requiresHumanReview: true,
        capMaxScore: cap
      });
      extraReviewReasons.push(regionalAudit.reason);
    } else if (regionalAudit.usesGenericTemplateOnly) {
      findings.push({
        kind: "causal_chain_gap",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason: regionalAudit.reason,
        requiresHumanReview: true
      });
      extraReviewReasons.push(regionalAudit.reason);
    }
  }

  return {
    findings,
    computedWordCount,
    extraReviewReasons: [...new Set(extraReviewReasons)],
    extraConflictTriggers: [...extraConflictTriggers]
  };
}

export const geographyVerifierPlugin: SubjectVerifierPlugin = {
  subject: "geography",
  displayName: "地理学科 Pika 确定性校验与审计插件",
  verifyAtomicAnswer: verifyGeographyAtomicAnswer,
  auditSubjectiveResponse: auditGeographySubjectiveResponse
};

export default geographyVerifierPlugin;
