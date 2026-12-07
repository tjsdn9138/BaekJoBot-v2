# 백조봇 v2

백조(백준 조지기) 스터디용 디스코드 봇입니다. 회원마다 자기 티어에 맞는 백준 문제를 매일 풀었는지 확인하고, 매일 아침 결과를 공지합니다. 주마다 실패한 날 수에 따라 벌금을 계산해 공지하고, 누적 벌금을 조회할 수 있습니다.

- 기준 문서: `백조봇_v2_기획서.docx`, 확정한 결정은 [`docs/spec/decisions.md`](docs/spec/decisions.md), 규칙은 [`docs/spec/rules.md`](docs/spec/rules.md)에 있습니다.
- 풀이 정보는 **solved.ac API v4**로 가져옵니다. v1이 쓰던 v3는 2026-11-17에 지원이 끝났습니다.

## 기능

| 구분 | 내용 |
|---|---|
| 회원 명령어 | `/등록` `/정보` `/스트릭` `/기록` `/벌금` `/알림설정` `/풀이제한` |
| 관리자 명령어 | `/관리 시즌·면제·보정·회원·동기화·내보내기` (일반 회원에게는 보이지 않음) |
| 자동 작업 | 풀이 동기화, 매일 06:10쯤 전날 결과 확정·공지(보류가 풀리면 그 공지를 고침), 매주 월요일 주간 정산 공지, 티어 역할 변경, 리마인드 DM, 서버 탈퇴 감지, DB 백업(04:00) |

판정 방식 요약:

- 스터디 날짜는 **한국 시간 06:00 ~ 다음 날 05:59**입니다.
- solved.ac 활동 피드에 기록된 **풀이 시각**으로 날짜를 정합니다. 그래서 06시 직전·직후 풀이나 봇이 꺼져 있던 동안의 풀이도 제 날짜로 들어갑니다.
- 최소 난이도는 **문제를 푼 시점의 티어**로 정합니다(2026.03.26 개정 풀이 제한 표). **백준 문제만** 인정합니다.
- 벌금은 한 주 실패 N일에 대해 `1,000 × 2^min(4, N)`원입니다. 납부·미납·경고·퇴출 판단은 운영진이 직접 합니다.

## 준비물

### 1. 디스코드 봇 만들기

1. <https://discord.com/developers/applications> → **New Application**
2. **Bot** 탭에서 **Reset Token**을 눌러 토큰을 복사합니다 → `DISCORD_TOKEN`
3. 같은 탭의 **Privileged Gateway Intents**에서 **SERVER MEMBERS INTENT**를 켭니다 (서버 탈퇴 감지용)
4. **General Information**의 Application ID → `DISCORD_APP_ID`
5. **OAuth2 → URL Generator**에서 scopes `bot`, `applications.commands`를 고르고, 권한 `View Channels`, `Send Messages`, `Embed Links`, `Attach Files`, `Manage Roles`를 골라 나온 주소로 스터디 서버에 초대합니다.
6. 서버 설정 → 역할에서 **봇 역할을 티어 역할들보다 위로** 올립니다 (그래야 티어 역할을 바꿀 수 있어요).
7. 디스코드 설정 → 고급 → 개발자 모드를 켜고, 서버·채널·역할을 우클릭해 ID를 복사합니다.
   - `GUILD_ID` 서버, `NOTICE_CHANNEL_ID` 공지 채널, `ADMIN_CHANNEL_ID` 관리자 채널, `ADMIN_ROLE_ID` 관리자 역할
   - `TIER_ROLE_IDS`: 브론즈, 실버, 골드, 플래티넘, 다이아몬드, 루비, 마스터 역할 ID 7개를 쉼표로 구분 (티어 역할을 안 쓰면 비워 두세요)
8. 봇이 처음 켜질 때 `/정보`에 쓰는 티어 아이콘 32개(`assets/tier/`)를 이 봇의 **앱 이모지**로 자동으로 올립니다. 서버 이모지 칸은 쓰지 않으며, Developer Portal의 **Emojis** 탭에서 확인할 수 있어요.
9. `/관리` 명령어는 기본적으로 "서버 관리" 권한이 있는 사람에게만 보입니다. 관리자 역할에 보이게 하려면 서버 설정 → 연동 → 봇 → `/관리`에서 관리자 역할을 허용하세요. 실행할 때는 `ADMIN_ROLE_ID` 역할 또는 관리자 권한을 다시 확인합니다.

### 2. solved.ac 앱 등록

1. <https://backstage.solved.ac/developer/apps>에서 solved.ac 계정으로 로그인하고 앱을 만듭니다 (개발자 약관 동의).
2. 발급된 클라이언트 ID와 시크릿 → `SOLVEDAC_CLIENT_ID`, `SOLVEDAC_CLIENT_SECRET`
3. 시크릿은 다른 사람이 볼 수 있는 곳에 두면 안 됩니다. 유출이 의심되면 콘솔에서 바로 폐기하세요.
4. 처음 한 번 실제 응답을 확인합니다 (호출 6회 이하):

   ```bash
   npm run api:check -- <본인 핸들>
   ```

### 3. 환경변수

`.env.example`을 `.env`로 복사해 값을 채웁니다. `.env`는 비밀값이 들어가므로 공유하거나 커밋하지 마세요.

## 실행

### Docker (권장)

서버에 Docker와 Docker Compose만 있으면 됩니다. DB는 `./data/baekjo.db` 파일 하나입니다.

```bash
# 이 폴더를 서버에 올린 뒤
cp .env.example .env        # 값 채우기
docker compose up -d --build
docker compose logs -f      # 로그 보기
```

업데이트는 새 코드로 바꾼 뒤 `docker compose up -d --build`를 실행합니다. 되돌릴 수 있게 버전 태그를 붙여 두려면 `BOT_VERSION=2.0.1 docker compose up -d --build`처럼 실행하고, 문제가 생기면 이전 태그로 `BOT_VERSION=2.0.0 docker compose up -d`를 실행합니다.

### Docker 없이 (Node.js 24)

```bash
npm ci
npm run build
npm start                  # 또는 pm2 start dist/index.js --name baekjo
```

## 처음 운영 시작하기

1. 봇을 켜면 서버에 명령어가 등록됩니다.
2. 관리자가 시즌을 만듭니다. 시즌이 있어야 판정·벌금이 시작돼요.
   `/관리 시즌 생성 이름:2027 겨울 시작일:2027-01-05 종료일:2027-02-28 벌금없는기간끝:2027-01-11`
3. (선택) 주간 정산 공지에 계좌를 표시하려면 `src/config/study-rules.ts`의 `PAYMENT_ACCOUNT`를 고치고 다시 배포하세요.
4. 회원들이 `/등록`으로 solved.ac 핸들을 등록합니다. 다음 날부터 의무입니다.
5. 시험기간 같은 전체 면제: `/관리 면제 등록 시작일:12/14 종료일:12/20 종류:면제 사유:시험기간`

## 운영

| 상황 | 방법 |
|---|---|
| 결과를 바로잡기, 보류 결정 | `/관리 보정 결과:성공 사유:... 유저:@회원 날짜:4/16` (날짜를 비우면 오늘 스터디 날짜). 정산된 주면 벌금도 다시 계산됩니다 |
| 개인 면제·난이도 완화 | `/관리 면제 등록 유저:@회원 ...` (회원이 직접 신청하는 기능은 없어요) |
| 규칙 바꾸기 (풀이 제한 표, 벌금, 납부 계좌, 언레이티드 기준) | `src/config/study-rules.ts`를 고치고 다시 배포 (`docker compose up -d --build`). 규칙 설명 문서 `docs/spec/rules.md`도 함께 고쳐 주세요 |
| 회원 핸들이 바뀜 | `/관리 회원 핸들변경` |
| 퇴출 | `/관리 회원 퇴출` (다음 날부터 의무 제외). 재등록까지 막으려면 `영구퇴출` |
| 납부 관리 | `/관리 내보내기`로 주차별 벌금 CSV를 받아 엑셀에서 관리 |
| solved.ac 바로 다시 확인 | `/관리 동기화` (비우면 전체) |

관리자 채널로 오는 알림: 보류(07:00), 보류 24시간 초과, 확정 후 늦게 발견된 풀이, 서버 탈퇴·재입장, 핸들 확인 필요, solved.ac 호출 제한·인증 오류, 공지 전송 실패.

### 백업과 복구

- 매일 04:00에 `data/backups/baekjo-YYYY-MM-DD.db`를 만들고 30일치를 보관합니다.
- 서버가 통째로 사라질 때를 대비해 `data/backups`를 주기적으로 서버 밖(내 PC, 클라우드 드라이브 등)에 복사해 두세요.
- 복구: 봇을 멈추고 → 백업 파일을 `data/baekjo.db`로 복사하고 → `data/baekjo.db-wal`, `data/baekjo.db-shm`이 있으면 지운 뒤 → 봇을 다시 켭니다. 꺼져 있던 동안의 풀이는 피드 시각대로 다시 반영됩니다.

### 외부 감시

`HEARTBEAT_URL`에 healthchecks.io 같은 감시 서비스의 주소를 넣으면 1분마다 신호를 보냅니다. 감시 서비스에서 "10분 동안 신호가 없으면 알림"으로 설정하면 봇이 죽었을 때 운영진에게 알림이 갑니다.

## 개발

```bash
npm run check      # 타입 검사 + 린트 + 전체 테스트 (UTC와 Asia/Seoul 두 번)
npm run test:fast  # 시뮬레이션을 뺀 테스트
npm run dev        # .env로 로컬 실행 (자동 재시작)
npm run db:generate  # 스키마를 바꾼 뒤 마이그레이션 생성 (drizzle/, 지우지 말 것)
```

- `test/unit`: 날짜·규칙·벌금·분할기
- `test/scenarios`: 기획서 3.5절 경계 사례를 DB·작업 루프까지 묶어 확인
- `test/sim`: 가상 회원 100명 × 14일, solved.ac 오류 10% 주입 시뮬레이션

구조: `src/domain`(순수 규칙) ← `src/app`(DB와 규칙을 묶은 기능) ← `src/worker`(1분 주기 작업 루프), `src/bot`(디스코드 명령어). 외부 접근은 `src/infra`에서만 합니다.
