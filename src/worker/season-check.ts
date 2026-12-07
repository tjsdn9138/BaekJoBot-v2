// 시즌 알림: 시즌이 없으면 판정·벌금이 조용히 멈추므로 관리자에게 알린다.
// - 진행 중인 시즌이 없을 때: 다음 시즌이 잡혀 있으면 한 번, 없으면 주마다 한 번
// - 진행 중인 시즌이 7일 안에 끝나는데 다음 시즌이 없을 때: 한 번

import { diffDays, formatDayDots, studyDayOf, weekStartOf, type Instant } from '../domain/time.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins } from '../app/outbox.js';
import { listSeasons } from '../app/seasons.js';

const ENDING_SOON_DAYS = 7;

export function runSeasonCheck(ctx: AppContext, now: Instant): void {
  const today = studyDayOf(now);
  const all = listSeasons(ctx.db);
  const current = all.find((s) => s.startDay <= today && today <= s.endDay);
  if (!current) {
    const next = all.find((s) => s.startDay > today);
    if (next) {
      alertAdmins(
        ctx,
        `season-gap:${next.id}`,
        `진행 중인 시즌이 없어요. 다음 시즌 "${next.name}"은 ${formatDayDots(next.startDay)}에 시작해요. 그 전까지는 판정·벌금이 없어요.`,
      );
    } else {
      alertAdmins(
        ctx,
        `season-none:${weekStartOf(today)}`,
        '진행 중인 시즌이 없어서 판정·벌금이 멈춰 있어요. /관리 시즌 생성 으로 시즌을 만들어 주세요.',
      );
    }
    return;
  }
  const hasNext = all.some((s) => s.startDay > current.endDay);
  if (!hasNext && diffDays(current.endDay, today) <= ENDING_SOON_DAYS) {
    alertAdmins(
      ctx,
      `season-ending:${current.id}`,
      `시즌 "${current.name}"이 ${formatDayDots(current.endDay)}에 끝나요. 다음 시즌을 만들지 않으면 그 뒤로는 판정·벌금이 멈춰요. /관리 시즌 생성 으로 미리 만들어 주세요.`,
    );
  }
}
