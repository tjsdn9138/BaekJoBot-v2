// 명령어 응답 도우미: 쿨타임, 페이지 넘김, 확인 버튼, 날짜 자동완성, 오류 번호

import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type InteractionReplyOptions,
} from 'discord.js';
import type { Embed } from '../domain/chunker.js';
import { addDays, formatDay, MINUTE_MS, parseDateInput, studyDayOf, type Day } from '../domain/time.js';

export const EPHEMERAL = MessageFlags.Ephemeral;

export function errorCode(): string {
  return randomBytes(2).toString('hex').toUpperCase();
}

// ---------------------------------------------------------------------------
// 쿨타임 (사용자별, 관리자 제외 — 관리자 여부는 요청 시점에 확인)

export class Cooldowns {
  private readonly until = new Map<string, number>();

  /** 남은 시간(ms). 0이면 통과하고 쿨타임을 건다 */
  hit(command: string, userId: string, ms: number, now: number): number {
    const key = `${command}:${userId}`;
    const t = this.until.get(key) ?? 0;
    if (t > now) return t - now;
    this.until.set(key, now + ms);
    if (this.until.size > 5000) {
      for (const [k, v] of this.until) if (v <= now) this.until.delete(k);
    }
    return 0;
  }
}

export function cooldownText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.ceil(s / 60)}분 뒤에 다시 시도해 주세요.` : `${s}초 뒤에 다시 시도해 주세요.`;
}

// ---------------------------------------------------------------------------
// 페이지 넘김 (요청자만 조작, 10분 후 만료)

interface PagerState {
  ownerId: string;
  pages: Embed[];
  expiresAt: number;
}

const PAGER_TTL_MS = 10 * MINUTE_MS;

export class Pagers {
  private readonly states = new Map<string, PagerState>();

  create(ownerId: string, pages: Embed[], now: number): InteractionReplyOptions {
    const token = randomBytes(6).toString('hex');
    for (const [k, v] of this.states) if (v.expiresAt <= now) this.states.delete(k);
    this.states.set(token, { ownerId, pages, expiresAt: now + PAGER_TTL_MS });
    return this.render(token, 0);
  }

  private render(token: string, page: number): InteractionReplyOptions {
    const st = this.states.get(token);
    const pages = st?.pages ?? [];
    const total = pages.length;
    const embed = pages[page] ?? { title: '-' };
    // 꼬리말("○○님이 요청")은 그대로 두고 페이지 번호만 덧붙인다
    const pageText = `${page + 1}/${total} 페이지`;
    const withFooter: Embed =
      total > 1
        ? {
            ...embed,
            footer: embed.footer
              ? { ...embed.footer, text: `${embed.footer.text} · ${pageText}` }
              : { text: pageText },
          }
        : embed;
    if (total <= 1) return { embeds: [withFooter], components: [] };
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`page:${token}:${page - 1}`)
        .setLabel('이전')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 0),
      new ButtonBuilder()
        .setCustomId(`page:${token}:${page + 1}`)
        .setLabel('다음')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= total - 1),
    );
    return { embeds: [withFooter], components: [row] };
  }

  async handle(i: ButtonInteraction, now: number): Promise<void> {
    const [, token = '', pageStr = '0'] = i.customId.split(':');
    const st = this.states.get(token);
    if (!st || st.expiresAt <= now) {
      await i.reply({
        content: '페이지 버튼이 만료되었어요. 명령어를 다시 실행해 주세요.',
        flags: EPHEMERAL,
      });
      return;
    }
    if (i.user.id !== st.ownerId) {
      await i.reply({ content: '명령어를 실행한 사람만 넘길 수 있어요.', flags: EPHEMERAL });
      return;
    }
    const page = Math.max(0, Math.min(st.pages.length - 1, Number(pageStr)));
    const r = this.render(token, page);
    await i.update({ embeds: r.embeds ?? [], components: r.components ?? [] });
  }
}

// ---------------------------------------------------------------------------
// 확인 버튼 (변경 전후 값을 보여주고 확인 후 적용, 5분 후 만료)

interface PendingAction {
  ownerId: string;
  run: () => Promise<string> | string;
  expiresAt: number;
}

export class Confirmations {
  private readonly actions = new Map<string, PendingAction>();

  ask(ownerId: string, summary: string, run: PendingAction['run'], now: number): InteractionReplyOptions {
    const token = randomBytes(6).toString('hex');
    for (const [k, v] of this.actions) if (v.expiresAt <= now) this.actions.delete(k);
    this.actions.set(token, { ownerId, run, expiresAt: now + 5 * MINUTE_MS });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`confirm:${token}:yes`).setLabel('확인').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`confirm:${token}:no`).setLabel('취소').setStyle(ButtonStyle.Secondary),
    );
    return { content: summary, components: [row], flags: EPHEMERAL };
  }

  async handle(i: ButtonInteraction, now: number): Promise<void> {
    const [, token = '', answer] = i.customId.split(':');
    const action = this.actions.get(token);
    if (!action || action.expiresAt <= now) {
      await i.update({ content: '확인 시간이 지났어요. 명령어를 다시 실행해 주세요.', components: [] });
      return;
    }
    if (i.user.id !== action.ownerId) {
      await i.reply({ content: '명령어를 실행한 관리자만 확인할 수 있어요.', flags: EPHEMERAL });
      return;
    }
    this.actions.delete(token);
    if (answer !== 'yes') {
      await i.update({ content: '취소했어요.', components: [] });
      return;
    }
    const result = await action.run();
    await i.update({ content: result.slice(0, 2000), components: [] });
  }
}

// ---------------------------------------------------------------------------
// 날짜 옵션 (3.4절 입력 규칙, 자동완성은 최근 4주)

export function resolveDateOption(input: string | null, now: number): { ok: true; day: Day } | { ok: false } {
  if (input === null || input.trim() === '') return { ok: true, day: studyDayOf(now) };
  return parseDateInput(input, now);
}

export async function autocompleteDate(i: AutocompleteInteraction, now: number): Promise<void> {
  const typed = i.options.getFocused().trim();
  const today = studyDayOf(now);
  const choices: Array<{ name: string; value: string }> = [
    { name: `오늘 (${formatDay(today)})`, value: '오늘' },
    { name: `어제 (${formatDay(addDays(today, -1))})`, value: '어제' },
  ];
  for (let k = 2; k < 28; k++) {
    const d = addDays(today, -k);
    choices.push({ name: `${formatDay(d)} · ${d}`, value: d });
  }
  const filtered = typed ? choices.filter((c) => c.name.includes(typed) || c.value.includes(typed)) : choices;
  await i.respond(filtered.slice(0, 25));
}

export type ChatInput = ChatInputCommandInteraction;
