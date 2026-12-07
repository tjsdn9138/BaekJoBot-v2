# 백조봇 v2 — 컨테이너 1개 (Node 24 + SQLite 파일 DB)

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    DATABASE_PATH=/app/data/baekjo.db \
    BACKUP_DIR=/app/data/backups
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY drizzle ./drizzle
COPY assets ./assets
# ./data를 그대로 연결해 쓰므로 root로 실행한다. 일반 사용자로 바꾸면, 서버에서 Docker가 만든
# data 폴더(root 소유)에 DB를 쓰지 못해 봇이 켜지지 않는다.
RUN mkdir -p /app/data
VOLUME ["/app/data"]
CMD ["node", "dist/index.js"]
