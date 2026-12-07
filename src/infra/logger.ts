// 구조화 로그 (pino). 오류는 관리자 채널 알림으로도 남긴다 (app/alerts.ts).

import { pino, type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: ['token', 'clientSecret', '*.token', '*.clientSecret', 'headers["x-client-secret"]'],
  });
}

export function silentLogger(): Logger {
  return pino({ level: 'silent' });
}
