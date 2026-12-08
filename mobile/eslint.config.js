// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    rules: {
      // SDK 58의 eslint-config-expo가 켠 React Compiler 규칙(react-hooks v7). 기존 코드에 걸리는 곳이 많아
      // 업그레이드와 따로 고치려고 경고로 둔다.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/use-memo': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      // `export *`로 내보낸 enum(expo-notifications의 AndroidImportance)을 따라가지 못한다. 이름 확인은 tsc가 한다.
      'import/namespace': 'off',
    },
  },
]);
