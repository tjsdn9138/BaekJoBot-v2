import { defineConfig } from 'vitest/config';

// 기획서 3.5절 34번: 모든 테스트를 서버 시간대 UTC와 Asia/Seoul에서 각각 실행해 결과가 같아야 한다.
export default defineConfig({
  test: {
    testTimeout: 60_000,
    projects: [
      {
        test: {
          name: 'tz-utc',
          include: ['test/**/*.test.ts'],
          env: { TZ: 'UTC' },
          testTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'tz-seoul',
          include: ['test/**/*.test.ts'],
          env: { TZ: 'Asia/Seoul' },
          testTimeout: 60_000,
        },
      },
    ],
  },
});
