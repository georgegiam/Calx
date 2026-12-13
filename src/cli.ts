// The `calx` command (started by bin.ts): works out a .calx model and prints it in the terminal.
//
//   calx run model.calx           print every value, table, month and check
//   calx run model.calx --json    the same, as JSON, for other programs
//   calx check model.calx         only problems and checks; exits 1 if any fail
//
// `calx model.calx` is short for `calx run model.calx`.

import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { compile, type CompileOutput, type Diagnostic, type ModelResult } from './index.ts'
import { formatCell, formatDay, formatMonth, formatValue } from './format.ts'

const HELP = `Calx: models and lists written as text.

Usage:
  calx run <file.calx> [--json]   work out a model and print the results
  calx check <file.calx>          print only problems and checks
  calx <file.calx>                same as calx run
  calx --help | --version

Exit code: 1 when the model has errors (and, for check, when a check fails).
`

/** Problems as `file:line:column: error: message`, with the line and a marker under it. */
export function formatDiagnostics(file: string, source: string, diagnostics: Diagnostic[]): string {
  const lines = source.split(/\r?\n/)
  return diagnostics
    .map((d) => {
      const text = lines[d.line - 1] ?? ''
      const width = Math.max(1, d.endColumn - d.column)
      const marker = ' '.repeat(Math.max(0, d.column - 1)) + '^'.repeat(width)
      return `${file}:${d.line}:${d.column}: ${d.severity}: ${d.message}\n  ${text}\n  ${marker}`
    })
    .join('\n\n')
}

/** Columns padded to line up: text to the left, numbers to the right. */
function grid(header: string[], rows: string[][], rightAlign: boolean[]): string {
  const widths = header.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)))
  const line = (cells: string[]) =>
    cells
      .map((cell, c) => (rightAlign[c] ? cell.padStart(widths[c]) : cell.padEnd(widths[c])))
      .join('  ')
      .trimEnd()
  return [line(header), widths.map((w) => '─'.repeat(w)).join('  '), ...rows.map(line)].join('\n')
}

const isNumeric = (kind: string) => kind === 'money' || kind === 'number'

/** The checks: ✓ when a check holds everywhere, ✗ with the months or rows it failed in. */
function formatChecks(result: ModelResult): string {
  return result.checks
    .map((check) => {
      if (check.passed) return `✓ ${check.message}`
      const where = check.failedRows.length
        ? 'rows ' + check.failedRows.map((r) => r.label ?? `#${r.row}`).join(', ')
        : check.failedMonths.map(formatMonth).join(', ')
      return `✗ ${check.message}${where ? ` (fails in ${where})` : ''}`
    })
    .join('\n')
}

/** Everything a model works out, as plain text. */
export function formatResult(result: ModelResult): string {
  const parts: string[] = [result.name]
  if (result.workedOutOn) parts.push(`Worked out on ${formatDay(result.workedOutOn)}`)

  const values = (title: string, list: ModelResult['inputs']) => {
    if (!list.length) return
    const rows = list.map((v) => [v.name, formatValue(v.value, v.unit).text])
    parts.push(`${title}\n${grid(['name', 'value'], rows, [false, true])}`)
  }

  values('Inputs', result.inputs)
  for (const table of result.tables) {
    const header = table.columns.map((c) => c.name)
    const rows = table.rows.map((row) => row.map((v, c) => formatCell(v, table.columns[c].unit).text))
    parts.push(`Table ${table.name}\n${grid(header, rows, table.columns.map((c) => isNumeric(c.unit.kind)))}`)
  }
  values('Summary', result.summary)
  if (result.series.length && result.months.length) {
    const header = ['month', ...result.series.map((s) => s.name)]
    const rows = result.months.map((m, i) => [formatMonth(m), ...result.series.map((s) => formatValue(s.values[i], s.unit).text)])
    parts.push(`Each month\n${grid(header, rows, [false, ...result.series.map((s) => isNumeric(s.unit.kind))])}`)
  }
  if (result.checks.length) parts.push(`Checks\n${formatChecks(result)}`)
  return parts.join('\n\n')
}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  return pkg.version
}

/** Runs the command; returns the exit code. Output goes through `out` and `err` so tests can catch it. */
export function main(argv: string[], out = (s: string) => console.log(s), err = (s: string) => console.error(s)): number {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    })
  } catch (e) {
    err(`${(e as Error).message}\n\n${HELP}`)
    return 1
  }
  const { values, positionals } = parsed
  if (values.version) return out(version()), 0
  if (values.help || positionals.length === 0) return out(HELP), 0

  let [command, file] = positionals
  if (command !== 'run' && command !== 'check') [command, file] = ['run', command]
  if (!file) {
    err(`Say which file to ${command}: calx ${command} model.calx`)
    return 1
  }

  let source: string
  try {
    source = readFileSync(file, 'utf8')
  } catch {
    err(`Can't read ${file}.`)
    return 1
  }

  const output: CompileOutput = compile(source)
  const hasErrors = output.diagnostics.some((d) => d.severity === 'error')

  if (values.json) {
    out(JSON.stringify(output, null, 2))
    return hasErrors ? 1 : 0
  }
  if (output.diagnostics.length) err(formatDiagnostics(file, source, output.diagnostics) + '\n')
  if (!output.result) return 1

  if (command === 'check') {
    const failed = output.result.checks.filter((c) => !c.passed).length
    if (output.result.checks.length) out(formatChecks(output.result))
    out(hasErrors || failed ? `\n${failed} of ${output.result.checks.length} checks failed.` : '\nNo problems.')
    return hasErrors || failed ? 1 : 0
  }
  out(formatResult(output.result))
  return hasErrors ? 1 : 0
}
