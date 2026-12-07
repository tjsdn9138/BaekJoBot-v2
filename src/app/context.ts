import type { Config } from '../config/env.js';
import type { Db } from '../infra/db/client.js';
import type { Logger } from '../infra/logger.js';

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** 봇과 작업 루프가 함께 쓰는 실행 환경 */
export interface AppContext {
  db: Db;
  config: Config;
  log: Logger;
  clock: Clock;
}
