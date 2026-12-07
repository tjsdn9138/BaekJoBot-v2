// 날짜·시간 처리의 유일한 위치 (기획서 3.4절).
// - 시각(Instant)은 UTC epoch 밀리초로 다룬다.
// - 스터디 날짜(Day)는 'YYYY-MM-DD' 문자열이다. 한국 시간 06:00 ~ 다음 날 05:59:59.999를 시작일 이름으로 부른다.
// - 한국은 서머타임이 없으므로 고정 오프셋으로 계산한다. 서버 시간대(TZ)와 무관하게 결과가 같다.
//   스터디 날짜 = (UTC 시각 + 3시간)의 UTC 날짜 (06:00 KST = 전날 21:00 UTC)

export type Day = string;
export type Instant = number;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

const KST_OFFSET_MS = 9 * HOUR_MS;
const STUDY_SHIFT_MS = 3 * HOUR_MS;
const STUDY_DAY_START_MINUTES = 6 * 60;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_KO = ['월', '화', '수', '목', '금', '토', '일'] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function utcDateOf(t: Instant): Day {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function parseDayParts(day: Day): { y: number; m: number; d: number } {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`잘못된 날짜 형식: ${day}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function utcMidnight(day: Day): Instant {
  const { y, m, d } = parseDayParts(day);
  return Date.UTC(y, m - 1, d);
}

/** 실제로 존재하는 'YYYY-MM-DD' 날짜인지 */
export function isValidDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  return utcDateOf(utcMidnight(s)) === s;
}

/** 시각이 속한 스터디 날짜 */
export function studyDayOf(t: Instant): Day {
  return utcDateOf(t + STUDY_SHIFT_MS);
}

/** 스터디 날짜의 시작 시각 (그날 06:00 KST) */
export function dayStart(day: Day): Instant {
  return utcMidnight(day) - STUDY_SHIFT_MS;
}

/** 스터디 날짜의 끝 시각 (다음 날 06:00 KST, 이 시각은 포함하지 않음) */
export function dayEnd(day: Day): Instant {
  return dayStart(addDays(day, 1));
}

export function addDays(day: Day, n: number): Day {
  return utcDateOf(utcMidnight(day) + n * DAY_MS);
}

/** a - b (일) */
export function diffDays(a: Day, b: Day): number {
  return Math.round((utcMidnight(a) - utcMidnight(b)) / DAY_MS);
}

/** 월요일 0 ~ 일요일 6 */
export function weekdayIndex(day: Day): number {
  const w = new Date(utcMidnight(day)).getUTCDay();
  return (w + 6) % 7;
}

/** 스터디 주의 시작(월요일) 날짜 */
export function weekStartOf(day: Day): Day {
  return addDays(day, -weekdayIndex(day));
}

export function weekDays(weekStart: Day): Day[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/** start ~ end (포함) 날짜 목록 */
export function daysBetween(start: Day, end: Day): Day[] {
  const n = diffDays(end, start);
  if (n < 0) return [];
  return Array.from({ length: n + 1 }, (_, i) => addDays(start, i));
}

// ---------------------------------------------------------------------------
// 한국 시간 표기 (부록 B.1)

interface KstFields {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  weekday: number; // 월 0 ~ 일 6
}

function kstFields(t: Instant): KstFields {
  const d = new Date(t + KST_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    mo: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    weekday: (d.getUTCDay() + 6) % 7,
  };
}

/** 4/19(일) */
export function formatDay(day: Day): string {
  const { m, d } = parseDayParts(day);
  return `${m}/${d}(${WEEKDAY_KO[weekdayIndex(day)]})`;
}

/** 2026. 3. 24. (v1 백조봇 공지 표기) */
export function formatDayDots(day: Day): string {
  const { y, m, d } = parseDayParts(day);
  return `${y}. ${m}. ${d}.`;
}

/** 4/13(월) ~ 4/19(일) */
export function formatPeriod(start: Day, end: Day): string {
  return `${formatDay(start)} ~ ${formatDay(end)}`;
}

/** 2026. 3. 11. (한국 달력 날짜, v1 /정보 등록 날짜 표기) */
export function formatKstDateDots(t: Instant): string {
  const f = kstFields(t);
  return `${f.y}. ${f.mo}. ${f.d}.`;
}

/** HH:mm (한국 시간) */
export function formatKstTime(t: Instant): string {
  const f = kstFields(t);
  return `${pad2(f.h)}:${pad2(f.mi)}`;
}

/** 4/20(월) 05:59 (한국 달력 날짜 기준) */
export function formatKstDateTime(t: Instant): string {
  const f = kstFields(t);
  return `${f.mo}/${f.d}(${WEEKDAY_KO[f.weekday]}) ${pad2(f.h)}:${pad2(f.mi)}`;
}

/** YYYY-MM-DD HH:mm (한국 시간, CSV·로그용) */
export function formatKstFull(t: Instant): string {
  const f = kstFields(t);
  return `${f.y}-${pad2(f.mo)}-${pad2(f.d)} ${pad2(f.h)}:${pad2(f.mi)}`;
}

/** 한국 달력 날짜(자정 기준)의 hh:mm 시각 */
export function kstWallTime(calendarDay: Day, hh: number, mm: number): Instant {
  return utcMidnight(calendarDay) + hh * HOUR_MS + mm * MINUTE_MS - KST_OFFSET_MS;
}

/** 한국 시간 기준 하루 중 분 (0 ~ 1439) */
export function kstMinuteOfDay(t: Instant): number {
  const f = kstFields(t);
  return f.h * 60 + f.mi;
}

export function parseHHmm(input: string): { hh: number; mm: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(input.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return { hh, mm };
}

export function formatHHmm(hh: number, mm: number): string {
  return `${pad2(hh)}:${pad2(mm)}`;
}

/**
 * 스터디 날짜 안에서 'HH:mm'(한국 시간)이 가리키는 시각.
 * 06:00 이후면 시작일 달력의 그 시각, 06:00 이전이면 다음 날 달력의 그 시각이다.
 */
export function timeInStudyDay(day: Day, hhmm: string): Instant {
  const p = parseHHmm(hhmm);
  if (!p) throw new Error(`잘못된 시각 형식: ${hhmm}`);
  const calendarDay = p.hh * 60 + p.mm >= STUDY_DAY_START_MINUTES ? day : addDays(day, 1);
  return kstWallTime(calendarDay, p.hh, p.mm);
}

/**
 * ISO 8601 문자열을 시각으로 바꾼다. 시간대 표기(Z 또는 +09:00 등)가 없으면
 * 서버 시간대에 따라 해석이 달라지므로 거부한다.
 */
export function parseIsoInstant(s: string): Instant | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function toIso(t: Instant): string {
  return new Date(t).toISOString();
}

// ---------------------------------------------------------------------------
// 날짜 입력 해석 (3.4절 "날짜 입력")
// 허용: YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD, MM-DD, M/D, 오늘, 어제
// 연도를 생략하면 오늘(스터디 날짜) 이전 가장 가까운 날짜 (8장 15번)

export type DateInputResult = { ok: true; day: Day } | { ok: false };

function makeDay(y: number, m: number, d: number): Day | null {
  const day = `${y}-${pad2(m)}-${pad2(d)}`;
  return isValidDay(day) ? day : null;
}

export function parseDateInput(input: string, now: Instant): DateInputResult {
  const s = input.trim();
  const today = studyDayOf(now);
  if (s === '오늘') return { ok: true, day: today };
  if (s === '어제') return { ok: true, day: addDays(today, -1) };

  const full = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(s);
  if (full) {
    const day = makeDay(Number(full[1]), Number(full[3]), Number(full[4]));
    return day ? { ok: true, day } : { ok: false };
  }

  const short = /^(\d{1,2})([-/])(\d{1,2})$/.exec(s);
  if (short) {
    const m = Number(short[1]);
    const d = Number(short[3]);
    const thisYear = parseDayParts(today).y;
    // 2/29처럼 해마다 존재 여부가 다른 날짜를 위해 몇 해 전까지 찾는다
    for (let y = thisYear; y >= thisYear - 8; y--) {
      const day = makeDay(y, m, d);
      if (day && day <= today) return { ok: true, day };
    }
    return { ok: false };
  }

  return { ok: false };
}

/**
 * 앞으로의 기간을 정하는 입력(면제 등록, 시즌)용 날짜 해석. 형식은 parseDateInput과 같고,
 * 연도를 생략하면 오늘(스터디 날짜) 이후 가장 가까운 날짜로 본다.
 */
export function parseFutureDateInput(input: string, now: Instant): DateInputResult {
  const s = input.trim();
  const short = /^(\d{1,2})([-/])(\d{1,2})$/.exec(s);
  if (!short) return parseDateInput(s, now);
  const today = studyDayOf(now);
  const m = Number(short[1]);
  const d = Number(short[3]);
  const thisYear = parseDayParts(today).y;
  for (let y = thisYear; y <= thisYear + 8; y++) {
    const day = makeDay(y, m, d);
    if (day && day >= today) return { ok: true, day };
  }
  return { ok: false };
}
