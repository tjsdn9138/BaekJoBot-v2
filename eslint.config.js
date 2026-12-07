// 날짜·시간 계산은 src/domain/time.ts 한 곳에서만 한다 (기획서 3.4절, CLAUDE.md).
// 그 밖의 코드에서 지역 시간대에 의존하는 Date API와 문자열 파싱을 금지한다.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const TIME_MESSAGE = '날짜·시간 계산은 src/domain/time.ts의 함수를 사용하세요.';
const LOCAL_DATE_PROPS = [
  'getHours',
  'getMinutes',
  'getSeconds',
  'getDay',
  'getDate',
  'getMonth',
  'getFullYear',
  'getTimezoneOffset',
  'setHours',
  'setMinutes',
  'setSeconds',
  'setDate',
  'setMonth',
  'setFullYear',
  'toLocaleDateString',
  'toLocaleTimeString',
];

export default defineConfig(
  { ignores: ['dist/**', 'dist-check/**', 'drizzle/**', 'node_modules/**', 'data/**', 'coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      'no-restricted-properties': [
        'error',
        ...LOCAL_DATE_PROPS.map((property) => ({ property, message: TIME_MESSAGE })),
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length>0]",
          message: TIME_MESSAGE,
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='parse']",
          message: TIME_MESSAGE,
        },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // 시간 모듈과 시간대 검증 테스트만 예외
    files: ['src/domain/time.ts', 'test/unit/timezone.test.ts'],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-syntax': 'off' },
  },
);
