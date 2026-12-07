// 디스코드 메시지 분할기 (기획서 4.4절)
// 임베드 제한: 제목 256자, 설명 4,096자, 필드 이름 256자·값 1,024자, 필드 25개,
// 메시지 전체 임베드 합계 6,000자. 모든 공지는 이 분할기를 거친다.
// - 명단은 항목 단위로 잘라 여러 필드·메시지로 나눈다. 항목이 중간에 잘리지 않는다.
// - 빈 값은 "-"로 바꿔 빈 필드가 생기지 않게 한다.

export const DISCORD_LIMITS = {
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  messageEmbedTotal: 6000,
  content: 2000,
} as const;

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface Embed {
  title?: string;
  description?: string;
  color?: number;
  fields?: EmbedField[];
  footer?: { text: string; icon_url?: string };
  thumbnail?: { url: string };
  /** ISO 8601. 디스코드가 꼬리말 옆에 보는 사람의 시간대로 표시한다 */
  timestamp?: string;
}

export interface MessagePayload {
  content?: string;
  embeds?: Embed[];
}

export interface NoticeSection {
  name: string;
  items: readonly string[];
  /** 항목 구분자. 기본 줄바꿈 */
  separator?: string;
  /** 항목이 없을 때 값 (기본 "-") */
  emptyText?: string;
}

export interface NoticeSpec {
  title: string;
  description?: string;
  color?: number;
  sections: readonly NoticeSection[];
  footer?: string;
}

/**
 * 명단형 공지 (v1 백조봇과 같은 생김새): 제목, 굵은 요약 한 줄, 한 줄에 한 명씩 명단.
 * 명단은 임베드 설명(4,096자)에 넣고, 넘치면 다음 메시지로 이어서 보낸다.
 */
export interface ListNoticeSpec {
  title: string;
  /** 굵게 표시할 요약 한 줄 */
  summary: string;
  lines: readonly string[];
  /** 명단 아래에 빈 줄을 두고 붙일 줄 (예: 납부 계좌) */
  trailer?: readonly string[];
  color?: number;
  footer?: string;
  timestamp?: string;
}

const ELLIPSIS = '…';

function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - ELLIPSIS.length) + ELLIPSIS;
}

export function safeText(s: string | null | undefined): string {
  const t = (s ?? '').trim();
  return t.length === 0 ? '-' : t;
}

/** 항목들을 maxLen 이하의 덩어리로 묶는다. 항목은 쪼개지 않는다(한 항목이 너무 길면 자른다). */
export function chunkItems(items: readonly string[], maxLen: number, separator = '\n'): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const raw of items) {
    const item = clip(raw, maxLen);
    if (current.length === 0) {
      current = item;
    } else if (current.length + separator.length + item.length <= maxLen) {
      current += separator + item;
    } else {
      chunks.push(current);
      current = item;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function embedSize(e: Embed): number {
  let n = (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text.length ?? 0);
  for (const f of e.fields ?? []) n += f.name.length + f.value.length;
  return n;
}

/**
 * 공지를 디스코드 제한을 지키는 메시지 목록으로 만든다.
 * 메시지마다 임베드 1개(메시지 전체 6,000자 제한 때문에), 첫 메시지에 요약(설명)을 넣는다.
 */
export function buildNoticeMessages(spec: NoticeSpec): MessagePayload[] {
  const title = clip(safeText(spec.title), DISCORD_LIMITS.title);
  const contTitle = clip(`${safeText(spec.title)} (계속)`, DISCORD_LIMITS.title);
  const description = spec.description ? clip(spec.description, DISCORD_LIMITS.description) : undefined;
  const footer = spec.footer ? clip(spec.footer, 2048) : undefined;
  // 마지막 임베드에 붙일 꼬리말 자리를 항상 남겨 둔다
  const budget = DISCORD_LIMITS.messageEmbedTotal - (footer?.length ?? 0) - 16;

  const fields: EmbedField[] = [];
  for (const section of spec.sections) {
    const name = clip(safeText(section.name), DISCORD_LIMITS.fieldName - 8);
    const chunks =
      section.items.length === 0
        ? [safeText(section.emptyText)]
        : chunkItems(section.items.map(safeText), DISCORD_LIMITS.fieldValue, section.separator ?? '\n');
    chunks.forEach((value, i) => fields.push({ name: i === 0 ? name : `${name} (계속)`, value }));
  }

  const embeds: Embed[] = [];
  let current: Embed = { title, ...(description ? { description } : {}), fields: [] };
  for (const f of fields) {
    const fits =
      (current.fields?.length ?? 0) < DISCORD_LIMITS.fields &&
      embedSize(current) + f.name.length + f.value.length <= budget;
    if (!fits && (current.fields?.length ?? 0) > 0) {
      embeds.push(current);
      current = { title: contTitle, fields: [] };
    }
    current.fields?.push(f);
  }
  embeds.push(current);

  return embeds.map((e, i) => {
    const out: Embed = { ...e };
    if (spec.color !== undefined) out.color = spec.color;
    if (out.fields && out.fields.length === 0) delete out.fields;
    if (i === embeds.length - 1 && footer) out.footer = { text: footer };
    return { embeds: [out] };
  });
}

export function buildListMessages(spec: ListNoticeSpec): MessagePayload[] {
  const title = clip(safeText(spec.title), DISCORD_LIMITS.title);
  const contTitle = clip(`${safeText(spec.title)} (계속)`, DISCORD_LIMITS.title);
  const head = `**${spec.summary}**`;
  const tail = spec.trailer && spec.trailer.length > 0 ? `\n\n${spec.trailer.join('\n')}` : '';
  // 제목·꼬리말과 합쳐도 메시지 6,000자를 넘지 않도록 설명은 4,000자까지만 쓴다
  const max = DISCORD_LIMITS.description - 96;
  const bodies: string[] = [];
  let current = head;
  for (const raw of spec.lines) {
    const line = clip(raw, 500);
    if (current.length + 1 + line.length > max) {
      bodies.push(current);
      current = line;
    } else {
      current = current.length === 0 ? line : `${current}\n${line}`;
    }
  }
  if (tail && current.length + tail.length > max) {
    bodies.push(current);
    current = tail.trimStart();
  } else {
    current += tail;
  }
  bodies.push(current);

  return bodies.map((description, i) => {
    const last = i === bodies.length - 1;
    const e: Embed = { title: i === 0 ? title : contTitle, description };
    if (spec.color !== undefined) e.color = spec.color;
    if (last && spec.footer) e.footer = { text: clip(spec.footer, 2048) };
    if (last && spec.timestamp) e.timestamp = spec.timestamp;
    return { embeds: [e] };
  });
}

/** 메시지가 디스코드 제한을 지키는지 검사 (테스트·전송 직전 확인용). 위반 내용을 돌려준다. */
export function validateMessage(m: MessagePayload): string[] {
  const errors: string[] = [];
  if ((m.content?.length ?? 0) > DISCORD_LIMITS.content) errors.push('content > 2000');
  let total = 0;
  for (const e of m.embeds ?? []) {
    if ((e.title?.length ?? 0) > DISCORD_LIMITS.title) errors.push('title > 256');
    if ((e.description?.length ?? 0) > DISCORD_LIMITS.description) errors.push('description > 4096');
    if ((e.fields?.length ?? 0) > DISCORD_LIMITS.fields) errors.push('fields > 25');
    for (const f of e.fields ?? []) {
      if (f.name.length === 0 || f.value.length === 0) errors.push('empty field');
      if (f.name.length > DISCORD_LIMITS.fieldName) errors.push('field name > 256');
      if (f.value.length > DISCORD_LIMITS.fieldValue) errors.push('field value > 1024');
    }
    total += embedSize(e);
  }
  if (total > DISCORD_LIMITS.messageEmbedTotal) errors.push('embed total > 6000');
  if ((m.embeds?.length ?? 0) > 10) errors.push('embeds > 10');
  return errors;
}
