// DB 일일 백업, 오래된 전송 기록 정리, 외부 감시 신호 (기획서 4.1절, 5장 "백업"·"외부 감시")

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, lt, ne } from 'drizzle-orm';
import { dayStart, DAY_MS, kstMinuteOfDay, studyDayOf, type Instant } from '../domain/time.js';
import { outbox } from '../infra/db/schema.js';
import { getKv, setKv } from '../app/audit.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins } from '../app/outbox.js';

/** 백업 시각: 한국 시간 04:00 이후 (활동이 적은 시간) */
const BACKUP_MINUTE = 4 * 60;
const BACKUP_RE = /^baekjo-(\d{4}-\d{2}-\d{2})\.db$/;

export async function runBackup(ctx: AppContext, now: Instant): Promise<void> {
  const minute = kstMinuteOfDay(now);
  if (minute < BACKUP_MINUTE || minute >= 6 * 60) return;
  const day = studyDayOf(now);
  const key = `backup:${day}`;
  if (getKv(ctx, key)) return;
  const dir = ctx.config.storage.backupDir;
  try {
    mkdirSync(dir, { recursive: true });
    await ctx.db.$client.backup(join(dir, `baekjo-${day}.db`));
    setKv(ctx, key, String(now));
    const oldest = studyDayOf(dayStart(day) - ctx.config.storage.backupKeepDays * DAY_MS);
    for (const name of readdirSync(dir)) {
      const m = BACKUP_RE.exec(name);
      if (m && (m[1] ?? '') < oldest) rmSync(join(dir, name));
    }
    ctx.log.info({ day }, 'DB 백업 완료');
  } catch (e) {
    alertAdmins(ctx, `backup-fail:${day}`, `DB 백업 실패: ${(e as Error).message}`);
  }
}

/** 보낸(또는 최종 실패한) 메시지 기록은 이만큼 지나면 지운다. 보내지 못한 메시지는 지우지 않는다 */
const OUTBOX_KEEP_MS = 60 * DAY_MS;

/** 하루 한 번 오래된 전송 기록을 지운다 (전송 대기열이 끝없이 커지지 않게) */
export function runCleanup(ctx: AppContext, now: Instant): number {
  const key = `cleanup:${studyDayOf(now)}`;
  if (getKv(ctx, key)) return 0;
  const r = ctx.db
    .delete(outbox)
    .where(and(ne(outbox.status, 'PENDING'), lt(outbox.createdAt, now - OUTBOX_KEEP_MS)))
    .run();
  setKv(ctx, key, String(r.changes));
  if (r.changes > 0) ctx.log.info({ deleted: r.changes }, '오래된 전송 기록 정리');
  return r.changes;
}

export async function sendHeartbeat(ctx: AppContext): Promise<void> {
  const url = ctx.config.heartbeatUrl;
  if (!url) return;
  try {
    await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, '외부 감시 신호 전송 실패');
  }
}
