// 명령어 정의 (기획서 4.6절·부록 A). 관리자 명령어는 기본 권한으로 일반 회원에게 숨기고,
// 실행할 때 관리자 역할을 다시 확인한다.

import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type SlashCommandStringOption,
} from 'discord.js';

const dateOpt = (o: SlashCommandStringOption, desc: string): SlashCommandStringOption =>
  o.setName('날짜').setDescription(desc).setAutocomplete(true);

const RESULT_CHOICES = [
  { name: '성공', value: 'SUCCESS' },
  { name: '실패', value: 'FAIL' },
  { name: '면제', value: 'EXEMPT' },
] as const;

const KIND_CHOICES = [
  { name: '면제', value: 'EXEMPT' },
  { name: '난이도 완화', value: 'LOWER_LEVEL' },
] as const;

export const MEMBER_COMMANDS = [
  new SlashCommandBuilder().setName('등록').setDescription('백준(solved.ac) 핸들로 스터디에 등록해요'),

  new SlashCommandBuilder()
    .setName('정보')
    .setDescription('회원 정보와 이번 시즌 요약')
    .addUserOption((o) => o.setName('유저').setDescription('조회할 회원 (기본: 나)')),

  new SlashCommandBuilder()
    .setName('스트릭')
    .setDescription('그날 조건에 맞는 문제를 풀었는지 (본인·오늘이면 바로 다시 확인해요)')
    .addUserOption((o) => o.setName('유저').setDescription('조회할 회원 (기본: 나)'))
    .addStringOption((o) => dateOpt(o, '날짜 (기본: 오늘). 예: 2026-04-16, 4/16, 어제')),

  new SlashCommandBuilder()
    .setName('기록')
    .setDescription('한 주의 스트릭 기록과 벌금')
    .addUserOption((o) => o.setName('유저').setDescription('조회할 회원 (기본: 나)'))
    .addStringOption((o) => dateOpt(o, '이 날짜가 속한 주 (기본: 이번 주)')),

  new SlashCommandBuilder()
    .setName('벌금')
    .setDescription('벌금 조회 (나 / 전체 주간 / 시즌 누적)')
    .addStringOption((o) =>
      o
        .setName('범위')
        .setDescription('기본: 나')
        .addChoices(
          { name: '나', value: 'me' },
          { name: '전체 (주간)', value: 'week' },
          { name: '전체 (시즌 누적)', value: 'season' },
        ),
    )
    .addStringOption((o) => dateOpt(o, '이 날짜가 속한 주·시즌 (기본: 이번 주)')),

  new SlashCommandBuilder()
    .setName('알림설정')
    .setDescription('그날 아직 인정받지 못했을 때 받을 리마인드 DM 시각')
    .addStringOption((o) =>
      o
        .setName('시각')
        .setDescription('HH:mm (한국 시간, 예: 22:00) 또는 끄기')
        .setRequired(true)
        .setMaxLength(10),
    ),

  new SlashCommandBuilder().setName('풀이제한').setDescription('지금 내 최소 난이도 (나만 보기)'),
];

export const ADMIN_COMMAND = new SlashCommandBuilder()
  .setName('관리')
  .setDescription('스터디 관리 (관리자 전용)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommandGroup((g) =>
    g
      .setName('시즌')
      .setDescription('시즌 기간·벌금 없는 기간')
      .addSubcommand((s) =>
        s
          .setName('생성')
          .setDescription('새 시즌을 만들어요 (풀이 제한 표는 기본값으로 시작)')
          .addStringOption((o) =>
            o.setName('이름').setDescription('예: 2027 겨울').setRequired(true).setMaxLength(50),
          )
          .addStringOption((o) => o.setName('시작일').setDescription('예: 2027-01-05').setRequired(true))
          .addStringOption((o) => o.setName('종료일').setDescription('예: 2027-02-28').setRequired(true))
          .addStringOption((o) =>
            o.setName('벌금없는기간끝').setDescription('이 날까지 실패해도 벌금 없음 (선택)'),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('수정')
          .setDescription('시즌 정보를 바꿔요')
          .addIntegerOption((o) =>
            o.setName('시즌').setDescription('시즌 번호 (/관리 시즌 조회)').setRequired(true),
          )
          .addStringOption((o) => o.setName('이름').setDescription('새 이름').setMaxLength(50))
          .addStringOption((o) => o.setName('시작일').setDescription('새 시작일'))
          .addStringOption((o) => o.setName('종료일').setDescription('새 종료일'))
          .addStringOption((o) => o.setName('벌금없는기간끝').setDescription('새 날짜, 또는 없음')),
      )
      .addSubcommand((s) => s.setName('조회').setDescription('시즌 목록')),
  )
  .addSubcommandGroup((g) =>
    g
      .setName('면제')
      .setDescription('전체 면제 기간·개인 면제·난이도 완화')
      .addSubcommand((s) =>
        s
          .setName('등록')
          .setDescription('면제를 바로 등록해요 (유저를 비우면 전체, 예: 시험기간)')
          .addStringOption((o) => o.setName('시작일').setDescription('예: 2026-12-14').setRequired(true))
          .addStringOption((o) => o.setName('종료일').setDescription('예: 2026-12-20').setRequired(true))
          .addStringOption((o) =>
            o
              .setName('종류')
              .setDescription('면제 / 난이도 완화')
              .setRequired(true)
              .addChoices(...KIND_CHOICES),
          )
          .addStringOption((o) =>
            o.setName('사유').setDescription('예: 시험기간').setRequired(true).setMaxLength(100),
          )
          .addUserOption((o) => o.setName('유저').setDescription('대상 회원 (비우면 전체)'))
          .addStringOption((o) => o.setName('완화난이도').setDescription('난이도 완화일 때, 예: 브론즈 1')),
      )
      .addSubcommand((s) =>
        s
          .setName('목록')
          .setDescription('등록한 면제 목록')
          .addStringOption((o) =>
            o
              .setName('상태')
              .setDescription('기본: 적용 중')
              .addChoices(
                { name: '적용 중', value: 'APPROVED' },
                { name: '취소', value: 'CANCELED' },
                { name: '전체', value: 'ALL' },
              ),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('취소')
          .setDescription('면제를 취소해요 (이미 확정된 날짜는 그대로)')
          .addIntegerOption((o) => o.setName('번호').setDescription('번호').setRequired(true)),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('보정')
      .setDescription('회원·날짜의 결과를 직접 바꿔요 (보류 결정 포함)')
      .addStringOption((o) =>
        o
          .setName('결과')
          .setDescription('바꿀 결과')
          .setRequired(true)
          .addChoices(...RESULT_CHOICES),
      )
      .addStringOption((o) =>
        o.setName('사유').setDescription('사유 (필수)').setRequired(true).setMaxLength(200),
      )
      .addUserOption((o) => o.setName('유저').setDescription('대상 회원'))
      .addStringOption((o) => dateOpt(o, '날짜 (기본: 오늘 스터디 날짜)'))
      .addBooleanOption((o) => o.setName('전체').setDescription('그날 의무가 있는 회원 전체')),
  )
  .addSubcommandGroup((g) =>
    g
      .setName('회원')
      .setDescription('핸들 변경·퇴출·복귀')
      .addSubcommand((s) =>
        s
          .setName('핸들변경')
          .setDescription('회원의 solved.ac 핸들을 바꿔요')
          .addUserOption((o) => o.setName('유저').setDescription('대상 회원').setRequired(true))
          .addStringOption((o) =>
            o.setName('새핸들').setDescription('새 핸들').setRequired(true).setMaxLength(64),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('퇴출')
          .setDescription('퇴출 (다음 날짜부터 의무 제외)')
          .addUserOption((o) => o.setName('유저').setDescription('대상 회원').setRequired(true))
          .addStringOption((o) =>
            o.setName('사유').setDescription('사유').setRequired(true).setMaxLength(200),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('영구퇴출')
          .setDescription('영구 퇴출 (디스코드 계정·핸들 재등록 차단)')
          .addUserOption((o) => o.setName('유저').setDescription('대상 회원').setRequired(true))
          .addStringOption((o) =>
            o.setName('사유').setDescription('사유').setRequired(true).setMaxLength(200),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('복귀')
          .setDescription('탈퇴·퇴출 회원을 복귀시켜요 (다음 날짜부터 의무)')
          .addUserOption((o) => o.setName('유저').setDescription('대상 회원').setRequired(true)),
      )
      .addSubcommand((s) =>
        s
          .setName('목록')
          .setDescription('회원 목록')
          .addStringOption((o) =>
            o
              .setName('상태')
              .setDescription('기본: 활동')
              .addChoices(
                { name: '활동', value: 'ACTIVE' },
                { name: '탈퇴', value: 'LEFT' },
                { name: '퇴출', value: 'KICKED' },
                { name: '영구 퇴출', value: 'BANNED' },
                { name: '전체', value: 'ALL' },
              ),
          ),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('동기화')
      .setDescription('solved.ac 확인을 바로 요청해요 (유저를 비우면 전체)')
      .addUserOption((o) => o.setName('유저').setDescription('대상 회원')),
  )
  .addSubcommand((s) =>
    s
      .setName('내보내기')
      .setDescription('주차별 벌금을 CSV 파일로 받아요')
      .addIntegerOption((o) => o.setName('시즌').setDescription('시즌 번호 (기본: 현재 시즌)'))
      .addStringOption((o) => o.setName('시작일').setDescription('기간으로 받을 때 시작일'))
      .addStringOption((o) => o.setName('종료일').setDescription('기간으로 받을 때 종료일')),
  );

export function allCommandsJson(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return [...MEMBER_COMMANDS.map((c) => c.toJSON()), ADMIN_COMMAND.toJSON()];
}
