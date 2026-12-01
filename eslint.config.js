/**
 * Three rules, on purpose: no `any`, no unused symbols, no duplicate imports.
 * A rule only a reader enforces is a convention; this makes it a gate. Add
 * rules when somebody is prepared to fix what they find.
 */
import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      // Installed third-party packages.
      '**/node_modules/**',
      // Generated and SHA-pinned worked-example fixtures.
      'templates/example-*/**',
      // Immutable test fixture packages and SHA-pinned historical controls.
      'tests/fixtures/**',
    ],
  },
  {
    files: [
      '*.{ts,js,mjs,cjs}',
      'src/**/*.{ts,js,mjs,cjs}',
      'scripts/**/*.{ts,js,mjs,cjs}',
      'tests/**/*.{ts,js,mjs,cjs}',
    ],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
      'no-duplicate-imports': 'error',
    },
  },
];
