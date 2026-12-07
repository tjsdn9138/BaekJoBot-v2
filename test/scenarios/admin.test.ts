// 운영 안전장치: 시즌 날짜 검사, 보정 후 공지 수정, 회원 대조 보호, 장애 알림 묶기, 정산 멈춤 알림,
// 전송 기록 정리, 시즌 알림 (2026-12-07 점검 후 수정)
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { reconcileLeft, memberByDiscordId } from '../../src/app/members.js';
import { overrideAll, overrideResult } from '../../src/app/overrides.js';
import { getRow } from '../../src/app/results.js';
import { createSeason, updateSeason } from '../../src/app/seasons.js';
import { escapeMd, remindDm } from '../../src/domain/format.js';
import { MINUTE_MS, type Instant } from '../../src/domain/time.js';
import { members, outbox } from '../../src/infra/db/schema.js';
import { Worker } from '../../src/worker/loop.js';
import { runCleanup } from '../../src/worker/maintenance.js';
import { runSeasonCheck } from '../../src/worker/season-check.js';
import {
  FakeGateway,
  FakeSolvedAc,
  kst,
  makeCtx,
  makeSeason,
  NOTICE_CHANNEL,
  outboxKeys,
  register,
} from '../helpers.js';

const G5 = 11;
const S4 = 7;

async function setup(start: Instant) {
  const { ctx, clock } = makeCtx(start);
  const solved = new FakeSolvedAc(clock);
  const gw = new FakeGateway();
  const worker = new Worker({ ctx, solved, gateway: gw });
  const run = async (until: Instant, step = 30 * MINUTE_MS): Promise<void> => {
    while (clock.now() < until) {
      clock.advance(Math.min(step, until - clock.now()));
      await worker.tick(1);
    }
  };
  return { ctx, clock, solved, gw, worker, run };
}

describe('시즌 날짜 검사: 지난 날짜의 판정이 바뀌는 생성·수정은 막는다', () => {
  const input = (startDay: string, endDay: string, graceEndDay: string | null = null) => ({
    name: '시즌',
    startDay,
    endDay,
    graceEndDay,
  });

  it('지난 날짜부터 시작하는 시즌은 만들 수 없고, 오늘부터는 된다', async () => {
    const { ctx } = await setup(kst(2026, 4, 16, 10));
    const past = createSeason(ctx, 'admin', input('2026-04-14', '2026-05-31'));
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.error).toContain('2026. 4. 14.');
    expect(createSeason(ctx, 'admin', input('2026-04-16', '2026-05-31')).ok).toBe(true);
  });

  it('오늘 06:00 전(아직 어제 스터디 날짜)이면 어제 날짜는 지난 날짜가 아니다', async () => {
    const { ctx } = await setup(kst(2026, 4, 16, 3)); // 스터디 날짜 4/15
    expect(createSeason(ctx, 'admin', input('2026-04-15', '2026-05-31')).ok).toBe(true);
  });

  it('진행 중인 시즌: 시작일 변경·지난 날로 종료·지난 날의 벌금 없는 기간 변경은 막고, 앞으로의 변경은 된다', async () => {
    const { ctx, clock } = await setup(kst(2026, 4, 1, 10));
    const r = createSeason(ctx, 'admin', input('2026-04-01', '2026-05-31', '2026-04-10'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const id = r.value.id;
    clock.set(kst(2026, 4, 20, 10));
    expect(updateSeason(ctx, 'admin', id, { startDay: '2026-04-03' }).ok).toBe(false);
    expect(updateSeason(ctx, 'admin', id, { endDay: '2026-04-18' }).ok).toBe(false);
    expect(updateSeason(ctx, 'admin', id, { graceEndDay: '2026-04-12' }).ok).toBe(false);
    expect(updateSeason(ctx, 'admin', id, { graceEndDay: null }).ok).toBe(false);
    expect(updateSeason(ctx, 'admin', id, { endDay: '2026-04-19' }).ok).toBe(true); // 어제까지 → 지난 날은 그대로
    expect(updateSeason(ctx, 'admin', id, { endDay: '2026-06-30' }).ok).toBe(true);
    expect(updateSeason(ctx, 'admin', id, { name: '새 이름' }).ok).toBe(true);
  });
});

describe('관리자 보정이 이미 나간 공지에 반영된다', () => {
  it('확정된 날을 보정하면 일일 공지와 정산된 주의 주간 정산 공지를 고친다', async () => {
    const { ctx, solved, gw, run, worker } = await setup(kst(2026, 4, 12, 10));
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    const a = await register(ctx, solved, '11', 'alpha', G5);
    await register(ctx, solved, '12', 'beta', G5);
    solved.solve('beta', kst(2026, 4, 14, 12), { id: 1, level: S4 });
    await run(kst(2026, 4, 20, 8));
    const dailyTitle = '2026. 4. 14. 스트릭 목록';
    const weeklyTitle = '2026. 4. 13. ~ 2026. 4. 19. 주간 정산';
    expect(gw.titles(NOTICE_CHANNEL)).toContain(dailyTitle);
    expect(gw.titles(NOTICE_CHANNEL)).toContain(weeklyTitle);
    // alpha의 4/14 실패를 성공으로 보정 → 일일 공지 수정 (벌금은 실패 6일이라 그대로 16,000원)
    const r = overrideResult(ctx, 'admin', a, '2026-04-14', 'SUCCESS', '서버 장애');
    expect(r.ok && r.value.bill).toEqual({ before: 16000, after: 16000 });
    await worker.tick(1);
    const daily = gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === dailyTitle);
    expect(daily?.embeds?.[0]?.description).toContain('**성공: 2명, 실패: 0명**');
    // 벌금이 바뀌는 보정 → 주간 정산 공지도 수정 (실패 3일 → 8,000원)
    for (const d of ['2026-04-15', '2026-04-16', '2026-04-17'])
      overrideResult(ctx, 'admin', a, d, 'EXEMPT', '정정');
    await worker.tick(1);
    const weekly = gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === weeklyTitle);
    expect(weekly?.embeds?.[0]?.description).toContain('❌ alpha [8,000원]');
    // 새 메시지는 보내지 않았다 (모두 원래 메시지 수정)
    expect(gw.titles(NOTICE_CHANNEL).filter((t) => t === dailyTitle || t === weeklyTitle)).toHaveLength(2);
  });

  it('전체 보정은 공지를 한 번만 고친다', async () => {
    const { ctx, solved, gw, run, worker } = await setup(kst(2026, 4, 14, 10));
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    for (let k = 0; k < 5; k++) await register(ctx, solved, String(20 + k), `m${k}`, G5);
    await run(kst(2026, 4, 16, 8));
    const before = gw.edits.length;
    const r = overrideAll(ctx, 'admin', '2026-04-15', 'EXEMPT', '서버 장애');
    expect(r.ok && r.value.length).toBe(5);
    await worker.tick(1);
    expect(gw.edits.length - before).toBe(1);
  });
});

describe('봇 시작 시 회원 대조 보호', () => {
  it('활동 회원이 한꺼번에 많이 사라지면 탈퇴 처리하지 않고 알린다', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 14, 10));
    for (let k = 0; k < 10; k++) await register(ctx, solved, String(100 + k), `r${k}`, G5);
    const present = new Set(['100', '101', '102']); // 7명 사라짐
    expect(reconcileLeft(ctx, present)).toEqual({ left: 0, suspicious: true });
    expect(memberByDiscordId(ctx.db, '105')?.status).toBe('ACTIVE');
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:reconcile-guard:'))).toBe(true);
  });

  it('몇 명만 사라졌으면 탈퇴로 반영한다', async () => {
    const { ctx, solved } = await setup(kst(2026, 4, 14, 10));
    for (let k = 0; k < 10; k++) await register(ctx, solved, String(100 + k), `r${k}`, G5);
    const present = new Set(Array.from({ length: 8 }, (_, k) => String(100 + k)));
    expect(reconcileLeft(ctx, present)).toEqual({ left: 2, suspicious: false });
    expect(memberByDiscordId(ctx.db, '109')?.status).toBe('LEFT');
  });
});

describe('solved.ac 장애 알림', () => {
  it('모든 회원이 실패해도 관리자 알림은 하루 한 번만', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 14, 10));
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    for (let k = 0; k < 8; k++) await register(ctx, solved, String(200 + k), `f${k}`, G5);
    solved.down = true;
    await run(kst(2026, 4, 14, 16), 5 * MINUTE_MS);
    const keys = outboxKeys(ctx);
    expect(keys.filter((k) => k.startsWith('alert:sync-fail:'))).toHaveLength(0);
    expect(keys.filter((k) => k.startsWith('alert:sync-global:'))).toHaveLength(1);
  });
});

describe('정산 멈춤 알림', () => {
  it('주가 끝나고 이틀이 지나도 정산하지 못하면 확정되지 않은 날을 알려 준다', async () => {
    const { ctx, solved, run } = await setup(kst(2026, 4, 12, 10));
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    await register(ctx, solved, '1', 'stuck', G5);
    await run(kst(2026, 4, 19, 12));
    solved.down = true; // 4/19가 계속 보류
    await run(kst(2026, 4, 22, 8));
    expect(getRow(ctx.db, 1, '2026-04-19')?.outcome).toBe('HOLD');
    expect(outboxKeys(ctx)).toContain('alert:settle-stuck:2026-04-13');
  });
});

describe('전송 기록 정리', () => {
  it('60일 지난 보낸 기록은 지우고 보내지 못한 기록은 남기며, 지운 뒤에도 공지를 다시 보내지 않는다', async () => {
    const { ctx, solved, gw, run, clock } = await setup(kst(2026, 4, 14, 10));
    makeSeason(ctx, '2026-03-01', '2026-12-31');
    await register(ctx, solved, '1', 'old', G5);
    await run(kst(2026, 4, 16, 8));
    ctx.db
      .insert(outbox)
      .values({ dedupeKey: 'test:pending', target: 'x', payload: {}, nextAttemptAt: 0, createdAt: 0 })
      .run();
    const sentBefore = gw.titles(NOTICE_CHANNEL).filter((t) => t === '2026. 4. 15. 스트릭 목록').length;
    clock.set(kst(2026, 6, 20, 10));
    const deleted = runCleanup(ctx, clock.now());
    expect(deleted).toBeGreaterThan(0);
    expect(ctx.db.select().from(outbox).where(eq(outbox.dedupeKey, 'test:pending')).get()).toBeDefined();
    expect(
      ctx.db.select().from(outbox).where(eq(outbox.dedupeKey, 'daily:2026-04-15#1')).get(),
    ).toBeUndefined();
    // 같은 날 다시 정리하지 않는다
    expect(runCleanup(ctx, clock.now())).toBe(0);
    // 옛 날짜를 보정해도 지워진 공지를 새로 보내지 않는다
    const m = ctx.db.select().from(members).get();
    if (m) overrideResult(ctx, 'admin', m, '2026-04-15', 'SUCCESS', '정정');
    await run(clock.now() + 10 * MINUTE_MS, 5 * MINUTE_MS);
    expect(gw.titles(NOTICE_CHANNEL).filter((t) => t === '2026. 4. 15. 스트릭 목록')).toHaveLength(
      sentBefore,
    );
  });
});

describe('시즌 알림', () => {
  it('시즌이 없으면 주마다, 다음 시즌이 잡혀 있으면 한 번, 끝나기 7일 전에 다음 시즌이 없으면 한 번', async () => {
    const { ctx, clock } = await setup(kst(2026, 4, 14, 10));
    runSeasonCheck(ctx, clock.now());
    expect(outboxKeys(ctx)).toContain('alert:season-none:2026-04-13');
    makeSeason(ctx, '2026-05-01', '2026-05-31');
    runSeasonCheck(ctx, clock.now());
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:season-gap:'))).toBe(true);
    clock.set(kst(2026, 5, 20, 10));
    runSeasonCheck(ctx, clock.now());
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:season-ending:'))).toBe(false); // 11일 남음
    clock.set(kst(2026, 5, 25, 10));
    runSeasonCheck(ctx, clock.now());
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:season-ending:'))).toBe(true);
  });

  it('다음 시즌이 이어서 잡혀 있으면 종료 알림을 보내지 않는다', async () => {
    const { ctx, clock } = await setup(kst(2026, 5, 28, 10));
    makeSeason(ctx, '2026-05-01', '2026-05-31');
    makeSeason(ctx, '2026-06-01', '2026-06-30');
    runSeasonCheck(ctx, clock.now());
    expect(outboxKeys(ctx).some((k) => k.startsWith('alert:season'))).toBe(false);
  });
});

describe('디스코드 서식 문자와 DM 카드', () => {
  it('핸들의 _ * 등은 글자 그대로 보이게 바꾼다', () => {
    expect(escapeMd('hanguksan_gaeguri')).toBe('hanguksan\\_gaeguri');
    expect(escapeMd('_a*b~c`d|e>f\\')).toBe('\\_a\\*b\\~c\\`d\\|e\\>f\\\\');
  });

  it('리마인드 DM은 v1 형식의 카드', () => {
    const e = remindDm('gw0nhj', '2026-04-15', 7, kst(2026, 4, 15, 21, 40), kst(2026, 4, 15, 22));
    expect(e.title).toBe('gw0nhj님이 2026. 4. 15.의 문제를 아직 풀지 않았습니다');
    expect(e.color).toBe(0xff0000);
    expect(e.description?.split('\n')).toEqual([
      '**마감: 2026. 4. 16. 05:59**',
      '최소 난이도: Silver IV 이상',
      '마지막 확인: 21:40',
      '방금 풀었다면 서버에서 /스트릭 으로 바로 확인할 수 있어요.',
    ]);
    expect(e.footer?.text).toBe('백조 리마인드');
  });
});
