// 시즌 관리 (기획서 M-01): 시즌 기간과 벌금 없는 기간. 풀이 제한 표·벌금 공식은 src/config/study-rules.ts에 있다.
// 이미 지난 날짜의 판정(의무일·벌금 없는 기간)이 바뀌는 시즌 생성·수정은 막는다.

import { and, asc, eq, gte, lte, ne } from 'drizzle-orm';
import { addDays, formatDayDots, isValidDay, studyDayOf, type Day } from '../domain/time.js';
import { seasons, type Season } from '../infra/db/schema.js';
import type { Db } from '../infra/db/client.js';
import { audit } from './audit.js';
import type { AppContext } from './context.js';

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export function seasonForDay(db: Db, day: Day): Season | null {
  return (
    db
      .select()
      .from(seasons)
      .where(and(lte(seasons.startDay, day), gte(seasons.endDay, day)))
      .get() ?? null
  );
}

/** 오늘이 시즌 밖이면 가장 최근(또는 다가올) 시즌 */
export function relevantSeason(ctx: AppContext): Season | null {
  const today = studyDayOf(ctx.clock.now());
  const all = listSeasons(ctx.db);
  return (
    all.find((s) => s.startDay <= today && today <= s.endDay) ??
    [...all].reverse().find((s) => s.startDay <= today) ??
    all[0] ??
    null
  );
}

export function listSeasons(db: Db): Season[] {
  return db.select().from(seasons).orderBy(asc(seasons.startDay)).all();
}

export function getSeason(db: Db, id: number): Season | null {
  return db.select().from(seasons).where(eq(seasons.id, id)).get() ?? null;
}

export interface SeasonInput {
  name: string;
  startDay: Day;
  endDay: Day;
  graceEndDay: Day | null;
}

function validateSeason(db: Db, input: SeasonInput, excludeId: number | null): string | null {
  if (!input.name.trim()) return '시즌 이름을 입력해 주세요.';
  if (!isValidDay(input.startDay) || !isValidDay(input.endDay)) return '날짜 형식이 올바르지 않아요.';
  if (input.startDay > input.endDay) return '시작일이 종료일보다 늦어요.';
  if (input.graceEndDay !== null) {
    if (!isValidDay(input.graceEndDay)) return '벌금 없는 기간 끝 날짜 형식이 올바르지 않아요.';
    if (input.graceEndDay < input.startDay || input.graceEndDay > input.endDay)
      return '벌금 없는 기간 끝은 시즌 기간 안이어야 해요.';
  }
  const overlap = db
    .select()
    .from(seasons)
    .where(
      and(
        lte(seasons.startDay, input.endDay),
        gte(seasons.endDay, input.startDay),
        excludeId === null ? undefined : ne(seasons.id, excludeId),
      ),
    )
    .get();
  if (overlap) return `기존 시즌 "${overlap.name}"(${overlap.startDay} ~ ${overlap.endDay})과 기간이 겹쳐요.`;
  return null;
}

type DayClass = 'none' | 'grace' | 'duty';

function classify(s: SeasonInput | null, day: Day): DayClass {
  if (!s || day < s.startDay || day > s.endDay) return 'none';
  return s.graceEndDay !== null && day <= s.graceEndDay ? 'grace' : 'duty';
}

/**
 * 이미 지난 날짜(오늘 이전)의 판정이 바뀌는 변경인지. 바뀌는 첫 날짜를 돌려준다.
 * 지난 날을 시즌에 새로 넣거나 빼면 소급 판정·공지가 한꺼번에 나가거나 정산이 멈추므로 막는다.
 */
export function firstPastChange(before: SeasonInput | null, after: SeasonInput, today: Day): Day | null {
  const from = before && before.startDay < after.startDay ? before.startDay : after.startDay;
  for (let d = from; d < today; d = addDays(d, 1)) {
    if (classify(before, d) !== classify(after, d)) return d;
  }
  return null;
}

function pastChangeError(day: Day, creating: boolean): string {
  return creating
    ? `시즌은 오늘 이후 날짜부터 시작해야 해요. 지난 날짜(${formatDayDots(day)})를 넣으면 그 날들이 소급 판정돼요.`
    : `이미 지난 날짜(${formatDayDots(day)})의 판정이 바뀌는 변경은 할 수 없어요. 지난 결과는 /관리 보정 으로 바꿔 주세요.`;
}

export function createSeason(ctx: AppContext, actorId: string, input: SeasonInput): Result<Season> {
  const error = validateSeason(ctx.db, input, null);
  if (error) return { ok: false, error };
  const past = firstPastChange(null, input, studyDayOf(ctx.clock.now()));
  if (past) return { ok: false, error: pastChangeError(past, true) };
  const season = ctx.db
    .insert(seasons)
    .values({
      name: input.name.trim(),
      startDay: input.startDay,
      endDay: input.endDay,
      graceEndDay: input.graceEndDay,
      createdAt: ctx.clock.now(),
    })
    .returning()
    .get();
  audit(ctx, actorId, 'season.create', `season:${season.id}`, null, season);
  return { ok: true, value: season };
}

export function updateSeason(
  ctx: AppContext,
  actorId: string,
  id: number,
  patch: Partial<SeasonInput>,
): Result<{ before: Season; after: Season }> {
  const before = getSeason(ctx.db, id);
  if (!before) return { ok: false, error: '시즌을 찾을 수 없어요.' };
  const merged: SeasonInput = {
    name: patch.name ?? before.name,
    startDay: patch.startDay ?? before.startDay,
    endDay: patch.endDay ?? before.endDay,
    graceEndDay: patch.graceEndDay !== undefined ? patch.graceEndDay : before.graceEndDay,
  };
  const error = validateSeason(ctx.db, merged, id);
  if (error) return { ok: false, error };
  const past = firstPastChange(before, merged, studyDayOf(ctx.clock.now()));
  if (past) return { ok: false, error: pastChangeError(past, false) };
  const after = ctx.db.update(seasons).set(merged).where(eq(seasons.id, id)).returning().get();
  if (!after) return { ok: false, error: '시즌을 찾을 수 없어요.' };
  audit(ctx, actorId, 'season.update', `season:${id}`, before, after);
  return { ok: true, value: { before, after } };
}
