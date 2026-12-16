import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['.aws-sam/**', 'node_modules/**', 'dist/**', '.artifact/**']
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.vitest
      }
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_' }]
    }
  }
];
