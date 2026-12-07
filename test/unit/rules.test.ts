// 기획서 3.1~3.3절 규칙, 3.5절 26·29~31번 (순수 함수)
import { describe, expect, it } from 'vitest';
import { countSolves, isCountedProblem, judgeNumber, tierAt } from '../../src/domain/attribution.js';
import { countFineDays, fineAmount, formatWon } from '../../src/domain/fine.js';
import { TIER_RULES } from '../../src/config/study-rules.js';
import { applyRelaxation, decideOutcome, minLevelFor } from '../../src/domain/rules.js';
import { levelName, parseLevelInput, tierName, tierRoleGroup } from '../../src/domain/tier.js';

const rules = TIER_RULES;

describe('풀이 제한 표 (2026.03.26 개정)', () => {
  it.each([
    [1, 1], // 브5 → 브5
    [5, 4], // 브1 → 브2
    [6, 4], // 실5 → 브2
    [9, 5], // 실2 → 브1
    [10, 6], // 실1 → 실5
    [11, 7], // 골5 → 실4
    [15, 9], // 골1 → 실2
    [16, 10], // 플5 → 실1
    [18, 11], // 플3 → 골5
    [20, 12], // 플1 → 골4
    [25, 14], // 다1 → 골2
    [28, 16], // 루3 → 플5
    [30, 17], // 루1 → 플4
    [31, 17], // 마스터 → 플4
  ])('티어 %i의 최소 난이도는 %i', (tier, min) => {
    expect(minLevelFor(tier, rules, 1)).toBe(min);
  });
  it('언레이티드는 브론즈 5 (8장 2번)', () => {
    expect(minLevelFor(0, rules, 1)).toBe(1);
    expect(minLevelFor(null, rules, 1)).toBe(1);
  });
  it('표에 31개 티어가 모두 있다', () => {
    expect(new Set(rules.map((r) => r.tier)).size).toBe(31);
  });
});

describe('결과 결정 순서 (3.2절)', () => {
  const base = { duty: true, override: null, exempt: false, qualified: 0, phase: 'final' as const };
  it('의무 제외일 → 결과 없음', () =>
    expect(decideOutcome({ ...base, duty: false, override: 'SUCCESS' })).toBeNull());
  it('29. 보정(성공)과 개인 면제가 함께 있으면 성공 (보정 우선)', () =>
    expect(decideOutcome({ ...base, override: 'SUCCESS', exempt: true })).toBe('SUCCESS'));
  it('30. 면제일에 기준 충족 문제를 풀어도 면제', () =>
    expect(decideOutcome({ ...base, exempt: true, qualified: 1 })).toBe('EXEMPT'));
  it('기준 충족 → 성공', () => expect(decideOutcome({ ...base, qualified: 1 })).toBe('SUCCESS'));
  it('확정 전 → 진행 중, 보류 → 보류, 그 외 → 실패', () => {
    expect(decideOutcome({ ...base, phase: 'open' })).toBe('PENDING');
    expect(decideOutcome({ ...base, phase: 'hold' })).toBe('HOLD');
    expect(decideOutcome(base)).toBe('FAIL');
  });
});

describe('난이도 완화 (31번)', () => {
  it('최소 실버 4 회원이 브론즈 1 완화 기간에 브론즈 1 문제 → 성공', () => {
    const min = (t: number | null): number => applyRelaxation(minLevelFor(t, rules, 1), 5);
    expect(min(11)).toBe(5);
    expect(countSolves([{ level: 5, tier: 11, counted: true, revoked: false }], min)).toEqual({
      qualified: 1,
      total: 1,
    });
  });
  it('완화 난이도가 원래보다 높으면 원래 기준을 쓴다', () => expect(applyRelaxation(5, 9)).toBe(5));
});

describe('벌금 (3.1절)', () => {
  it.each([
    [0, 0],
    [1, 2000],
    [2, 4000],
    [3, 8000],
    [4, 16000],
    [7, 16000],
  ])('실패 %i일 → %i원', (n, won) => expect(fineAmount(n, 1000, 4)).toBe(won));
  it('26. 벌금 없는 기간이 3/31까지, 3/30·4/1·4/2 실패 → N=2, 4,000원', () => {
    const g = '2026-03-31';
    const n = countFineDays([
      { day: '2026-03-30', outcome: 'FAIL', graceEndDay: g },
      { day: '2026-03-31', outcome: 'SUCCESS', graceEndDay: g },
      { day: '2026-04-01', outcome: 'FAIL', graceEndDay: g },
      { day: '2026-04-02', outcome: 'FAIL', graceEndDay: g },
      { day: '2026-04-03', outcome: 'EXEMPT', graceEndDay: g },
    ]);
    expect(n).toBe(2);
    expect(fineAmount(n, 1000, 4)).toBe(4000);
  });
  it('금액 표기', () => {
    expect(formatWon(16000)).toBe('16,000원');
    expect(formatWon(1234567)).toBe('1,234,567원');
    expect(formatWon(0)).toBe('0원');
  });
});

describe('풀이 시점 티어 (8장 1번: v1 방식)', () => {
  const obs = [
    { at: 100, tier: 11 },
    { at: 500, tier: 12 },
  ];
  it('승급 이전 풀이는 이전 티어, 이후 풀이는 새 티어', () => {
    expect(tierAt(obs, 300)).toBe(11);
    expect(tierAt(obs, 600)).toBe(12);
  });
  it('승급과 같은 시각의 풀이(그 풀이로 승급)는 이전 티어', () => expect(tierAt(obs, 500)).toBe(11));
  it('관측 이전이면 가장 이른 관측', () => expect(tierAt(obs, 50)).toBe(11));
});

describe('인정 저지 (백준 문제만)', () => {
  it('백준 번호가 있으면 인정', () => {
    expect(isCountedProblem([{ ojId: 'boj', problemId: '1000' }], ['boj'])).toBe(true);
    expect(isCountedProblem([{ ojId: 'doj', problemId: 'D0001' }], ['boj'])).toBe(false);
    expect(isCountedProblem([{ ojId: 'doj', problemId: '1' }], [])).toBe(true);
  });
  it('저지 번호 해석', () => {
    expect(judgeNumber([{ ojId: 'boj', problemId: 'B1000' }], 'boj')).toBe(1000);
    expect(judgeNumber([{ ojId: 'boj', problemId: '1000' }], 'boj')).toBe(1000);
    expect(judgeNumber([{ ojId: 'doj', problemId: '1' }], 'boj')).toBeNull();
  });
});

describe('티어·난이도 표기와 입력', () => {
  it('이름', () => {
    expect(levelName(7)).toBe('실버 4');
    expect(tierName(31)).toBe('마스터');
    expect(tierName(0)).toBe('언레이티드');
  });
  it.each([
    ['실버 4', 7],
    ['실4', 7],
    ['s4', 7],
    ['브론즈1', 5],
    ['골드 5', 11],
    ['플래 3', 18],
    ['d1', 25],
    ['루비 1', 30],
    ['12', 12],
  ])('%s → %i', (s, n) => expect(parseLevelInput(s)).toBe(n));
  it('잘못된 입력', () => {
    expect(parseLevelInput('실6')).toBeNull();
    expect(parseLevelInput('31')).toBeNull();
    expect(parseLevelInput('아무거나')).toBeNull();
  });
  it('역할 그룹', () => {
    expect(tierRoleGroup(0)).toBeNull();
    expect(tierRoleGroup(1)).toBe(0);
    expect(tierRoleGroup(11)).toBe(2);
    expect(tierRoleGroup(31)).toBe(6);
  });
});
