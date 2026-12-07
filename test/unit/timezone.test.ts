// 3.5절 34번: 테스트는 TZ=UTC와 TZ=Asia/Seoul 두 번 실행된다 (vitest.config.ts).
// 이 파일은 시간대 설정이 실제로 적용되었는지 확인한다.
import { describe, expect, it } from 'vitest';

describe('서버 시간대', () => {
  it('설정한 TZ가 적용되어 있다', () => {
    const offset = new Date(0).getTimezoneOffset();
    if (process.env.TZ === 'UTC') expect(offset).toBe(0);
    else if (process.env.TZ === 'Asia/Seoul') expect(offset).toBe(-540);
    else throw new Error(`예상하지 못한 TZ: ${process.env.TZ}`);
  });
});
