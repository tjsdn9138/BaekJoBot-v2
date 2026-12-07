// 판정 규칙 (기획서 3.1 ~ 3.3절, docs/spec/rules.md)

export interface TierRule {
  tier: number;
  minLevel: number;
  recMin: number | null;
  recMax: number | null;
}

/**
 * 티어의 최소 난이도. 표에 없는 티어는 가장 가까운 아래 티어의 규칙을 쓰고,
 * 그것도 없으면 언레이티드 기준을 쓴다.
 */
export function minLevelFor(
  tier: number | null,
  rules: readonly TierRule[],
  unratedMinLevel: number,
): number {
  if (tier === null || tier <= 0) return unratedMinLevel;
  let best: TierRule | undefined;
  for (const r of rules) {
    if (r.tier <= tier && (!best || r.tier > best.tier)) best = r;
  }
  return best ? best.minLevel : unratedMinLevel;
}

/** 승인된 난이도 완화가 있으면 더 낮은 쪽을 쓴다 */
export function applyRelaxation(minLevel: number, relaxLevel: number | null): number {
  return relaxLevel === null ? minLevel : Math.min(minLevel, relaxLevel);
}

export type Outcome = 'PENDING' | 'SUCCESS' | 'FAIL' | 'EXEMPT' | 'HOLD';
export type FinalOutcome = 'SUCCESS' | 'FAIL' | 'EXEMPT';

/** 확정 진행 단계: 진행 중 / 보류(확정 시점에 확인 못 함) / 확정 */
export type Phase = 'open' | 'hold' | 'final';

export interface DayDecisionInput {
  duty: boolean;
  override: FinalOutcome | null;
  exempt: boolean;
  qualified: number;
  phase: Phase;
}

/**
 * 한 회원의 한 스터디 날짜 결과 (3.2절 결과 결정 순서). 의무 제외일이면 null.
 * 1 의무 제외일 → 없음, 2 관리자 보정, 3 면제, 4 기준 충족 풀이 → 성공,
 * 5 확정 전 → 진행 중, 6 보류, 7 실패
 */
export function decideOutcome(i: DayDecisionInput): Outcome | null {
  if (!i.duty) return null;
  if (i.override) return i.override;
  if (i.exempt) return 'EXEMPT';
  if (i.qualified > 0) return 'SUCCESS';
  if (i.phase === 'open') return 'PENDING';
  if (i.phase === 'hold') return 'HOLD';
  return 'FAIL';
}

export const OUTCOME_ICON: Record<Outcome, string> = {
  SUCCESS: '✅',
  FAIL: '❌',
  EXEMPT: '➖',
  HOLD: '⏳',
  PENDING: '🕓',
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  SUCCESS: '성공',
  FAIL: '실패',
  EXEMPT: '면제',
  HOLD: '보류',
  PENDING: '진행 중',
};
