// 풀이 귀속과 인정 판정 (docs/spec/rules.md "날짜 판정")
// solved.ac v4 활동 피드의 풀이 시각(occurredAt)으로 스터디 날짜를 정한다.
// 기획서의 A안(잔디)·B안(확인 구간 추정)을 대체한다 (운영진 결정 2026-12-03).

import { studyDayOf, type Day, type Instant } from './time.js';

export function attributeDay(occurredAt: Instant): Day {
  return studyDayOf(occurredAt);
}

export interface TierObservation {
  at: Instant;
  tier: number;
}

/**
 * 풀이 시점의 티어 (8장 1번: 풀이 시점 티어, v1 방식).
 * t보다 엄격히 이전에 관측된 마지막 티어를 쓴다. 그 풀이 때문에 오른 티어는
 * 같은 시각이나 그 뒤에 기록되므로 그 풀이에는 적용되지 않는다.
 * 이전 관측이 없으면 가장 이른 관측을 쓰고, 관측이 아예 없으면 null.
 */
export function tierAt(observations: readonly TierObservation[], t: Instant): number | null {
  let best: TierObservation | undefined;
  let earliest: TierObservation | undefined;
  for (const o of observations) {
    if (!earliest || o.at < earliest.at) earliest = o;
    if (o.at < t && (!best || o.at >= best.at)) best = o;
  }
  return (best ?? earliest)?.tier ?? null;
}

/** 표시용: t 시점까지(포함) 관측된 마지막 티어 */
export function latestTierUntil(observations: readonly TierObservation[], t: Instant): number | null {
  let best: TierObservation | undefined;
  for (const o of observations) {
    if (o.at <= t && (!best || o.at >= best.at)) best = o;
  }
  return best?.tier ?? tierAt(observations, t);
}

export interface JudgeId {
  ojId: string;
  problemId: string;
}

/** 인정 대상 저지(기본: 백준)의 문제인지 */
export function isCountedProblem(judgeIds: readonly JudgeId[], countedJudges: readonly string[]): boolean {
  if (countedJudges.length === 0) return true;
  return judgeIds.some((j) => countedJudges.includes(j.ojId));
}

/** 저지 문제 번호 문자열("1000", "B1000", "B0001")에서 숫자만 */
export function judgeNumber(judgeIds: readonly JudgeId[], ojId: string): number | null {
  const j = judgeIds.find((x) => x.ojId === ojId);
  if (!j) return null;
  const digits = j.problemId.replace(/^\D+/, '');
  if (!/^\d+$/.test(digits)) return null;
  return Number(digits);
}

export interface SolveForJudging {
  level: number;
  tier: number | null;
  counted: boolean;
  revoked: boolean;
}

/** 풀이가 그날 기준을 충족하는지. minLevelForTier는 완화까지 반영한 그날의 최소 난이도 함수 */
export function solveQualifies(
  s: SolveForJudging,
  minLevelForTier: (tier: number | null) => number,
): boolean {
  return s.counted && !s.revoked && s.level > 0 && s.level >= minLevelForTier(s.tier);
}

export function countSolves(
  solves: readonly SolveForJudging[],
  minLevelForTier: (tier: number | null) => number,
): { qualified: number; total: number } {
  let qualified = 0;
  let total = 0;
  for (const s of solves) {
    if (!s.counted || s.revoked) continue;
    total++;
    if (solveQualifies(s, minLevelForTier)) qualified++;
  }
  return { qualified, total };
}
