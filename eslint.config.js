import globals from 'globals';

export default [
  {
    files: ['src/**/*.js', 'scripts/**/*.mjs', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node }
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-self-assign': 'error',
      'no-redeclare': 'error'
    }
  },
  {
    files: ['src/importantWeb/*.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.browser } }
  }
];
