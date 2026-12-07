// 전역 호출 속도 제한기 (토큰 버킷). solved.ac 호출은 모두 이것을 거친다.
// solved.ac 한도: 호출자당 600 단위, 초당 2 회복 (2026-12 기준). 봇은 기본 초당 1회로 여유를 둔다.

export interface Sleeper {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realSleeper: Sleeper = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export class RateLimiter {
  private tokens: number;
  private last: number;
  private pausedUntil = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly clock: Sleeper = realSleeper,
  ) {
    this.tokens = burst;
    this.last = clock.now();
  }

  /** 429 응답을 받으면 전체 호출을 잠시 멈춘다 */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + ms);
  }

  get pausedFor(): number {
    return Math.max(0, this.pausedUntil - this.clock.now());
  }

  /** cost 단위를 쓸 수 있을 때까지 기다린다. 요청은 들어온 순서대로 처리된다. */
  take(cost = 1): Promise<void> {
    const run = async (): Promise<void> => {
      for (;;) {
        const now = this.clock.now();
        if (now < this.pausedUntil) {
          await this.clock.sleep(this.pausedUntil - now);
          continue;
        }
        this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.ratePerSec);
        this.last = now;
        if (this.tokens >= cost) {
          this.tokens -= cost;
          return;
        }
        await this.clock.sleep(Math.ceil(((cost - this.tokens) / this.ratePerSec) * 1000));
      }
    };
    const p = this.chain.then(run);
    this.chain = p.catch(() => undefined);
    return p;
  }
}
