import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';
import prettierPlugin from 'eslint-plugin-prettier';
import unicornPlugin from 'eslint-plugin-unicorn';
import importX from 'eslint-plugin-import-x';
import { paddingLineAfterSinglelineIfReturn } from './eslint/padding-line-after-singleline-if-return.js';

const noNegatedTernarySelectors = [
  {
    selector: 'ConditionalExpression[test.type="UnaryExpression"][test.operator="!"]',
    message: 'Avoid negated ternary conditions; flip the condition and swap the branches.',
  },
  {
    selector: 'ConditionalExpression[test.type="BinaryExpression"][test.operator=/^!==?$/]',
    message: 'Avoid negated ternary conditions; flip the condition and swap the branches.',
  },
];

// RPC and tool schemas live as object literals keyed `input`/`output`. One
// without `properties` admits any object (or, with additionalProperties,
// only an empty one) and hides the real payload shape, which is how a bare
// `output: { type: 'object' }` shipped on the session-finder search method.
// Schemas with a `title` are exempt: forgekeeper maps titled schemas onto TS
// types through FromSchema's deserialize option. An intentional empty
// payload declares `properties: {}` explicitly.
const schemaShapeSelectors = ['input', 'output'].map((key) => ({
  selector: `ObjectExpression > Property[key.name = '${key}'] > ObjectExpression:not(:has(Property[key.name = 'properties'])):not(:has(Property[key.name = 'title']))`,
  message: `The ${key} schema must declare its properties; write the real fields, or properties: {} for an intentional empty payload.`,
}));

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...tseslint.configs.stylistic,
  {
    // A single shared tsconfig keeps type-aware linting in one TypeScript program
    // across all workspace packages (avoiding 12 separate programs exhausting heap)
    // and adds DOM libs needed by SolidJS JSX types in gui.tsx files.
    files: ['packages/*/src/**/*.{ts,tsx}'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  prettierConfig,
  {
    plugins: {
      '@stylistic': stylistic,
      'import-x': importX,
      local: {
        rules: {
          'padding-line-after-singleline-if-return': paddingLineAfterSinglelineIfReturn,
        },
      },
      prettier: prettierPlugin,
      unicorn: unicornPlugin,
    },
    rules: {
      'prettier/prettier': 'error',
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: 'multiline-block-like', next: '*' },
        { blankLine: 'always', prev: ['const', 'let', 'var'], next: '*' },
        { blankLine: 'any', prev: ['const', 'let', 'var'], next: ['const', 'let', 'var'] },
      ],
      'local/padding-line-after-singleline-if-return': 'error',
      'import-x/no-duplicates': ['error', { 'prefer-inline': true }],
      'no-console': 'error',
      // Type aliases are required for assignability to Record<string, unknown> / JSON storage.
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions'] }],
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Plugin setup hooks and sync implementations of async interfaces omit await intentionally.
      '@typescript-eslint/require-await': 'off',
      // Plain object interfaces (actions, hosts) pass methods without class `this` binding.
      '@typescript-eslint/unbound-method': 'off',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-lonely-if': 'error',
      'no-nested-ternary': 'error',
      'no-unneeded-ternary': 'error',
      'no-useless-return': 'error',
      'object-shorthand': 'error',
      'prefer-template': 'error',
      'unicorn/prefer-switch': ['error', { emptyDefaultCase: 'no-default-case' }],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'bun',
              importNames: ['$'],
              message: "Use exec from packages/_shared/ instead of Bun's $.",
            },
            {
              name: '@opencode/plugin',
              allowTypeImports: true,
              message: 'Import @opencode/plugin with import type only.',
            },
            {
              name: '@opencode/plugin/tui',
              allowTypeImports: true,
              message: 'Import @opencode/plugin/tui with import type only.',
            },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Bun',
          property: '$',
          message: 'Use exec from packages/_shared/ instead of Bun.$.',
        },
      ],
      'no-restricted-syntax': ['error', ...noNegatedTernarySelectors],
    },
  },
  {
    // Scoped to package sources: build configs use `output:` for non-schema
    // objects, such as vite's rollup output options. Test fixtures stub the
    // rpc and tool maps with inline objects that are not contracts, so test
    // files stay exempt.
    files: ['packages/*/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...noNegatedTernarySelectors, ...schemaShapeSelectors],
    },
  },
  {
    // Runtime import cycles make Bun's module evaluation order depend on which
    // module loads first, so a single-file test can fail with a TDZ error the
    // full suite masks. The `typescript` preset teaches the plugin the `.ts`
    // extensions, its parser, and its resolver; the rule's default
    // `includeTypes: false` keeps erased type imports from counting as edges.
    files: ['packages/*/src/**/*.{ts,tsx}'],
    ...importX.flatConfigs.typescript,
    rules: {
      ...importX.flatConfigs.typescript.rules,
      'import-x/no-cycle': 'error',
    },
  },
  {
    // bun-types types `expect(p).rejects.*` as non-thenable and asymmetric matchers
    // (`expect.stringContaining`, `expect.any`, etc.) as `any`.
    files: ['**/*.test.{ts,tsx}', '**/testing.ts', '**/*-harness.ts', '**/*.fixture.ts'],
    rules: {
      '@typescript-eslint/await-thenable': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  {
    // The GUI plugin folder ships as-is: `plugin.toml` plus CommonJS the host
    // loads directly, including the generated `pill.js` bundle.
    ignores: ['**/dist/**', 'node_modules/**', 'packages/*/gui/**'],
  },
);
