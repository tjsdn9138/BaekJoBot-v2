// 관리자 변경 이력: 누가, 언제, 무엇을, 어떻게 바꿨는지 (기획서 2.3절)

import { auditLog, kv } from '../infra/db/schema.js';
import { eq } from 'drizzle-orm';
import type { AppContext } from './context.js';

export function audit(
  ctx: AppContext,
  actorId: string,
  action: string,
  target: string,
  before: unknown,
  after: unknown,
): void {
  ctx.db
    .insert(auditLog)
    .values({
      actorId,
      action,
      target,
      before: before ?? null,
      after: after ?? null,
      createdAt: ctx.clock.now(),
    })
    .run();
  ctx.log.info({ actorId, action, target }, '관리자 변경');
}

export function getKv(ctx: AppContext, key: string): string | null {
  return ctx.db.select({ value: kv.value }).from(kv).where(eq(kv.key, key)).get()?.value ?? null;
}

export function setKv(ctx: AppContext, key: string, value: string): void {
  ctx.db
    .insert(kv)
    .values({ key, value, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: kv.key, set: { value, updatedAt: ctx.clock.now() } })
    .run();
}
