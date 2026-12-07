import { defineConfig } from 'drizzle-kit';

// 마이그레이션 파일(drizzle/)은 저장소에 커밋하고 삭제하지 않는다.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/infra/db/schema.ts',
  out: './drizzle',
});
