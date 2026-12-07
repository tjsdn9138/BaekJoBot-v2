// 스터디 규칙 설정. 규칙이 바뀌면 이 파일을 고치고 다시 배포한다 (운영진 결정, 2026-12-03).
// 판정·벌금 규칙의 설명은 docs/spec/rules.md에 있다. 값을 바꾸면 그 문서도 함께 고친다.

import type { TierRule } from '../domain/rules.js';
import { MASTER_TIER } from '../domain/tier.js';

const B5 = 1,
  B4 = 2,
  B3 = 3,
  B2 = 4,
  B1 = 5;
const S5 = 6,
  S4 = 7,
  S3 = 8,
  S2 = 9,
  S1 = 10;
const G5 = 11,
  G4 = 12,
  G3 = 13,
  G2 = 14,
  G1 = 15;
const P5 = 16,
  P4 = 17,
  P3 = 18,
  P1 = 20;
const D5 = 21,
  D4 = 22,
  D3 = 23,
  D1 = 25;
const R5 = 26,
  R4 = 27,
  R3 = 28,
  R1 = 30;

function rule(tier: number, minLevel: number, recMin: number | null, recMax: number | null): TierRule {
  return { tier, minLevel, recMin, recMax };
}

/** 풀이 제한 표 (2026.03.26 개정). level: 브5=1 ... 루1=30 */
export const TIER_RULES: readonly TierRule[] = [
  rule(1, B5, B5, S5), // 브론즈 5
  rule(2, B4, B4, S5),
  rule(3, B3, B3, S5),
  rule(4, B2, B2, S4),
  rule(5, B2, B2, S3), // 브론즈 1
  rule(6, B2, B2, S3), // 실버 5
  rule(7, B1, B1, S3),
  rule(8, B1, B1, S1),
  rule(9, B1, B1, G5),
  rule(10, S5, S5, G5), // 실버 1
  rule(11, S4, S4, G4), // 골드 5
  rule(12, S3, S3, G3),
  rule(13, S3, S3, G1),
  rule(14, S2, S2, G1),
  rule(15, S2, S2, P5), // 골드 1
  rule(16, S1, S1, P4), // 플래티넘 5
  rule(17, S1, S1, P3),
  rule(18, G5, G5, P1),
  rule(19, G5, G5, P1),
  rule(20, G4, G4, D5), // 플래티넘 1
  rule(21, G4, G4, D4), // 다이아몬드 5
  rule(22, G3, G3, D3),
  rule(23, G3, G3, D1),
  rule(24, G2, G2, D1),
  rule(25, G2, G2, R5), // 다이아몬드 1
  rule(26, G1, G1, R4), // 루비 5
  rule(27, G1, G1, R3),
  rule(28, P5, P5, R1),
  rule(29, P5, P5, R1),
  rule(30, P4, P4, R1), // 루비 1
  rule(MASTER_TIER, P4, null, null), // 마스터
];

/** 언레이티드(티어 없음) 회원의 최소 난이도: 브론즈 5 (8장 2번) */
export const UNRATED_MIN_LEVEL = B5;

/** 벌금 = 기본액 × 2^min(최대 지수, 한 주 실패 일수). 실패가 없으면 0원 */
export const FINE = {
  baseFine: 1000,
  maxExp: 4,
} as const;

/** 주간 정산 공지 아래에 표시할 납부 계좌. 표시하지 않으려면 null */
export const PAYMENT_ACCOUNT: string | null = null;
