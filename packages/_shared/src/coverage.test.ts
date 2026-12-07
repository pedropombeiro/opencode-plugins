import { describe, expect, test } from 'bun:test';
import {
  compareCoverage,
  findRegressingFiles,
  formatCoverageSummary,
  formatLineRanges,
  parseLcov,
} from './coverage.ts';

const baseLcov = [
  'TN:',
  'SF:./packages/alpha/src/index.ts',
  'FNF:4',
  'FNH:4',
  'LF:20',
  'LH:19',
  'end_of_record',
  'TN:',
  'SF:packages/beta/src/index.ts',
  'FNF:6',
  'FNH:5',
  'LF:30',
  'LH:27',
  'end_of_record',
].join('\n');

describe('parseLcov', () => {
  test('aggregates total, per-package, and per-file coverage counts', () => {
    const report = parseLcov(baseLcov);

    expect(report.lines).toEqual({ hit: 46, found: 50, pct: 92 });
    expect(report.functions).toEqual({ hit: 9, found: 10, pct: 90 });
    expect([...report.packages.keys()]).toEqual(['alpha', 'beta']);
    expect(report.packages.get('alpha')).toEqual({
      lines: { hit: 19, found: 20, pct: 95 },
      functions: { hit: 4, found: 4, pct: 100 },
    });
    expect(report.files.get('packages/alpha/src/index.ts')?.lines.pct).toBe(95);
  });

  test('handles empty input and duplicate records for the same file', () => {
    const empty = parseLcov('');

    expect(empty.lines).toEqual({ hit: 0, found: 0, pct: 100 });
    expect(empty.functions).toEqual({ hit: 0, found: 0, pct: 100 });

    const duplicate = parseLcov(
      [
        'SF:src/standalone.ts',
        'FNF:1',
        'FNH:1',
        'LF:2',
        'LH:1',
        'end_of_record',
        'SF:src/standalone.ts',
        'FNF:1',
        'FNH:1',
        'LF:2',
        'LH:2',
        'end_of_record',
      ].join('\n'),
    );

    expect(duplicate.lines).toEqual({ hit: 3, found: 4, pct: 75 });
    expect(duplicate.packages.size).toBe(0);
  });
});

describe('compareCoverage', () => {
  test('passes when line and function coverage stay flat or improve', () => {
    const base = parseLcov(baseLcov);
    const head = parseLcov(
      [
        'SF:packages/alpha/src/index.ts',
        'FNF:4',
        'FNH:4',
        'LF:20',
        'LH:20',
        'end_of_record',
        'SF:packages/beta/src/index.ts',
        'FNF:6',
        'FNH:5',
        'LF:30',
        'LH:27',
        'end_of_record',
      ].join('\n'),
    );
    const comparison = compareCoverage(head, base);

    expect(comparison.regressed).toBe(false);
    expect(comparison.regressions).toEqual([]);
    expect(comparison.lines.delta).toBe(2);
    expect(comparison.functions.delta).toBe(0);
  });

  test('reports regressions when line or function coverage drops', () => {
    const base = parseLcov(baseLcov);
    const head = parseLcov(
      [
        'SF:packages/alpha/src/index.ts',
        'FNF:4',
        'FNH:3',
        'LF:20',
        'LH:18',
        'end_of_record',
        'SF:packages/beta/src/index.ts',
        'FNF:6',
        'FNH:5',
        'LF:30',
        'LH:27',
        'end_of_record',
      ].join('\n'),
    );
    const comparison = compareCoverage(head, base);

    expect(comparison.regressed).toBe(true);
    expect(comparison.lines.regressed).toBe(true);
    expect(comparison.functions.regressed).toBe(true);
    expect(comparison.regressions).toEqual([
      'Line coverage dropped from 92.00% (46/50) to 90.00% (45/50) (-2.00%)',
      'Function coverage dropped from 90.00% (9/10) to 80.00% (8/10) (-10.00%)',
    ]);
  });
});

describe('formatCoverageSummary', () => {
  test('formats standalone and base-compared markdown tables', () => {
    const base = parseLcov(baseLcov);
    const standalone = formatCoverageSummary(base);

    expect(standalone).toContain('| Lines | 46 | 50 | 92.00% |');
    expect(standalone).toContain('| `alpha` | 100.00% (4/4) | 95.00% (19/20) |');

    const head = parseLcov(
      [
        ...baseLcov.split('\n'),
        'SF:packages/gamma/src/index.ts',
        'FNF:2',
        'FNH:2',
        'LF:10',
        'LH:10',
        'end_of_record',
      ].join('\n'),
    );
    const compared = formatCoverageSummary(head, base);

    expect(compared).toContain('| Lines | 92.00% (46/50) | 93.33% (56/60) | +1.33% | Pass |');
    expect(compared).toContain('| `gamma` | 100.00% (2/2) | 100.00% (10/10) |');

    const removedPkg = formatCoverageSummary(
      parseLcov(
        [
          'SF:packages/alpha/src/index.ts',
          'FNF:4',
          'FNH:4',
          'LF:20',
          'LH:19',
          'end_of_record',
        ].join('\n'),
      ),
      base,
    );

    expect(removedPkg).toContain('| `beta` | - | - |');
    expect(removedPkg).not.toContain('### Regressing files');
  });

  test('lists regressing files with uncovered line ranges when coverage drops', () => {
    const base = parseLcov(baseLcov);
    const head = parseLcov(
      [
        'SF:packages/alpha/src/index.ts',
        'FNF:5',
        'FNH:4',
        'DA:10,2',
        'DA:11,0',
        'DA:12,0',
        'DA:15,0',
        'LF:21',
        'LH:18',
        'end_of_record',
        'SF:packages/beta/src/index.ts',
        'FNF:6',
        'FNH:5',
        'LF:30',
        'LH:27',
        'end_of_record',
        'SF:packages/gamma/src/new.ts',
        'FNF:2',
        'FNH:1',
        'DA:4,0',
        'LF:10',
        'LH:8',
        'end_of_record',
      ].join('\n'),
    );

    const summary = formatCoverageSummary(head, base);

    expect(summary).toContain('### Regressing files');
    expect(summary).toContain('| File | Functions | Lines | Uncovered lines |');
    expect(summary).not.toContain('Uncovered functions');
    expect(summary).toContain(
      '| `packages/alpha/src/index.ts` | 100.00% (4/4) -> 80.00% (4/5) (-20.00%) | 95.00% (19/20) -> 85.71% (18/21) (-9.29%) | 11-12, 15 |',
    );
    expect(summary).toContain(
      '| `packages/gamma/src/new.ts` | new: 50.00% (1/2) | new: 80.00% (8/10) | 4 |',
    );
    expect(summary).not.toContain('`packages/beta/src/index.ts`');
  });

  test('includes uncovered function names when FN/FNDA records are present', () => {
    const base = parseLcov(baseLcov);
    const head = parseLcov(
      [
        'SF:packages/alpha/src/index.ts',
        'FN:10,alphaCovered',
        'FN:20,alphaMissed',
        'FNDA:1,alphaCovered',
        'FNDA:0,alphaMissed',
        'FNDA:0,anonymousFallback',
        'FNF:5',
        'FNH:3',
        'DA:20,0',
        'LF:20',
        'LH:19',
        'end_of_record',
        'SF:packages/beta/src/index.ts',
        'FNF:6',
        'FNH:5',
        'DA:8,0',
        'LF:30',
        'LH:26',
        'end_of_record',
      ].join('\n'),
    );

    const summary = formatCoverageSummary(head, base);

    expect(summary).toContain(
      '| File | Functions | Lines | Uncovered lines | Uncovered functions |',
    );
    expect(summary).toContain(
      '| `packages/alpha/src/index.ts` | 100.00% (4/4) -> 60.00% (3/5) (-40.00%) | 95.00% (19/20) -> 95.00% (19/20) (0.00%) | 20 | `alphaMissed (L20)`, `anonymousFallback` |',
    );
    expect(summary).toContain(
      '| `packages/beta/src/index.ts` | 83.33% (5/6) -> 83.33% (5/6) (0.00%) | 90.00% (27/30) -> 86.67% (26/30) (-3.33%) | 8 | - |',
    );
  });
});

describe('lcov line and function details', () => {
  test('merges DA, FN, and FNDA records across duplicate records and ignores malformed lines', () => {
    const report = parseLcov(
      [
        'SF:packages/alpha/src/merge.ts',
        'FN:10,coveredAcrossRecords',
        'FN:25,neverHit',
        'FN:bad,ignored',
        'FN:30,',
        'FN:no-comma',
        'FNDA:0,coveredAcrossRecords',
        'FNDA:0,neverHit',
        'FNDA:bad,ignored',
        'FNDA:0,',
        'FNDA:no-comma',
        'DA:10,0',
        'DA:11,0',
        'DA:bad,0',
        'DA:no-comma',
        'FNF:2',
        'FNH:0',
        'LF:2',
        'LH:0',
        'end_of_record',
        'SF:packages/alpha/src/merge.ts',
        'FN:10,coveredAcrossRecords',
        'FNDA:3,coveredAcrossRecords',
        'DA:10,2',
        'DA:12,0',
        'FNF:0',
        'FNH:1',
        'LF:1',
        'LH:1',
        'end_of_record',
      ].join('\n'),
    );

    const file = report.files.get('packages/alpha/src/merge.ts');

    expect(file?.uncoveredLines).toEqual([11, 12]);
    expect(file?.uncoveredFunctions).toEqual(['neverHit (L25)']);
  });

  test('formats line ranges compactly and truncates long lists', () => {
    expect(formatLineRanges([])).toBe('-');
    expect(formatLineRanges([5])).toBe('5');
    expect(formatLineRanges([1, 2, 3, 7, 9, 10])).toBe('1-3, 7, 9-10');
    expect(formatLineRanges([1, 3, 5, 7], 2)).toBe('1, 3, +2 more');
  });

  test('finds regressing files and excludes improving new files', () => {
    const base = parseLcov(baseLcov);
    const head = parseLcov(
      [
        ...baseLcov.split('\n'),
        'SF:packages/gamma/src/well-tested.ts',
        'FNF:2',
        'FNH:2',
        'LF:10',
        'LH:10',
        'end_of_record',
      ].join('\n'),
    );

    expect(findRegressingFiles(head, base)).toEqual([]);
  });
});
