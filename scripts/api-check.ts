// solved.ac API v4 실제 응답 확인 (기획서 T1). 운영진 승인 하에 소수 호출만 한다.
// 사용법: npm run api:check -- <핸들> [핸들2]
// 확인 항목: 프로필 형식, 활동 피드 시각 형식·시간대, 백준 문제 번호 형식, 티어 이벤트 payload,
//          feed의 from 필터 기준, activity/days의 하루 경계(06:00 KST), 호출 한도 헤더.
// 응답은 test/fixtures/solvedac/에 저장한다 (공개 프로필 데이터).

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { studyDayOf, parseIsoInstant, formatKstFull } from '../src/domain/time.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const id = process.env.SOLVEDAC_CLIENT_ID;
const secret = process.env.SOLVEDAC_CLIENT_SECRET;
const base = (process.env.SOLVEDAC_BASE_URL ?? 'https://solved.ac').replace(/\/+$/, '');
if (!id || !secret) {
  console.error('.env에 SOLVEDAC_CLIENT_ID, SOLVEDAC_CLIENT_SECRET을 넣어 주세요.');
  process.exit(1);
}
const handles = process.argv.slice(2);
if (handles.length === 0) {
  console.error('사용법: npm run api:check -- <핸들> [핸들2]');
  process.exit(1);
}

const MAX_CALLS = 6;
let calls = 0;
const outDir = join('test', 'fixtures', 'solvedac');
mkdirSync(outDir, { recursive: true });

async function call(path: string, save: string): Promise<unknown> {
  if (calls >= MAX_CALLS) throw new Error(`호출 상한(${MAX_CALLS}회)에 도달했어요.`);
  calls++;
  const res = await fetch(base + path, {
    headers: {
      accept: 'application/json',
      'x-client-id': id!,
      'x-client-secret': secret!,
      'user-agent': 'baekjo-bot/2.0 api-check',
    },
  });
  const limit = res.headers.get('x-ratelimit-limit');
  const remaining = res.headers.get('x-ratelimit-remaining');
  const body = await res.json().catch(() => null);
  console.log(`[${calls}] ${res.status} ${path}  (limit ${limit ?? '-'}, remaining ${remaining ?? '-'})`);
  writeFileSync(join(outDir, `${save}.json`), JSON.stringify(body, null, 2));
  if (!res.ok) console.log('   응답:', JSON.stringify(body).slice(0, 300));
  return body;
}

type Ev = {
  id: number;
  type: string;
  occurredAt: string;
  problem?: { problemId: number; subId: string; level: number; judgeIds: unknown[] } | null;
  payload?: unknown;
};

for (const handle of handles.slice(0, 2)) {
  console.log(`\n=== ${handle}`);
  const user = (await call(`/api/v4/users/${encodeURIComponent(handle)}`, `user-${handle}`)) as Record<
    string,
    unknown
  > | null;
  if (user)
    console.log(
      `프로필: id=${user.id} handle=${user.handle} tier=${user.tier} solvedCount=${user.solvedCount} bio=${JSON.stringify(user.bio)?.slice(0, 60)}`,
    );

  const feed = (await call(
    `/api/v4/users/${encodeURIComponent(handle)}/activity/feed?limit=100`,
    `feed-${handle}`,
  )) as { events?: Ev[]; nextCursor?: string | null } | null;
  const events = feed?.events ?? [];
  console.log(`피드: ${events.length}개, nextCursor=${feed?.nextCursor ?? null}`);
  const types = new Map<string, number>();
  for (const e of events) types.set(e.type, (types.get(e.type) ?? 0) + 1);
  console.log('이벤트 종류:', Object.fromEntries(types));
  for (const e of events.filter((x) => x.type === 'solved').slice(0, 5)) {
    const t = parseIsoInstant(e.occurredAt);
    console.log(
      `  solved ${e.occurredAt} → ${t === null ? '⚠️ 시간대 표기 없음' : `${formatKstFull(t)} KST, 스터디 날짜 ${studyDayOf(t)}`} | problem ${e.problem?.problemId}${e.problem?.subId ?? ''} level ${e.problem?.level} judgeIds ${JSON.stringify(e.problem?.judgeIds)}`,
    );
  }
  for (const e of events.filter((x) => x.type === 'tier').slice(0, 3))
    console.log(`  tier ${e.occurredAt} payload ${JSON.stringify(e.payload)}`);
  for (const e of events.filter((x) => x.type === 'unsolved').slice(0, 3))
    console.log(`  unsolved ${e.occurredAt} problem ${e.problem?.problemId}`);

  // activity/days와 비교해 하루 경계 확인 (최근 7일)
  const solvedTimes = events
    .filter((e) => e.type === 'solved')
    .map((e) => parseIsoInstant(e.occurredAt))
    .filter((t): t is number => t !== null);
  if (solvedTimes.length > 0) {
    const newest = Math.max(...solvedTimes);
    const to = studyDayOf(newest);
    const fromDay = studyDayOf(newest - 6 * 86_400_000);
    const days = (await call(
      `/api/v4/users/${encodeURIComponent(handle)}/activity/days?from=${fromDay}&to=${to}`,
      `days-${handle}`,
    )) as { days?: Array<{ day: string; solvedCount: number }> } | null;
    const ours = new Map<string, number>();
    for (const t of solvedTimes) {
      const d = studyDayOf(t);
      if (d >= fromDay && d <= to) ours.set(d, (ours.get(d) ?? 0) + 1);
    }
    console.log('하루 경계 비교 (solved.ac days / 피드 시각을 06:00 KST 기준으로 센 값):');
    for (const d of days?.days ?? [])
      console.log(
        `  ${d.day}: ${d.solvedCount} / ${ours.get(d.day) ?? 0}${d.solvedCount === (ours.get(d.day) ?? 0) ? '' : '  ← 다름'}`,
      );
  }
}
console.log(`\n총 호출 ${calls}회. 응답은 ${outDir}에 저장했어요.`);
