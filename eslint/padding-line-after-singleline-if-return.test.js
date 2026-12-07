import { describe, expect, test } from 'bun:test';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { paddingLineAfterSinglelineIfReturn } from './padding-line-after-singleline-if-return.js';

const RULE_ID = 'local/padding-line-after-singleline-if-return';

function createConfig() {
  return [
    {
      files: ['**/*.ts'],
      languageOptions: {
        parser: tseslint.parser,
      },
      plugins: {
        local: {
          rules: {
            'padding-line-after-singleline-if-return': paddingLineAfterSinglelineIfReturn,
          },
        },
      },
      rules: {
        [RULE_ID]: 'error',
      },
    },
  ];
}

function lint(code) {
  const linter = new Linter({ configType: 'flat' });

  return linter.verify(code, createConfig(), { filename: 'test.ts' });
}

function fix(code) {
  const linter = new Linter({ configType: 'flat' });

  return linter.verifyAndFix(code, createConfig(), { filename: 'test.ts' });
}

describe('padding-line-after-singleline-if-return', () => {
  test('allows a blank line after a single-line if return', () => {
    const code = ['function f(a: boolean) {', '  if (!a) return;', '', '  return 1;', '}'].join(
      '\n',
    );

    expect(lint(code)).toHaveLength(0);
  });

  test('allows consecutive single-line if return guards without blank lines between them', () => {
    const code = [
      'function f(a: boolean, b: boolean) {',
      '  if (!a) return 0;',
      '  if (!b) return 1;',
      '',
      '  return 2;',
      '}',
    ].join('\n');

    expect(lint(code)).toHaveLength(0);
  });

  test('allows single-line if return as the last statement in a block', () => {
    const code = ['function f(a: boolean) {', '  if (!a) return;', '}'].join('\n');

    expect(lint(code)).toHaveLength(0);
  });

  test('ignores single-line if statements that do not return', () => {
    const code = [
      'function f(a: boolean) {',
      '  if (!a) throw new Error("nope");',
      '  return 1;',
      '}',
    ].join('\n');

    expect(lint(code)).toHaveLength(0);
  });

  test('ignores multi-line block if statements (handled by stylistic rule)', () => {
    const code = [
      'function f(a: boolean) {',
      '  if (!a) {',
      '    return;',
      '  }',
      '  return 1;',
      '}',
    ].join('\n');

    expect(lint(code)).toHaveLength(0);
  });

  test('reports and fixes missing blank line after a single-line if return', () => {
    const code = ['function f(a: boolean) {', '  if (!a) return;', '  return 1;', '}'].join('\n');

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.messages).toHaveLength(0);
    expect(result.output).toBe(
      ['function f(a: boolean) {', '  if (!a) return;', '', '  return 1;', '}'].join('\n'),
    );
  });

  test('reports and fixes after the last guard in a group of consecutive guards', () => {
    const code = [
      'function f(a: boolean, b: boolean) {',
      '  if (!a) return 0;',
      '  if (!b) return 1;',
      '  const x = 2;',
      '  return x;',
      '}',
    ].join('\n');

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.messages).toHaveLength(0);
    expect(result.output).toBe(
      [
        'function f(a: boolean, b: boolean) {',
        '  if (!a) return 0;',
        '  if (!b) return 1;',
        '',
        '  const x = 2;',
        '  return x;',
        '}',
      ].join('\n'),
    );
  });

  test('reports and fixes single-line braced if return', () => {
    const code = ['function f(a: boolean) {', '  if (!a) { return; }', '  return 1;', '}'].join(
      '\n',
    );

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.output).toBe(
      ['function f(a: boolean) {', '  if (!a) { return; }', '', '  return 1;', '}'].join('\n'),
    );
  });

  test('reports and fixes multi-line braceless if return', () => {
    const code = [
      'function f(a: boolean, b: boolean) {',
      '  if (a && b)',
      '    return 0;',
      '  if (a) return 1;',
      '}',
    ].join('\n');

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.output).toBe(
      [
        'function f(a: boolean, b: boolean) {',
        '  if (a && b)',
        '    return 0;',
        '',
        '  if (a) return 1;',
        '}',
      ].join('\n'),
    );
  });

  test('preserves trailing same-line comment when inserting blank line', () => {
    const code = [
      'function f(a: boolean) {',
      '  if (!a) return; // early exit',
      '  // next step',
      '  return 1;',
      '}',
    ].join('\n');

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.output).toBe(
      [
        'function f(a: boolean) {',
        '  if (!a) return; // early exit',
        '',
        '  // next step',
        '  return 1;',
        '}',
      ].join('\n'),
    );
  });

  test('allows a blank line before a leading comment on the next statement', () => {
    const code = [
      'function f(a: boolean) {',
      '  if (!a) return;',
      '',
      '  // next step',
      '  return 1;',
      '}',
    ].join('\n');

    expect(lint(code)).toHaveLength(0);
  });

  test('fixes when next statement is on the same line', () => {
    const code = 'function f(a: boolean) {\n  if (!a) return; const x = 1;\n  return x;\n}';

    const result = fix(code);

    expect(result.fixed).toBe(true);
    expect(result.output).toBe(
      'function f(a: boolean) {\n  if (!a) return;\n\n const x = 1;\n  return x;\n}',
    );
  });

  test('checks statements inside switch cases', () => {
    const switchCode = [
      'function f(x: number, a: boolean) {',
      '  switch (x) {',
      '    case 1:',
      '      if (!a) return;',
      '      return 1;',
      '  }',
      '}',
    ].join('\n');

    const switchResult = fix(switchCode);

    expect(switchResult.fixed).toBe(true);
    expect(switchResult.output).toBe(
      [
        'function f(x: number, a: boolean) {',
        '  switch (x) {',
        '    case 1:',
        '      if (!a) return;',
        '',
        '      return 1;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  test('ignores single-line braced if whose body is not a return', () => {
    const code = [
      'function f(a: boolean) {',
      '  if (!a) { console.log(a); }',
      '  return 1;',
      '}',
    ].join('\n');

    expect(lint(code)).toHaveLength(0);
  });
});
