// 전송 대기열 처리 (기획서 A-05). 실패하면 재시도하고, 최종 실패 시 관리자에게 알린다.
// 같은 대상(채널·DM)으로 가는 메시지는 들어온 순서대로 보낸다 (앞 메시지가 재시도 중이면 뒤 메시지는 기다림).
// 수정 건은 이미 보낸 공지를 고친다 (보류가 풀린 일일 공지 등).

import { asc, eq } from 'drizzle-orm';
import { validateMessage } from '../domain/chunker.js';
import { MINUTE_MS, type Instant } from '../domain/time.js';
import { outbox, type OutboxRow } from '../infra/db/schema.js';
import { DiscordSendError, toSendError, type DiscordGateway } from '../infra/discord/gateway.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins } from '../app/outbox.js';

const MAX_ATTEMPTS = 5;
const UNKNOWN_MESSAGE = 10008;
const BACKOFF_MS = [30_000, 2 * MINUTE_MS, 10 * MINUTE_MS, 30 * MINUTE_MS];

function failAlert(ctx: AppContext, dedupeKey: string, why: string): void {
  // 관리자 알림 자체가 실패한 경우에는 다시 알리지 않는다 (무한 반복 방지)
  if (dedupeKey.startsWith('alert:')) {
    ctx.log.error({ dedupeKey, why }, '관리자 알림 전송 실패');
    return;
  }
  alertAdmins(ctx, `outbox-failed:${dedupeKey}`, `공지 전송 실패: ${dedupeKey} (${why})`);
}

const WAIT_FOR_ORIGINAL = Symbol('wait-for-original');

/**
 * 한 건을 보낸다. 수정 건(editKey)이면 원래 메시지를 고치고, 원래 메시지가 나가지 못했거나
 * 지워졌으면 새로 보낸다. 보낸(또는 고친) 메시지 ID를 돌려준다.
 */
async function deliver(ctx: AppContext, gateway: DiscordGateway, row: OutboxRow): Promise<string | null> {
  if (!row.editKey) return gateway.send(row.target, row.payload);
  const original = ctx.db.select().from(outbox).where(eq(outbox.dedupeKey, row.editKey)).get();
  if (original?.status === 'PENDING') throw WAIT_FOR_ORIGINAL;
  if (!original || original.status === 'FAILED' || !original.messageId) {
    return gateway.send(row.target, row.payload);
  }
  try {
    await gateway.edit(row.target, original.messageId, row.payload);
    return original.messageId;
  } catch (e) {
    if (toSendError(e).code === UNKNOWN_MESSAGE) return gateway.send(row.target, row.payload);
    throw e;
  }
}

export async function runOutbox(
  ctx: AppContext,
  gateway: DiscordGateway,
  now: Instant,
  maxSend = 40,
): Promise<{ sent: number; failed: number }> {
  const pending = ctx.db
    .select()
    .from(outbox)
    .where(eq(outbox.status, 'PENDING'))
    .orderBy(asc(outbox.id))
    .limit(500)
    .all();
  const blocked = new Set<string>();
  let sent = 0;
  let failed = 0;
  for (const row of pending) {
    if (sent + failed >= maxSend) break;
    if (blocked.has(row.target)) continue;
    if (row.nextAttemptAt > now) {
      blocked.add(row.target);
      continue;
    }
    const problems = validateMessage(row.payload);
    if (problems.length > 0) {
      ctx.db
        .update(outbox)
        .set({ status: 'FAILED', lastError: `형식 오류: ${problems.join(', ')}` })
        .where(eq(outbox.id, row.id))
        .run();
      failAlert(ctx, row.dedupeKey, `메시지 형식 오류: ${problems.join(', ')}`);
      failed++;
      continue;
    }
    try {
      const messageId = await deliver(ctx, gateway, row);
      ctx.db
        .update(outbox)
        .set({
          status: 'SENT',
          sentAt: ctx.clock.now(),
          attempts: row.attempts + 1,
          lastError: null,
          messageId,
        })
        .where(eq(outbox.id, row.id))
        .run();
      sent++;
    } catch (e) {
      if (e === WAIT_FOR_ORIGINAL) {
        blocked.add(row.target);
        continue;
      }
      const err: DiscordSendError = toSendError(e);
      const attempts = row.attempts + 1;
      failed++;
      if (err.permanent || attempts >= MAX_ATTEMPTS) {
        ctx.db
          .update(outbox)
          .set({ status: 'FAILED', attempts, lastError: err.dmBlocked ? 'DM 차단' : err.message })
          .where(eq(outbox.id, row.id))
          .run();
        // DM 차단은 건너뛰고 기록만 한다
        if (!err.dmBlocked)
          failAlert(ctx, row.dedupeKey, err.permanent ? err.message : `${attempts}회 재시도 실패`);
      } else {
        ctx.db
          .update(outbox)
          .set({
            attempts,
            lastError: err.message,
            nextAttemptAt: now + (BACKOFF_MS[attempts - 1] ?? 30 * MINUTE_MS),
          })
          .where(eq(outbox.id, row.id))
          .run();
        blocked.add(row.target);
      }
    }
  }
  return { sent, failed };
}
