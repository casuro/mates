// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // Build output, and the route types Expo generates while it runs.
    ignores: ['dist/*', '.expo/*'],
  },
  {
    // The phone's JavaScript engine (Hermes) does not have it, and neither TypeScript nor the tests, which run in Bun, can tell.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[property.name='toSorted']", message: 'The phone has no toSorted. Sort a copy: [...list].sort().' },
      ],
    },
  },
]);
