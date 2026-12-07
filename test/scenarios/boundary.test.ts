// 기획서 3.5절 경계 사례를 DB·작업 루프까지 묶어 확인한다.
// 1~5, 21, 22, 27, 28번(확인 구간·잔디 귀속)은 피드 시각 방식으로 바꾼 기대값이다 (docs/spec/rules.md).

import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createExemption } from '../../src/app/exemptions.js';
import { billFor, memberWeekFine } from '../../src/app/fines.js';
import { markLeft, memberByDiscordId } from '../../src/app/members.js';
import { overrideResult } from '../../src/app/overrides.js';
import { getRow, memberDayView } from '../../src/app/results.js';
import { resolveDateOption } from '../../src/bot/ui.js';
import { HOUR_MS, MINUTE_MS, type Instant } from '../../src/domain/time.js';
import { members, outbox, solves } from '../../src/infra/db/schema.js';
import { Worker } from '../../src/worker/loop.js';
import {
  ADMIN_CHANNEL,
  FakeGateway,
  FakeSolvedAc,
  kst,
  makeCtx,
  makeSeason,
  NOTICE_CHANNEL,
  outboxKeys,
  register,
} from '../helpers.js';

const S4 = 7; // 실버 4
const S3 = 8;
const B1 = 5;
const G5 = 11; // 골드 5 티어
const G4 = 12;

async function setup(start: Instant, grace: string | null = null) {
  const { ctx, clock } = makeCtx(start);
  makeSeason(ctx, '2026-03-01', '2026-06-30', grace);
  const solved = new FakeSolvedAc(clock);
  const gw = new FakeGateway();
  const worker = new Worker({ ctx, solved, gateway: gw });
  const run = async (until: Instant, step = 5 * MINUTE_MS): Promise<void> => {
    while (clock.now() < until) {
      clock.advance(Math.min(step, until - clock.now()));
      await worker.tick(1);
    }
  };
  return { ctx, clock, solved, gw, worker, run };
}

describe('등록 (15~17번)', () => {
  it('15. 4/16 05:30 등록(4/15 스터디 날짜 중) → 의무 시작일 4/16', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 16, 5, 30));
    const m = await register(ctx, solved, '1', 'early', G5);
    expect(memberDayView(ctx, m, '2026-04-15')).toBeNull();
    expect(memberDayView(ctx, m, '2026-04-16')?.outcome).toBe('PENDING');
  });

  it('16. 4/16 10:00 등록 → 의무 시작일 4/17', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 16, 10));
    const m = await register(ctx, solved, '1', 'late', G5);
    expect(memberDayView(ctx, m, '2026-04-16')).toBeNull();
    expect(memberDayView(ctx, m, '2026-04-17')).not.toBeNull();
  });

  it('17. 등록 전 과거 풀이 450개는 기준선 — 어떤 날짜에도 영향 없음', async () => {
    const { ctx, clock, solved, run } = await setup(kst(2026, 4, 16, 10));
    solved.addUser('veteran', G5);
    for (let k = 0; k < 450; k++)
      solved.solve('veteran', kst(2026, 4, 14, 10) + k * 1000, { id: 10000 + k, level: 15 });
    const m = await register(ctx, solved, '1', 'veteran', G5);
    await run(clock.now() + HOUR_MS);
    expect(ctx.db.select().from(solves).where(eq(solves.memberId, m.id)).all()).toHaveLength(0);
    expect(memberDayView(ctx, m, '2026-04-17')?.total).toBe(0);
  });

  it('같은 핸들·디스코드 계정 중복 등록 차단', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 16, 10));
    await register(ctx, solved, '1', 'dup', G5);
    await expect(register(ctx, solved, '2', 'DUP', G5)).rejects.toThrow('이미 다른 회원이 등록한 핸들');
    await expect(register(ctx, solved, '1', 'other', G5)).rejects.toThrow('이미 dup 핸들로 등록');
  });
});

describe('날짜 귀속 (피드 시각, 1~5·21·22·27·28번 대체)', () => {
  it('05:59:59는 전날, 06:00:00은 그날로 귀속하고 모호 표시가 없다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'edge', G5);
    solved.solve('edge', kst(2026, 4, 16, 5, 59, 59), { id: 1001, level: S4 });
    solved.solve('edge', kst(2026, 4, 16, 6, 0, 0), { id: 1002, level: S4 });
    await run(kst(2026, 4, 16, 9));
    expect(memberDayView(ctx, m, '2026-04-15')?.outcome).toBe('SUCCESS');
    expect(memberDayView(ctx, m, '2026-04-16')?.outcome).toBe('SUCCESS');
  });

  it('봇이 01:00~09:00 멈췄어도 재시작 후 풀이 시각대로 귀속 (장애 구간 없음)', async () => {
    const { ctx, clock, solved, worker, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'outage', G5);
    await run(kst(2026, 4, 16, 1));
    solved.solve('outage', kst(2026, 4, 16, 3), { id: 2001, level: S4 }); // 4/15
    solved.solve('outage', kst(2026, 4, 16, 7), { id: 2002, level: S4 }); // 4/16
    clock.set(kst(2026, 4, 16, 9)); // 정지 후 재시작
    await worker.tick(1);
    await run(kst(2026, 4, 16, 10));
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('SUCCESS');
    expect(memberDayView(ctx, m, '2026-04-16')?.outcome).toBe('SUCCESS');
  });

  it('35시간 확인 공백에도 각 풀이가 제 날짜로 귀속', async () => {
    const { ctx, clock, solved, worker } = await setup(kst(2026, 4, 13, 10));
    const m = await register(ctx, solved, '1', 'gap', G5);
    await worker.tick(1);
    solved.solve('gap', kst(2026, 4, 14, 23), { id: 3001, level: S4 });
    solved.solve('gap', kst(2026, 4, 15, 12), { id: 3002, level: S4 });
    clock.set(kst(2026, 4, 16, 9));
    await worker.tick(1);
    expect(getRow(ctx.db, m.id, '2026-04-14')?.outcome).toBe('SUCCESS');
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('SUCCESS');
  });

  it('피드 반영이 06:00 뒤로 늦어도 유예 시간(06:10) 안이면 전날로 인정', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'slow', G5);
    solved.solve('slow', kst(2026, 4, 16, 5, 59), { id: 4001, level: S4 }, kst(2026, 4, 16, 6, 4));
    await run(kst(2026, 4, 16, 5), 30 * MINUTE_MS);
    await run(kst(2026, 4, 16, 8), MINUTE_MS);
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('SUCCESS');
  });

  it('확정 후에 늦게 발견된 풀이는 결과를 바꾸지 않고 관리자에게 알린다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'verylate', G5);
    solved.solve('verylate', kst(2026, 4, 16, 5, 59), { id: 4101, level: S4 }, kst(2026, 4, 16, 8));
    await run(kst(2026, 4, 16, 9));
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('FAIL');
    expect(outboxKeys(ctx).some((k) => k.startsWith(`alert:late:${m.id}:2026-04-15`))).toBe(true);
  });

  it('백준 문제가 아니면 인정하지 않는다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'doj', G5);
    solved.solve('doj', kst(2026, 4, 15, 12), { id: 5001, level: 20, oj: 'doj' });
    await run(kst(2026, 4, 15, 13));
    const v = memberDayView(ctx, m, '2026-04-15');
    expect(v?.outcome).toBe('PENDING');
    expect(v?.total).toBe(0);
    expect(v?.solves[0]?.counted).toBe(false);
  });

  it('해결 취소(재채점)되면 확정 전에는 인정이 사라진다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'rejudge', G5);
    solved.solve('rejudge', kst(2026, 4, 15, 12), { id: 6001, level: S4 });
    await run(kst(2026, 4, 15, 13));
    expect(memberDayView(ctx, m, '2026-04-15')?.outcome).toBe('SUCCESS');
    solved.unsolve('rejudge', kst(2026, 4, 15, 14), { id: 6001, level: S4 });
    await run(kst(2026, 4, 15, 15));
    expect(memberDayView(ctx, m, '2026-04-15')?.outcome).toBe('PENDING');
  });
});

describe('일일 공지의 [인정 문제 수/푼 문제 수]', () => {
  it('4문제를 풀고 그중 3개가 티어 제한 이상이면 [3문제/4문제], 백준 외 문제는 세지 않음', async () => {
    const { ctx, solved, gw, run } = await setup(kst(2026, 4, 14, 10));
    await register(ctx, solved, '1', 'counter', G5); // 골드 5 → 최소 실버 4
    await register(ctx, solved, '2', 'low', G5);
    solved.solve('counter', kst(2026, 4, 15, 10), { id: 9101, level: S4 }); // 인정
    solved.solve('counter', kst(2026, 4, 15, 11), { id: 9102, level: 9 }); // 실버 2, 인정
    solved.solve('counter', kst(2026, 4, 15, 12), { id: 9103, level: 12 }); // 골드 4, 인정
    solved.solve('counter', kst(2026, 4, 15, 13), { id: 9104, level: 3 }); // 브론즈 3, 미달
    solved.solve('counter', kst(2026, 4, 15, 14), { id: 9105, level: 20, oj: 'doj' }); // 백준 외
    solved.solve('low', kst(2026, 4, 15, 15), { id: 9106, level: 3 });
    solved.solve('low', kst(2026, 4, 15, 16), { id: 9107, level: 6 }); // 실버 5, 미달
    await run(kst(2026, 4, 16, 5), 30 * MINUTE_MS);
    await run(kst(2026, 4, 16, 7), 5 * MINUTE_MS);
    const daily = gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === '2026. 4. 15. 스트릭 목록');
    expect(daily?.embeds?.[0]?.description).toBe(
      ['**성공: 1명, 실패: 1명**', '✅ counter [3문제/4문제]', '❌ low [0문제/2문제]'].join('\n'),
    );
  });
});

describe('적용 티어 (23번 → 8장 1번 결정: 풀이 시점 티어)', () => {
  it('골드 5 → 08:00 골드 4 승급: 07:00 풀이는 골드 5 기준, 09:00 풀이는 골드 4 기준', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const a = await register(ctx, solved, '1', 'before', G5);
    const b = await register(ctx, solved, '2', 'after', G5);
    await run(kst(2026, 4, 16, 6, 30));
    solved.setTier('before', kst(2026, 4, 16, 8), G4);
    solved.setTier('after', kst(2026, 4, 16, 8), G4);
    solved.solve('before', kst(2026, 4, 16, 7), { id: 7001, level: S4 }); // 골드5 최소 실버4 → 인정
    solved.solve('after', kst(2026, 4, 16, 9), { id: 7002, level: S4 }); // 골드4 최소 실버3 → 미달
    await run(kst(2026, 4, 16, 10));
    expect(memberDayView(ctx, a, '2026-04-16')?.outcome).toBe('SUCCESS');
    const vb = memberDayView(ctx, b, '2026-04-16');
    expect(vb?.outcome).toBe('PENDING');
    expect(vb?.minLevel).toBe(S3);
  });
});

describe('보정·면제 (9, 10, 18, 20, 29~31번)', () => {
  it('9. 4/16 03:00에 날짜 없이 결과 보정 → 4/15 보정', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 16, 3));
    const m = await register(ctx, solved, '1', 'ovr', G5);
    ctx.db
      .update(members)
      .set({ joinedAt: kst(2026, 4, 1) })
      .run();
    const d = resolveDateOption(null, ctx.clock.now());
    expect(d).toEqual({ ok: true, day: '2026-04-15' });
    // 의무 시작이 4/16이라 4/15는 의무일이 아님 → 거부
    const r = overrideResult(ctx, 'admin', m, '2026-04-15', 'SUCCESS', '테스트');
    expect(r.ok).toBe(false);
  });

  it('10. 4/16 14:30:12.537에 /오늘 — 4/16이 보정으로 성공이면 성공으로 표시', async () => {
    const { ctx, clock, solved } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'ten', G5);
    clock.set(kst(2026, 4, 16, 14, 30, 12, 537));
    const r = overrideResult(ctx, 'admin', m, '2026-04-16', 'SUCCESS', '서버 장애');
    expect(r.ok).toBe(true);
    expect(memberDayView(ctx, m, '2026-04-16')?.outcome).toBe('SUCCESS');
  });

  it('18. 4/15 보정 기록이 있는 회원이 4/16에 1문제 → 4/16 정상 인정 (v1 D1 재발 방지)', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'repaired', G5);
    await run(kst(2026, 4, 16, 7));
    overrideResult(ctx, 'admin', m, '2026-04-15', 'SUCCESS', '리페어');
    solved.solve('repaired', kst(2026, 4, 16, 20), { id: 8001, level: S4 });
    await run(kst(2026, 4, 16, 21));
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('SUCCESS');
    expect(memberDayView(ctx, m, '2026-04-16')?.outcome).toBe('SUCCESS');
  });

  it('20. 시험기간 4/16~4/22 전체 면제 → 해당 날짜 면제, 두 주의 실패 일수에서 제외', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 12, 10));
    const m = await register(ctx, solved, '1', 'exam', G5);
    const r = createExemption(ctx, 'admin', {
      memberId: null,
      startDay: '2026-04-16',
      endDay: '2026-04-22',
      kind: 'EXEMPT',
      reason: '시험기간',
      level: null,
    });
    expect(r.ok).toBe(true);
    await run(kst(2026, 4, 27, 8), 30 * MINUTE_MS);
    expect(getRow(ctx.db, m.id, '2026-04-16')?.outcome).toBe('EXEMPT');
    expect(getRow(ctx.db, m.id, '2026-04-16')?.exemptReason).toBe('시험기간');
    // 4/13 주: 4/13~4/15 실패 3일 → 8,000원 / 4/20 주: 4/23~4/26 실패 4일 → 16,000원
    expect(billFor(ctx.db, m.id, '2026-04-13')?.failDays).toBe(3);
    expect(billFor(ctx.db, m.id, '2026-04-20')?.failDays).toBe(4);
    expect(billFor(ctx.db, m.id, '2026-04-20')?.amount).toBe(16000);
  });

  it('29~31. 보정 우선 / 면제일 풀이는 면제 / 관리자가 등록한 난이도 완화', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'combo', G5);
    // 개인 면제 4/16~4/17, 완화 4/18 (브론즈 1) — 관리자가 직접 등록
    const ex = createExemption(ctx, 'admin', {
      memberId: m.id,
      startDay: '2026-04-16',
      endDay: '2026-04-17',
      kind: 'EXEMPT',
      reason: '병원',
      level: null,
    });
    expect(ex.ok).toBe(true);
    const relax = createExemption(ctx, 'admin', {
      memberId: m.id,
      startDay: '2026-04-18',
      endDay: '2026-04-18',
      kind: 'LOWER_LEVEL',
      reason: '컨디션',
      level: B1,
    });
    expect(relax.ok).toBe(true);
    overrideResult(ctx, 'admin', m, '2026-04-16', 'SUCCESS', '보정 우선 확인');
    solved.solve('combo', kst(2026, 4, 17, 12), { id: 9001, level: S4 });
    solved.solve('combo', kst(2026, 4, 18, 12), { id: 9002, level: B1 });
    await run(kst(2026, 4, 19, 8), 15 * MINUTE_MS);
    expect(getRow(ctx.db, m.id, '2026-04-16')?.outcome).toBe('SUCCESS'); // 29
    expect(getRow(ctx.db, m.id, '2026-04-17')?.outcome).toBe('EXEMPT'); // 30
    expect(getRow(ctx.db, m.id, '2026-04-18')?.outcome).toBe('SUCCESS'); // 31
  });

  it('확정된 날짜에는 면제를 등록할 수 없다 (관리자 보정 안내)', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'tooLate', G5);
    await run(kst(2026, 4, 16, 8), 15 * MINUTE_MS);
    const r = createExemption(ctx, 'admin', {
      memberId: m.id,
      startDay: '2026-04-15',
      endDay: '2026-04-16',
      kind: 'EXEMPT',
      reason: '늦은 등록',
      level: null,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('/관리 보정');
  });
});

describe('확정·정산 (19, 24, 26, 32번)', () => {
  it('19. 4/19(일)의 유일한 풀이가 4/20 06:04에 발견 → 4/19 성공, 정산은 그 뒤', async () => {
    const { ctx, solved, gw, run } = await setup(kst(2026, 4, 12, 10));
    const m = await register(ctx, solved, '1', 'sunday', G5);
    for (const d of [13, 14, 15, 16, 17, 18])
      solved.solve('sunday', kst(2026, 4, d, 20), { id: 100 + d, level: S4 });
    solved.solve('sunday', kst(2026, 4, 20, 5, 55), { id: 200, level: S4 }, kst(2026, 4, 20, 6, 4));
    await run(kst(2026, 4, 20, 5), 30 * MINUTE_MS);
    await run(kst(2026, 4, 20, 8), MINUTE_MS * 2);
    expect(getRow(ctx.db, m.id, '2026-04-19')?.outcome).toBe('SUCCESS');
    expect(billFor(ctx.db, m.id, '2026-04-13')).toMatchObject({ failDays: 0, amount: 0 });
    expect(gw.titles(NOTICE_CHANNEL)).toContain('2026. 4. 13. ~ 2026. 4. 19. 주간 정산');
  });

  it('24·32. 4/19 미인정 회원을 07:00까지 확인 못 하면 보류 → 24시간 경과 시 관리자 결정 요청 → 결정 후 정산', async () => {
    const { ctx, clock, solved, gw, run } = await setup(kst(2026, 4, 12, 10));
    const ok = await register(ctx, solved, '1', 'okuser', G5);
    const held = await register(ctx, solved, '2', 'helduser', G5);
    for (let d = 13; d <= 19; d++) solved.solve('okuser', kst(2026, 4, d, 20), { id: 300 + d, level: S4 });
    await run(kst(2026, 4, 20, 5), 30 * MINUTE_MS);
    // helduser만 solved.ac 확인이 계속 실패
    const origGetUser = solved.getUser.bind(solved);
    solved.getUser = async (h: string) => {
      if (h === 'helduser') throw new Error('timeout');
      return origGetUser(h);
    };
    await run(kst(2026, 4, 20, 7, 30), 5 * MINUTE_MS);
    expect(getRow(ctx.db, ok.id, '2026-04-19')?.outcome).toBe('SUCCESS');
    expect(getRow(ctx.db, held.id, '2026-04-19')?.outcome).toBe('HOLD');
    // 보류 상태로 일일 공지가 나간다
    const daily = gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === '2026. 4. 19. 스트릭 목록');
    expect(daily?.embeds?.[0]?.description).toContain('**성공: 1명, 실패: 0명, 보류: 1명**');
    expect(daily?.embeds?.[0]?.description).toContain('⏳ helduser [확인 중]');
    // 정산은 아직
    expect(billFor(ctx.db, ok.id, '2026-04-13')).toBeNull();
    // 24시간 경과 → 관리자 결정 요청
    await run(kst(2026, 4, 21, 7, 30), 60 * MINUTE_MS);
    expect(outboxKeys(ctx)).toContain(`alert:hold-escalate:${held.id}:2026-04-19`);
    expect(gw.to(ADMIN_CHANNEL).some((p) => p.content?.includes('보류 24시간 초과: helduser'))).toBe(true);
    expect(billFor(ctx.db, ok.id, '2026-04-13')).toBeNull();
    // 관리자가 보정으로 결정 → 정산 실행
    solved.getUser = origGetUser;
    overrideResult(ctx, 'admin', held, '2026-04-19', 'FAIL', '확인 불가');
    clock.advance(MINUTE_MS);
    await run(clock.now() + 5 * MINUTE_MS);
    expect(getRow(ctx.db, held.id, '2026-04-19')?.finalized).toBe(true);
    expect(billFor(ctx.db, held.id, '2026-04-13')?.failDays).toBe(7);
    expect(billFor(ctx.db, held.id, '2026-04-13')?.amount).toBe(16000);
    // 따로 공지하지 않고 원래 일일 공지 메시지를 고친다
    expect(gw.titles(NOTICE_CHANNEL).filter((t) => t.startsWith('2026. 4. 19.'))).toEqual([
      '2026. 4. 19. 스트릭 목록',
    ]);
    const edited = gw.edits.find((e) => e.payload.embeds?.[0]?.title === '2026. 4. 19. 스트릭 목록');
    expect(edited?.payload.embeds?.[0]?.description).toBe(
      ['**성공: 1명, 실패: 1명**', '✅ okuser [1문제/1문제]', '❌ helduser [0문제/0문제]'].join('\n'),
    );
    // 꼬리말 시각은 처음 공지한 시각 그대로
    const original = gw.sent.find((m) => m.payload.embeds?.[0]?.title === '2026. 4. 19. 스트릭 목록');
    expect(original?.id).toBe(edited?.id);
  });

  it('봇이 밤새 꺼졌다가 08:00에 켜져도 밀린 확인을 끝낸 뒤 공지한다 (보류가 쏟아지지 않음)', async () => {
    const { ctx, clock, solved, gw, run } = await setup(kst(2026, 4, 14, 10));
    for (let k = 0; k < 40; k++) await register(ctx, solved, String(100 + k), `night${k}`, G5);
    await run(kst(2026, 4, 15, 23), 60 * MINUTE_MS);
    // 23:00 ~ 08:00 정지. 호출 한 번에 1초가 걸리는 상황(초당 1회 한도)
    clock.set(kst(2026, 4, 16, 8));
    solved.latencyMs = 1000;
    const restarted = new Worker({ ctx, solved, gateway: gw });
    for (let k = 0; k < 10; k++) {
      await restarted.tick();
      clock.advance(MINUTE_MS);
    }
    const daily = gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === '2026. 4. 15. 스트릭 목록');
    expect(daily?.embeds?.[0]?.description?.split('\n')[0]).toBe('**성공: 0명, 실패: 40명**');
  });

  it('보류는 확인되는 대로 확정한다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'flaky', G5);
    await run(kst(2026, 4, 16, 5), 30 * MINUTE_MS);
    solved.down = true;
    await run(kst(2026, 4, 16, 7, 30), 5 * MINUTE_MS);
    expect(getRow(ctx.db, m.id, '2026-04-15')?.outcome).toBe('HOLD');
    solved.down = false;
    await run(kst(2026, 4, 16, 9), 5 * MINUTE_MS);
    expect(getRow(ctx.db, m.id, '2026-04-15')).toMatchObject({ outcome: 'FAIL', finalized: true });
  });

  it('26. 벌금 없는 기간 3/31까지, 3/30(월) 주에 3/30·4/1·4/2 실패 → N=2, 4,000원', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 3, 28, 10), '2026-03-31');
    const m = await register(ctx, solved, '1', 'grace', G5);
    for (const [mo, d] of [
      [3, 31],
      [4, 3],
      [4, 4],
      [4, 5],
    ] as const)
      solved.solve('grace', kst(2026, mo, d, 20), { id: 400 + d, level: S4 });
    await run(kst(2026, 4, 6, 8), 30 * MINUTE_MS);
    expect(billFor(ctx.db, m.id, '2026-03-30')).toMatchObject({ failDays: 2, amount: 4000 });
  });

  it('주간 정산과 일일 공지는 다시 실행해도 한 번만 나간다', async () => {
    const { ctx, solved, gw, run, worker } = await setup(kst(2026, 4, 12, 10));
    await register(ctx, solved, '1', 'once', G5);
    await run(kst(2026, 4, 20, 8), 30 * MINUTE_MS);
    for (let k = 0; k < 3; k++) await worker.tick(1);
    const titles = gw.titles(NOTICE_CHANNEL);
    expect(titles.filter((t) => t === '2026. 4. 13. ~ 2026. 4. 19. 주간 정산')).toHaveLength(1);
    expect(titles.filter((t) => t === '2026. 4. 15. 스트릭 목록')).toHaveLength(1);
    const keys = outboxKeys(ctx);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('확정 후 보정하면 정산된 청구서를 다시 계산한다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 12, 10));
    const m = await register(ctx, solved, '1', 'recalc', G5);
    await run(kst(2026, 4, 20, 8), 30 * MINUTE_MS);
    expect(billFor(ctx.db, m.id, '2026-04-13')).toMatchObject({ failDays: 7, amount: 16000 });
    const r = overrideResult(ctx, 'admin', m, '2026-04-14', 'SUCCESS', '오류 정정');
    expect(r.ok && r.value.bill).toEqual({ before: 16000, after: 16000 });
    for (const d of ['2026-04-15', '2026-04-16', '2026-04-17'])
      overrideResult(ctx, 'admin', m, d, 'EXEMPT', '정정');
    expect(billFor(ctx.db, m.id, '2026-04-13')).toMatchObject({ failDays: 3, amount: 8000 });
    expect(memberWeekFine(ctx, m, '2026-04-13')).toMatchObject({ settled: true, amount: 8000 });
  });
});

describe('탈퇴·퇴출 (25번, A-10)', () => {
  it('25. 4/16 10:00 서버 탈퇴 → 4/16까지 의무, 4/17부터 제외', async () => {
    const { ctx, clock, solved } = await setup(kst(2026, 4, 14, 10));
    const m = await register(ctx, solved, '1', 'leaver', G5);
    clock.set(kst(2026, 4, 16, 10));
    markLeft(ctx, m, clock.now());
    const left = memberByDiscordId(ctx.db, '1');
    expect(left?.status).toBe('LEFT');
    expect(memberDayView(ctx, m, '2026-04-16')).not.toBeNull();
    expect(memberDayView(ctx, m, '2026-04-17')).toBeNull();
    expect(outboxKeys(ctx).some((k) => k.startsWith(`alert:left:${m.id}`))).toBe(true);
  });
});

describe('리마인드·전송 (U-08, A-05, A-06)', () => {
  it('설정 시각에 미인정 회원에게만 하루 1회 DM, DM 차단은 건너뛰고 기록', async () => {
    const { ctx, solved, gw, run } = await setup(kst(2026, 4, 14, 10));
    const a = await register(ctx, solved, '11', 'notyet', G5);
    const b = await register(ctx, solved, '12', 'done', G5);
    const c = await register(ctx, solved, '13', 'blocked', G5);
    for (const m of [a, b, c])
      ctx.db.update(members).set({ remindTime: '22:00' }).where(eq(members.id, m.id)).run();
    gw.blockedDm.add('13');
    solved.solve('done', kst(2026, 4, 15, 12), { id: 500, level: S4 });
    await run(kst(2026, 4, 15, 23), 5 * MINUTE_MS);
    const dms = gw.sent.filter((s) => s.target.startsWith('dm:'));
    expect(dms.map((d) => d.target)).toEqual(['dm:11']);
    expect(dms[0]?.payload.embeds?.[0]?.title).toBe('notyet님이 2026. 4. 15.의 문제를 아직 풀지 않았습니다');
    const blocked = ctx.db.select().from(outbox).where(eq(outbox.target, 'dm:13')).get();
    expect(blocked).toMatchObject({ status: 'FAILED', lastError: 'DM 차단' });
    // 관리자 알림은 없다
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:outbox-failed'))).toBe(false);
  });

  it('전송 실패는 재시도하고 같은 대상의 순서를 지킨다', async () => {
    const { ctx, solved, gw, run } = await setup(kst(2026, 4, 14, 10));
    await register(ctx, solved, '1', 'retry', G5);
    gw.failNext = 1;
    await run(kst(2026, 4, 16, 9), 5 * MINUTE_MS);
    const titles = gw.titles(NOTICE_CHANNEL);
    expect(titles.indexOf('2026. 4. 14. 스트릭 목록')).toBeLessThan(
      titles.indexOf('2026. 4. 15. 스트릭 목록'),
    );
    expect(
      ctx.db
        .select()
        .from(outbox)
        .where(and(eq(outbox.status, 'PENDING')))
        .all()
        .filter((r) => r.target === NOTICE_CHANNEL),
    ).toHaveLength(0);
  });
});
