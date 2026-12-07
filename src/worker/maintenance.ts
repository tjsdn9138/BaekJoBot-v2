// DB 일일 백업과 외부 감시 신호 (기획서 4.1절, 5장 "백업"·"외부 감시")

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dayStart, DAY_MS, kstMinuteOfDay, studyDayOf, type Instant } from '../domain/time.js';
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

export async function sendHeartbeat(ctx: AppContext): Promise<void> {
  const url = ctx.config.heartbeatUrl;
  if (!url) return;
  try {
    await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, '외부 감시 신호 전송 실패');
  }
}
