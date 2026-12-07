// 1분 주기 작업 루프 (기획서 4.1·4.2절)
// 할 일은 DB 상태로 판단하므로 재시작해도 이어서 돈다. 루프는 겹쳐 실행되지 않고,
// 한 작업의 오류가 다른 작업을 멈추지 않는다. 5초마다 빠른 루프가 /스트릭 요청과 전송 대기열을 처리한다.

import { HOUR_MS, type Instant } from '../domain/time.js';
import type { DiscordGateway } from '../infra/discord/gateway.js';
import type { SolvedAcApi } from '../infra/solvedac/types.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins } from '../app/outbox.js';
import { runFinalize } from './finalize.js';
import { runBackup, runCleanup, sendHeartbeat } from './maintenance.js';
import { runOutbox } from './outbox-sender.js';
import { runRemind } from './remind.js';
import { runRoles } from './roles.js';
import { runSeasonCheck } from './season-check.js';
import { runSettle } from './settle.js';
import { runSyncBatch } from './sync.js';

export interface WorkerDeps {
  ctx: AppContext;
  solved: SolvedAcApi;
  gateway: DiscordGateway;
}

const TICK_MS = 60_000;
const FAST_TICK_MS = 5_000;
const SYNC_BUDGET_MS = 45_000;
const FAST_SYNC_BUDGET_MS = 4_000;
/** 시작 직후 이 시간 동안은 보류 판정을 미룬다 (밀린 확인을 먼저 처리) */
const RESTART_GRACE_MS = 15 * 60_000;

export class Worker {
  private busy = false;
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;
  private readonly holdNotBefore: Instant;

  constructor(private readonly deps: WorkerDeps) {
    this.holdNotBefore = deps.ctx.clock.now() + RESTART_GRACE_MS;
  }

  start(): void {
    this.stopped = false;
    this.timers.push(setInterval(() => void this.tick(), TICK_MS));
    this.timers.push(setInterval(() => void this.fastTick(), FAST_TICK_MS));
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    while (this.busy) await new Promise((r) => setTimeout(r, 100));
  }

  private async step(name: string, fn: () => unknown): Promise<void> {
    try {
      await fn();
    } catch (e) {
      const { ctx } = this.deps;
      ctx.log.error({ err: e, step: name }, '작업 루프 오류');
      const hour = Math.floor(ctx.clock.now() / HOUR_MS);
      try {
        alertAdmins(
          ctx,
          `worker:${name}:${hour}`,
          `작업 루프 오류 (${name}): ${(e as Error)?.message ?? String(e)}`,
        );
      } catch {
        // 알림조차 남길 수 없으면 로그만 남긴다
      }
    }
  }

  /** 1분마다: 동기화 → 확정 → 정산 → 리마인드 → 시즌 알림 → 역할 → 백업·정리 → 전송 → 감시 신호 */
  async tick(syncBudgetMs = SYNC_BUDGET_MS): Promise<boolean> {
    if (this.busy || this.stopped) return false;
    this.busy = true;
    const { ctx, solved, gateway } = this.deps;
    const now = (): Instant => ctx.clock.now();
    try {
      await this.step('sync', () => runSyncBatch({ ctx, solved }, now() + syncBudgetMs));
      await this.step('finalize', () => runFinalize(ctx, now(), { holdNotBefore: this.holdNotBefore }));
      await this.step('settle', () => runSettle(ctx, now()));
      await this.step('remind', () => runRemind(ctx, now()));
      await this.step('season', () => runSeasonCheck(ctx, now()));
      await this.step('roles', () => runRoles(ctx, gateway));
      await this.step('backup', () => runBackup(ctx, now()));
      await this.step('cleanup', () => runCleanup(ctx, now()));
      await this.step('outbox', () => runOutbox(ctx, gateway, now()));
      await this.step('heartbeat', () => sendHeartbeat(ctx));
      return true;
    } finally {
      this.busy = false;
    }
  }

  /** 5초마다: 요청된 확인과 전송 대기열만 처리 */
  async fastTick(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    const { ctx, solved, gateway } = this.deps;
    try {
      await this.step('sync-fast', () =>
        runSyncBatch({ ctx, solved }, ctx.clock.now() + FAST_SYNC_BUDGET_MS, { requestedOnly: true }),
      );
      await this.step('outbox-fast', () => runOutbox(ctx, gateway, ctx.clock.now(), 10));
    } finally {
      this.busy = false;
    }
  }
}
