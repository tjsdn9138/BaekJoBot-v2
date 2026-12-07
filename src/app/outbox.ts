// 전송 대기열에 메시지를 넣는다 (기획서 A-05, 4.4절).
// 코드에서 채널·DM으로 직접 보내지 않고 반드시 여기를 거친다. 같은 키는 한 번만 들어간다.

import { eq } from 'drizzle-orm';
import {
  buildListMessages,
  buildNoticeMessages,
  DISCORD_LIMITS,
  type Embed,
  type ListNoticeSpec,
  type MessagePayload,
  type NoticeSpec,
} from '../domain/chunker.js';
import { adminAlert as adminAlertText, escapeMd } from '../domain/format.js';
import { outbox } from '../infra/db/schema.js';
import type { AppContext } from './context.js';

export function dmTarget(discordId: string): string {
  return `dm:${discordId}`;
}

/** 이미 같은 키가 있으면 false. editKey를 주면 그 키로 보낸 메시지를 수정한다 */
export function enqueue(
  ctx: AppContext,
  dedupeKey: string,
  target: string,
  payload: MessagePayload,
  editKey: string | null = null,
): boolean {
  const r = ctx.db
    .insert(outbox)
    .values({
      dedupeKey,
      target,
      payload,
      editKey,
      nextAttemptAt: ctx.clock.now(),
      createdAt: ctx.clock.now(),
    })
    .onConflictDoNothing()
    .run();
  return r.changes > 0;
}

export function isEnqueued(ctx: AppContext, dedupeKey: string): boolean {
  return (
    ctx.db.select({ id: outbox.id }).from(outbox).where(eq(outbox.dedupeKey, dedupeKey)).get() !== undefined
  );
}

/** 긴 공지를 분할기로 나눠 순서대로 넣는다. 키는 `${key}#1`, `${key}#2` ... */
export function enqueueNotice(
  ctx: AppContext,
  key: string,
  target: string,
  spec: NoticeSpec | ListNoticeSpec,
): boolean {
  if (isEnqueued(ctx, `${key}#1`)) return false;
  const messages = 'lines' in spec ? buildListMessages(spec) : buildNoticeMessages(spec);
  ctx.db.transaction(() => {
    messages.forEach((m, i) => enqueue(ctx, `${key}#${i + 1}`, target, m));
  });
  return true;
}

/**
 * 이미 보낸 공지(`${key}#1`, `${key}#2` ...)를 새 내용으로 고친다. editKey는 이번 수정의 중복 방지 키.
 * 새 내용이 더 길어 메시지가 늘면 늘어난 부분은 새로 보내고, 줄면 남는 메시지는 "(계속) -"로 비운다.
 */
export function enqueueNoticeEdit(
  ctx: AppContext,
  key: string,
  editKey: string,
  target: string,
  spec: NoticeSpec | ListNoticeSpec,
): boolean {
  if (isEnqueued(ctx, `${editKey}#1`)) return false;
  const messages = 'lines' in spec ? buildListMessages(spec) : buildNoticeMessages(spec);
  let originals = 0;
  while (isEnqueued(ctx, `${key}#${originals + 1}`)) originals++;
  ctx.db.transaction(() => {
    messages.forEach((m, i) =>
      enqueue(ctx, `${editKey}#${i + 1}`, target, m, i < originals ? `${key}#${i + 1}` : null),
    );
    for (let i = messages.length; i < originals; i++) {
      const blank = { embeds: [{ title: `${spec.title} (계속)`, description: '-' }] };
      enqueue(ctx, `${editKey}#${i + 1}`, target, blank, `${key}#${i + 1}`);
    }
  });
  return true;
}

function clipContent(s: string): string {
  return s.length <= DISCORD_LIMITS.content ? s : `${s.slice(0, DISCORD_LIMITS.content - 1)}…`;
}

/** 관리자 채널 알림. key가 같으면 한 번만 보낸다. 핸들의 _ 등이 서식으로 바뀌지 않게 글자 그대로 보낸다 */
export function alertAdmins(ctx: AppContext, key: string, text: string): void {
  ctx.log.warn({ alert: key }, text);
  enqueue(ctx, `alert:${key}`, ctx.config.discord.adminChannelId, {
    content: clipContent(adminAlertText(escapeMd(text))),
  });
}

/** DM (카드 형식) */
export function sendDm(ctx: AppContext, key: string, discordId: string, embed: Embed): void {
  enqueue(ctx, key, dmTarget(discordId), { embeds: [embed] });
}
