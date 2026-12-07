// 보류가 풀리면 원래 일일 공지 메시지를 고친다 (운영진 요청, 2026-12-03).
// 원래 메시지가 지워졌거나 아예 나가지 못했으면 새로 보낸다.
import { describe, expect, it } from 'vitest';
import { enqueueNotice, enqueueNoticeEdit } from '../../src/app/outbox.js';
import type { ListNoticeSpec } from '../../src/domain/chunker.js';
import { MINUTE_MS, type Instant } from '../../src/domain/time.js';
import { runOutbox } from '../../src/worker/outbox-sender.js';
import { Worker } from '../../src/worker/loop.js';
import { FakeGateway, FakeSolvedAc, kst, makeCtx, makeSeason, NOTICE_CHANNEL, register } from '../helpers.js';

const spec = (summary: string): ListNoticeSpec => ({ title: '공지', summary, lines: ['a', 'b'] });

describe('공지 수정 전송', () => {
  it('원래 메시지를 고친다', async () => {
    const { ctx } = makeCtx(kst(2026, 4, 16, 6));
    const gw = new FakeGateway();
    enqueueNotice(ctx, 'n', NOTICE_CHANNEL, spec('처음'));
    await runOutbox(ctx, gw, ctx.clock.now());
    enqueueNoticeEdit(ctx, 'n', 'n:edit1', NOTICE_CHANNEL, spec('고침'));
    await runOutbox(ctx, gw, ctx.clock.now());
    expect(gw.sent).toHaveLength(1);
    expect(gw.edits).toHaveLength(1);
    expect(gw.to(NOTICE_CHANNEL)[0]?.embeds?.[0]?.description).toBe('**고침**\na\nb');
  });

  it('같은 수정은 한 번만', async () => {
    const { ctx } = makeCtx(kst(2026, 4, 16, 6));
    enqueueNotice(ctx, 'n', NOTICE_CHANNEL, spec('처음'));
    expect(enqueueNoticeEdit(ctx, 'n', 'n:edit1', NOTICE_CHANNEL, spec('고침'))).toBe(true);
    expect(enqueueNoticeEdit(ctx, 'n', 'n:edit1', NOTICE_CHANNEL, spec('고침'))).toBe(false);
  });

  it('원래 메시지가 지워졌으면 새로 보낸다', async () => {
    const { ctx } = makeCtx(kst(2026, 4, 16, 6));
    const gw = new FakeGateway();
    enqueueNotice(ctx, 'n', NOTICE_CHANNEL, spec('처음'));
    await runOutbox(ctx, gw, ctx.clock.now());
    gw.deleted.add(gw.sent[0]?.id ?? '');
    enqueueNoticeEdit(ctx, 'n', 'n:edit1', NOTICE_CHANNEL, spec('고침'));
    await runOutbox(ctx, gw, ctx.clock.now());
    expect(gw.sent).toHaveLength(2);
    expect(gw.sent[1]?.payload.embeds?.[0]?.description).toBe('**고침**\na\nb');
  });

  it('원래 메시지가 아직 재시도 중이면 기다렸다가 고친다', async () => {
    const { ctx, clock } = makeCtx(kst(2026, 4, 16, 6));
    const gw = new FakeGateway();
    gw.failNext = 1;
    enqueueNotice(ctx, 'n', NOTICE_CHANNEL, spec('처음'));
    await runOutbox(ctx, gw, clock.now()); // 실패 → 재시도 대기
    enqueueNoticeEdit(ctx, 'n', 'n:edit1', NOTICE_CHANNEL, spec('고침'));
    await runOutbox(ctx, gw, clock.now()); // 아직 기다림
    expect(gw.sent).toHaveLength(0);
    clock.advance(MINUTE_MS);
    await runOutbox(ctx, gw, clock.now());
    expect(gw.sent).toHaveLength(1);
    expect(gw.edits).toHaveLength(1);
    expect(gw.to(NOTICE_CHANNEL)[0]?.embeds?.[0]?.description).toBe('**고침**\na\nb');
  });
});

describe('보류가 하나씩 풀릴 때', () => {
  it('풀릴 때마다 같은 메시지를 고치고, 새 공지는 보내지 않는다', async () => {
    const { ctx, clock } = makeCtx(kst(2026, 4, 14, 10));
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    const solved = new FakeSolvedAc(clock);
    const gw = new FakeGateway();
    const worker = new Worker({ ctx, solved, gateway: gw });
    const run = async (until: Instant, step: number): Promise<void> => {
      while (clock.now() < until) {
        clock.advance(Math.min(step, until - clock.now()));
        await worker.tick(1);
      }
    };
    await register(ctx, solved, '1', 'ok', 11);
    await register(ctx, solved, '2', 'held_a', 11);
    await register(ctx, solved, '3', 'held_b', 11);
    solved.solve('ok', kst(2026, 4, 15, 12), { id: 1, level: 7 });
    solved.solve('held_a', kst(2026, 4, 16, 5, 50), { id: 2, level: 7 }); // 4/15 스터디 날짜, 확인이 막힌 뒤의 풀이
    await run(kst(2026, 4, 16, 5), 30 * MINUTE_MS);
    // held_a, held_b 확인 실패 → 07:00에 보류로 공지
    const blocked = new Set(['held_a', 'held_b']);
    const orig = solved.getUser.bind(solved);
    solved.getUser = async (h: string) => {
      if (blocked.has(h)) throw new Error('timeout');
      return orig(h);
    };
    await run(kst(2026, 4, 16, 7, 30), 5 * MINUTE_MS);
    const title = '2026. 4. 15. 스트릭 목록';
    expect(gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === title)?.embeds?.[0]?.description).toBe(
      [
        '**성공: 1명, 실패: 0명, 보류: 2명**',
        '✅ ok [1문제/1문제]',
        '⏳ held\\_a [확인 중]',
        '⏳ held\\_b [확인 중]',
        '',
        '⏳ 보류는 solved.ac 확인이 끝나는 대로 반영해요.',
      ].join('\n'),
    );
    // held_a 먼저 풀림
    blocked.delete('held_a');
    await run(kst(2026, 4, 16, 8), 5 * MINUTE_MS);
    // held_b도 풀림
    blocked.delete('held_b');
    await run(kst(2026, 4, 16, 9), 5 * MINUTE_MS);

    expect(gw.titles(NOTICE_CHANNEL).filter((t) => t === title)).toHaveLength(1);
    const edits = gw.edits.filter((e) => e.payload.embeds?.[0]?.title === title);
    expect(edits).toHaveLength(2);
    expect(edits[0]?.payload.embeds?.[0]?.description).toContain('✅ held\\_a [1문제/1문제]');
    expect(edits[0]?.payload.embeds?.[0]?.description).toContain('⏳ held\\_b [확인 중]');
    expect(gw.to(NOTICE_CHANNEL).find((p) => p.embeds?.[0]?.title === title)?.embeds?.[0]?.description).toBe(
      [
        '**성공: 2명, 실패: 1명**',
        '✅ ok [1문제/1문제]',
        '✅ held\\_a [1문제/1문제]',
        '❌ held\\_b [0문제/0문제]',
      ].join('\n'),
    );
  });
});
