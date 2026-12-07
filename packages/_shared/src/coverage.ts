export interface MetricCounts {
  hit: number;
  found: number;
  pct: number;
}

export interface CoverageEntry {
  lines: MetricCounts;
  functions: MetricCounts;
}

export interface FileCoverageEntry extends CoverageEntry {
  uncoveredLines: number[];
  uncoveredFunctions: string[];
}

export interface CoverageReport extends CoverageEntry {
  packages: Map<string, CoverageEntry>;
  files: Map<string, FileCoverageEntry>;
}

export interface FileRegression {
  file: string;
  base?: FileCoverageEntry;
  head: FileCoverageEntry;
  functionsDelta?: number;
  linesDelta?: number;
}

export interface MetricComparison {
  base: MetricCounts;
  head: MetricCounts;
  delta: number;
  regressed: boolean;
}

export interface CoverageComparison {
  lines: MetricComparison;
  functions: MetricComparison;
  regressed: boolean;
  regressions: string[];
}

function toPct(hit: number, found: number): number {
  if (found === 0) return 100;

  return Number(((hit / found) * 100).toFixed(2));
}

function createCounts(hit = 0, found = 0): MetricCounts {
  return { hit, found, pct: toPct(hit, found) };
}

function addEntry(target: CoverageEntry, source: CoverageEntry): CoverageEntry {
  const linesHit = target.lines.hit + source.lines.hit;
  const linesFound = target.lines.found + source.lines.found;
  const funcsHit = target.functions.hit + source.functions.hit;
  const funcsFound = target.functions.found + source.functions.found;

  return {
    lines: createCounts(linesHit, linesFound),
    functions: createCounts(funcsHit, funcsFound),
  };
}

function packageNameForPath(filePath: string): string | undefined {
  const normalized = filePath.replace(/^\.\//, '');
  const match = /^packages\/([^/]+)\//.exec(normalized);

  return match ? match[1] : undefined;
}

interface FileAccumulator {
  entry: CoverageEntry;
  lineHits: Map<number, number>;
  functionLines: Map<string, number>;
  functionHits: Map<string, number>;
}

function finalizeFileEntry(acc: FileAccumulator): FileCoverageEntry {
  const uncoveredLines = [...acc.lineHits.entries()]
    .filter(([, hits]) => hits === 0)
    .map(([line]) => line)
    .sort((left, right) => left - right);

  const uncoveredFunctions = [...acc.functionHits.entries()]
    .filter(([, hits]) => hits === 0)
    .map(([name]) => {
      const line = acc.functionLines.get(name);

      return line === undefined ? name : `${name} (L${line})`;
    })
    .sort((left, right) => left.localeCompare(right));

  return {
    lines: acc.entry.lines,
    functions: acc.entry.functions,
    uncoveredLines,
    uncoveredFunctions,
  };
}

function mergeNumberMap(target: Map<number, number>, source: Map<number, number>): void {
  for (const [key, hits] of source.entries()) {
    target.set(key, (target.get(key) ?? 0) + hits);
  }
}

function mergeFunctionMaps(
  target: FileAccumulator,
  functionLines: Map<string, number>,
  functionHits: Map<string, number>,
): void {
  for (const [name, line] of functionLines.entries()) {
    target.functionLines.set(name, line);
  }

  for (const [name, hits] of functionHits.entries()) {
    target.functionHits.set(name, (target.functionHits.get(name) ?? 0) + hits);
  }
}

export function parseLcov(content: string): CoverageReport {
  const fileAccumulators = new Map<string, FileAccumulator>();
  const packages = new Map<string, CoverageEntry>();
  let total: CoverageEntry = {
    lines: createCounts(),
    functions: createCounts(),
  };

  let currentFile: string | undefined;
  let fnf = 0;
  let fnh = 0;
  let lf = 0;
  let lh = 0;
  let lineHits = new Map<number, number>();
  let functionLines = new Map<string, number>();
  let functionHits = new Map<string, number>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (line === 'end_of_record') {
      if (currentFile) {
        const entry: CoverageEntry = {
          lines: createCounts(lh, lf),
          functions: createCounts(fnh, fnf),
        };
        const previous = fileAccumulators.get(currentFile);

        if (previous) {
          previous.entry = addEntry(previous.entry, entry);
          mergeNumberMap(previous.lineHits, lineHits);
          mergeFunctionMaps(previous, functionLines, functionHits);
        } else {
          fileAccumulators.set(currentFile, {
            entry,
            lineHits,
            functionLines,
            functionHits,
          });
        }

        total = addEntry(total, entry);
        const pkg = packageNameForPath(currentFile);

        if (pkg) {
          const existingPkg = packages.get(pkg);

          packages.set(pkg, existingPkg ? addEntry(existingPkg, entry) : entry);
        }
      }

      currentFile = undefined;
      fnf = 0;
      fnh = 0;
      lf = 0;
      lh = 0;
      lineHits = new Map();
      functionLines = new Map();
      functionHits = new Map();
      continue;
    }

    const separator = line.indexOf(':');

    if (separator === -1) continue;
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);

    switch (key) {
      case 'SF':
        currentFile = value.replace(/^\.\//, '');
        break;
      case 'FNF':
        fnf = Number.parseInt(value, 10) || 0;
        break;
      case 'FNH':
        fnh = Number.parseInt(value, 10) || 0;
        break;
      case 'LF':
        lf = Number.parseInt(value, 10) || 0;
        break;
      case 'LH':
        lh = Number.parseInt(value, 10) || 0;
        break;
      case 'DA': {
        const comma = value.indexOf(',');

        if (comma === -1) break;
        const lineNumber = Number.parseInt(value.slice(0, comma), 10);
        const hits = Number.parseInt(value.slice(comma + 1), 10);

        if (Number.isNaN(lineNumber) || Number.isNaN(hits)) break;
        lineHits.set(lineNumber, (lineHits.get(lineNumber) ?? 0) + hits);
        break;
      }

      case 'FN': {
        const comma = value.indexOf(',');

        if (comma === -1) break;
        const lineNumber = Number.parseInt(value.slice(0, comma), 10);
        const name = value.slice(comma + 1);

        if (Number.isNaN(lineNumber) || name.length === 0) break;
        functionLines.set(name, lineNumber);
        break;
      }

      case 'FNDA': {
        const comma = value.indexOf(',');

        if (comma === -1) break;
        const hits = Number.parseInt(value.slice(0, comma), 10);
        const name = value.slice(comma + 1);

        if (Number.isNaN(hits) || name.length === 0) break;
        functionHits.set(name, (functionHits.get(name) ?? 0) + hits);
        break;
      }
    }
  }

  const sortedPackages = new Map(
    [...packages.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
  const sortedFiles = new Map(
    [...fileAccumulators.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([file, acc]) => [file, finalizeFileEntry(acc)] as const),
  );

  return {
    lines: total.lines,
    functions: total.functions,
    packages: sortedPackages,
    files: sortedFiles,
  };
}

function compareMetric(head: MetricCounts, base: MetricCounts): MetricComparison {
  const delta = Number((head.pct - base.pct).toFixed(2));

  return {
    base,
    head,
    delta,
    regressed: head.pct < base.pct,
  };
}

function formatCounts(counts: MetricCounts): string {
  return `${counts.pct.toFixed(2)}% (${counts.hit}/${counts.found})`;
}

function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta.toFixed(2)}%`;

  return `${delta.toFixed(2)}%`;
}

export function compareCoverage(head: CoverageReport, base: CoverageReport): CoverageComparison {
  const lines = compareMetric(head.lines, base.lines);
  const functions = compareMetric(head.functions, base.functions);
  const regressions: string[] = [];

  if (lines.regressed) {
    regressions.push(
      `Line coverage dropped from ${formatCounts(base.lines)} to ${formatCounts(head.lines)} (${formatDelta(lines.delta)})`,
    );
  }

  if (functions.regressed) {
    regressions.push(
      `Function coverage dropped from ${formatCounts(base.functions)} to ${formatCounts(head.functions)} (${formatDelta(functions.delta)})`,
    );
  }

  return {
    lines,
    functions,
    regressed: regressions.length > 0,
    regressions,
  };
}

const MAX_DISPLAYED_RANGES = 12;

export function formatLineRanges(
  lines: readonly number[],
  maxRanges = MAX_DISPLAYED_RANGES,
): string {
  if (lines.length === 0) return '-';

  const ranges: string[] = [];
  let start = lines[0];
  let end = start;

  for (let index = 1; index < lines.length; index += 1) {
    const current = lines[index];

    if (current === end + 1) {
      end = current;
      continue;
    }

    ranges.push(start === end ? `${start}` : `${start}-${end}`);
    start = current;
    end = current;
  }

  ranges.push(start === end ? `${start}` : `${start}-${end}`);

  if (ranges.length <= maxRanges) return ranges.join(', ');

  const remaining = ranges.length - maxRanges;

  return `${ranges.slice(0, maxRanges).join(', ')}, +${remaining} more`;
}

export function findRegressingFiles(head: CoverageReport, base: CoverageReport): FileRegression[] {
  const regressions: FileRegression[] = [];

  for (const [file, headEntry] of head.files.entries()) {
    const baseEntry = base.files.get(file);

    if (baseEntry) {
      const functionsDelta = Number((headEntry.functions.pct - baseEntry.functions.pct).toFixed(2));
      const linesDelta = Number((headEntry.lines.pct - baseEntry.lines.pct).toFixed(2));
      const headMissedFunctions = headEntry.functions.found - headEntry.functions.hit;
      const baseMissedFunctions = baseEntry.functions.found - baseEntry.functions.hit;
      const headMissedLines = headEntry.lines.found - headEntry.lines.hit;
      const baseMissedLines = baseEntry.lines.found - baseEntry.lines.hit;

      if (
        functionsDelta < 0 ||
        linesDelta < 0 ||
        headMissedFunctions > baseMissedFunctions ||
        headMissedLines > baseMissedLines
      ) {
        regressions.push({
          file,
          base: baseEntry,
          head: headEntry,
          functionsDelta,
          linesDelta,
        });
      }

      continue;
    }

    if (headEntry.functions.pct < base.functions.pct || headEntry.lines.pct < base.lines.pct) {
      regressions.push({ file, head: headEntry });
    }
  }

  return regressions;
}

function formatPackageComparisonCell(head?: MetricCounts, base?: MetricCounts): string {
  if (!head) return '-';
  if (!base) return formatCounts(head);

  const delta = Number((head.pct - base.pct).toFixed(2));

  return `${base.pct.toFixed(2)}% -> ${head.pct.toFixed(2)}% (${formatDelta(delta)})`;
}

function formatFileComparisonCell(head: MetricCounts, base?: MetricCounts, delta?: number): string {
  if (!base || delta === undefined) return `new: ${formatCounts(head)}`;

  return `${formatCounts(base)} -> ${formatCounts(head)} (${formatDelta(delta)})`;
}

function formatUncoveredFunctionsCell(functions: readonly string[]): string {
  if (functions.length === 0) return '-';

  return functions.map((fn) => `\`${fn}\``).join(', ');
}

export function formatCoverageSummary(head: CoverageReport, base?: CoverageReport): string {
  const lines: string[] = ['## Test coverage', ''];

  if (base) {
    const comparison = compareCoverage(head, base);

    lines.push(
      '| Metric | Base | Head | Delta | Status |',
      '| --- | ---: | ---: | ---: | --- |',
      `| Lines | ${formatCounts(base.lines)} | ${formatCounts(head.lines)} | ${formatDelta(comparison.lines.delta)} | ${comparison.lines.regressed ? 'Fail' : 'Pass'} |`,
      `| Functions | ${formatCounts(base.functions)} | ${formatCounts(head.functions)} | ${formatDelta(comparison.functions.delta)} | ${comparison.functions.regressed ? 'Fail' : 'Pass'} |`,
    );

    const packageNames = new Set([...base.packages.keys(), ...head.packages.keys()]);

    if (packageNames.size > 0) {
      lines.push(
        '',
        '| Package | Functions | Lines |',
        '| --- | ---: | ---: |',
        ...[...packageNames].sort().map((pkg) => {
          const headPkg = head.packages.get(pkg);
          const basePkg = base.packages.get(pkg);

          return `| \`${pkg}\` | ${formatPackageComparisonCell(headPkg?.functions, basePkg?.functions)} | ${formatPackageComparisonCell(headPkg?.lines, basePkg?.lines)} |`;
        }),
      );
    }

    if (comparison.regressed) {
      const regressingFiles = findRegressingFiles(head, base);

      if (regressingFiles.length > 0) {
        const hasUncoveredFunctions = regressingFiles.some(
          (item) => item.head.uncoveredFunctions.length > 0,
        );

        lines.push('', '### Regressing files', '');
        if (hasUncoveredFunctions) {
          lines.push(
            '| File | Functions | Lines | Uncovered lines | Uncovered functions |',
            '| --- | ---: | ---: | --- | --- |',
            ...regressingFiles.map((item) => {
              const funcs = formatFileComparisonCell(
                item.head.functions,
                item.base?.functions,
                item.functionsDelta,
              );
              const lineStats = formatFileComparisonCell(
                item.head.lines,
                item.base?.lines,
                item.linesDelta,
              );

              return `| \`${item.file}\` | ${funcs} | ${lineStats} | ${formatLineRanges(item.head.uncoveredLines)} | ${formatUncoveredFunctionsCell(item.head.uncoveredFunctions)} |`;
            }),
          );
        } else {
          lines.push(
            '| File | Functions | Lines | Uncovered lines |',
            '| --- | ---: | ---: | --- |',
            ...regressingFiles.map((item) => {
              const funcs = formatFileComparisonCell(
                item.head.functions,
                item.base?.functions,
                item.functionsDelta,
              );
              const lineStats = formatFileComparisonCell(
                item.head.lines,
                item.base?.lines,
                item.linesDelta,
              );

              return `| \`${item.file}\` | ${funcs} | ${lineStats} | ${formatLineRanges(item.head.uncoveredLines)} |`;
            }),
          );
        }
      }
    }
  } else {
    lines.push(
      '| Metric | Covered | Total | Coverage |',
      '| --- | ---: | ---: | ---: |',
      `| Lines | ${head.lines.hit} | ${head.lines.found} | ${head.lines.pct.toFixed(2)}% |`,
      `| Functions | ${head.functions.hit} | ${head.functions.found} | ${head.functions.pct.toFixed(2)}% |`,
    );

    if (head.packages.size > 0) {
      lines.push(
        '',
        '| Package | Functions | Lines |',
        '| --- | ---: | ---: |',
        ...[...head.packages.entries()].map(
          ([pkg, entry]) =>
            `| \`${pkg}\` | ${formatCounts(entry.functions)} | ${formatCounts(entry.lines)} |`,
        ),
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}
