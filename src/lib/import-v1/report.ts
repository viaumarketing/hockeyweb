// What an import did: rows per table with timings, and warnings grouped by kind (each with a
// count and a few examples), so a 20,000-row import still ends with a summary a person can read.

export interface ImportStep {
  table: string;
  /** rows read from V1 */
  read: number;
  /** rows written to V2 */
  written: number;
  ms: number;
  note?: string;
}

export interface ImportWarning {
  code: string;
  message: string;
  count: number;
  examples: string[];
}

const MAX_EXAMPLES = 5;

export class ImportReport {
  readonly steps: ImportStep[] = [];
  private warns = new Map<string, ImportWarning>();
  /** Where progress lines go (the CLI prints them; tests keep quiet). */
  log: (line: string) => void;

  constructor(log: (line: string) => void = () => {}) {
    this.log = log;
  }

  /**
   * Record a warning. Warnings with the same code are counted together: the first message stays,
   * and up to five examples are kept.
   */
  warn(code: string, message: string, example?: string | number | null): void {
    const w = this.warns.get(code);
    if (w) {
      w.count++;
      if (example != null && w.examples.length < MAX_EXAMPLES) w.examples.push(String(example));
      return;
    }
    this.warns.set(code, { code, message, count: 1, examples: example != null ? [String(example)] : [] });
  }

  get warnings(): ImportWarning[] {
    return [...this.warns.values()];
  }

  warningCount(code: string): number {
    return this.warns.get(code)?.count ?? 0;
  }

  /** Time a step and record its counts. */
  async step(table: string, read: number, fn: () => Promise<number | { written: number; note?: string }>): Promise<number> {
    const t0 = performance.now();
    const r = await fn();
    const written = typeof r === 'number' ? r : r.written;
    const note = typeof r === 'number' ? undefined : r.note;
    const ms = Math.round(performance.now() - t0);
    this.steps.push({ table, read, written, ms, note });
    const skipped = read > written ? `  (${read - written} not imported)` : '';
    this.log(`  ${table.padEnd(24, ' ')} ${String(written).padStart(7, ' ')}  ${fmtMs(ms).padStart(7, ' ')}${skipped}${note ? `  ${note}` : ''}`);
    return written;
  }

  written(table: string): number {
    return this.steps.filter(s => s.table === table).reduce((n, s) => n + s.written, 0);
  }

  /** The closing summary: totals and warnings. */
  summary(): string {
    const lines: string[] = [];
    const total = this.steps.reduce((n, s) => n + s.written, 0);
    const ms = this.steps.reduce((n, s) => n + s.ms, 0);
    lines.push(`${total.toLocaleString('en-CA')} rows in ${this.steps.length} tables (${fmtMs(ms)}).`);
    const ws = this.warnings;
    if (!ws.length) {
      lines.push('No warnings.');
      return lines.join('\n');
    }
    lines.push('', `Warnings (${ws.reduce((n, w) => n + w.count, 0)}):`);
    for (const w of ws) {
      lines.push(`  - ${w.message}${w.count > 1 ? ` (${w.count} times)` : ''}`);
      if (w.examples.length) lines.push(`      e.g. ${w.examples.join('; ')}${w.count > w.examples.length ? '; …' : ''}`);
    }
    return lines.join('\n');
  }

  toJSON() {
    return { steps: this.steps, warnings: this.warnings };
  }
}

export function fmtMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
