// 벌금 계산 (기획서 3.1절)
// N = 한 주간 실패한 날 수 (벌금 없는 기간의 실패는 세지 않음)
// N = 0이면 0원, 아니면 기본액 × 2^min(최대 지수, N)

import type { Day } from './time.js';
import type { Outcome } from './rules.js';

export function fineAmount(failDays: number, baseFine: number, maxExp: number): number {
  if (failDays <= 0) return 0;
  return baseFine * 2 ** Math.min(maxExp, failDays);
}

export interface FineDay {
  day: Day;
  outcome: Outcome;
  /** 이 날짜가 속한 시즌의 벌금 없는 기간 마지막 날 (없으면 null) */
  graceEndDay: Day | null;
}

/** 벌금 대상 실패 일수: 벌금 없는 기간(마지막 날 포함)의 실패는 제외 */
export function countFineDays(days: readonly FineDay[]): number {
  return days.filter((d) => d.outcome === 'FAIL' && (d.graceEndDay === null || d.day > d.graceEndDay)).length;
}

/** 16,000원 */
export function formatWon(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const digits = String(Math.abs(Math.trunc(amount)));
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;
}
