// The `calx` command (started by bin.ts): works out a .calx model and prints it in the terminal.
//
//   calx run model.calx           print every value, table, month and check
//   calx run model.calx --json    the same, as JSON, for other programs
//   calx check model.calx         only problems and checks; exits 1 if any fail
//   calx import data.csv          a CSV file (or `-` for pasted cells on stdin) as a table
//
// `calx model.calx` is short for `calx run model.calx`.

import { readFileSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { parseArgs } from 'node:util'
import { compile, type CompileOutput, type Diagnostic, type ModelResult } from './index.ts'
import { formatCell, formatDay, formatMonth, formatValue, numberFormatFor } from './format.ts'
import { addTableToModel, tableFromDelimited, type ImportDiagnostic, type ImportOptions } from './import.ts'

const HELP = `Calx: models and lists written as text.

Usage:
  calx run <file.calx> [--json]   work out a model and print the results
  calx check <file.calx>          print only problems and checks
  calx <file.calx>                same as calx run
  calx import <file.csv | -> [--table name] [--into file.calx]
              [--delimiter comma|tab|semicolon] [--dates dmy|mdy]
                                  turn CSV, or cells copied from Excel (- reads
                                  them from stdin), into a table: printed, or
                                  added to the end of a model with --into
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

const DELIMITERS: Record<string, ImportOptions['delimiter']> = { comma: ',', tab: '\t', semicolon: ';' }

/** Import problems as `data.csv:4: warning: message`. */
function formatImportDiagnostics(file: string, diagnostics: ImportDiagnostic[]): string {
  return diagnostics
    .map((d) => `${file}${d.inputLine ? `:${d.inputLine}` : ''}: ${d.severity}: ${d.message}`)
    .join('\n')
}

/** `calx import`: returns the exit code. */
function runImport(
  file: string | undefined,
  values: { table?: string; into?: string; delimiter?: string; dates?: string },
  out: (s: string) => void,
  err: (s: string) => void,
): number {
  if (!file) {
    err('Say which file to import: calx import data.csv (or - to read pasted cells).')
    return 1
  }
  const name = values.table ?? (file === '-' ? undefined : basename(file, extname(file)))
  if (!name) {
    err('Say what to call the table: calx import - --table expenses')
    return 1
  }
  const delimiter = values.delimiter === undefined ? undefined : DELIMITERS[values.delimiter]
  if (values.delimiter !== undefined && !delimiter) {
    err('--delimiter is one of comma, tab or semicolon.')
    return 1
  }
  if (values.dates !== undefined && values.dates !== 'dmy' && values.dates !== 'mdy') {
    err('--dates is dmy (day first, 16/03/2027) or mdy (month first, 03/16/2027).')
    return 1
  }

  let text: string
  try {
    text = readFileSync(file === '-' ? 0 : file, 'utf8')
  } catch {
    err(`Can't read ${file}.`)
    return 1
  }

  const result = tableFromDelimited(text, { name, delimiter, dates: values.dates as ImportOptions['dates'] })
  const label = file === '-' ? 'stdin' : file
  if (result.diagnostics.length) err(formatImportDiagnostics(label, result.diagnostics) + '\n')
  if (!result.source) return 1
  const hasErrors = result.diagnostics.some((d) => d.severity === 'error')

  if (!values.into) {
    out(result.source.trimEnd())
    return hasErrors ? 1 : 0
  }

  let model: string
  try {
    model = readFileSync(values.into, 'utf8')
  } catch {
    err(`Can't read ${values.into}.`)
    return 1
  }
  // The model must still work with the table added, or it is left as it was.
  const combined = addTableToModel(model, result.source)
  const problems = compile(combined).diagnostics.filter((d) => d.severity === 'error')
  if (problems.length) {
    err(formatDiagnostics(values.into, combined, problems))
    err(`\n${values.into} was not changed. Fix the problems above, or import without --into to see the table.`)
    return 1
  }
  writeFileSync(values.into, combined)
  out(`Added table ${result.name} (${result.rows} ${result.rows === 1 ? 'row' : 'rows'}) to ${values.into}.`)
  return 0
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

  // Number formats from the `format:` section (`2 decimals`, `percent`, …).
  const formats = result.formats
  const values = (title: string, list: ModelResult['inputs']) => {
    if (!list.length) return
    const rows = list.map((v) => [v.name, formatValue(v.value, v.unit, numberFormatFor(formats, v.name)).text])
    parts.push(`${title}\n${grid(['name', 'value'], rows, [false, true])}`)
  }

  values('Inputs', result.inputs)
  for (const table of result.tables) {
    const header = table.columns.map((c) => c.name)
    const rows = table.rows.map((row, r) =>
      row.map((v, c) => formatCell(v, table.columns[c].unit, numberFormatFor(formats, table.name, table.columns[c].name, r)).text),
    )
    parts.push(`Table ${table.name}\n${grid(header, rows, table.columns.map((c) => isNumeric(c.unit.kind)))}`)
  }
  values('Summary', result.summary)
  if (result.series.length && result.months.length) {
    const header = ['month', ...result.series.map((s) => s.name)]
    const rows = result.months.map((m, i) => [
      formatMonth(m),
      ...result.series.map((s) => formatValue(s.values[i], s.unit, numberFormatFor(formats, s.name, undefined, i)).text),
    ])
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
      options: {
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        table: { type: 'string' },
        into: { type: 'string' },
        delimiter: { type: 'string' },
        dates: { type: 'string' },
      },
    })
  } catch (e) {
    err(`${(e as Error).message}\n\n${HELP}`)
    return 1
  }
  const { values, positionals } = parsed
  if (values.version) return out(version()), 0
  if (values.help || positionals.length === 0) return out(HELP), 0

  let [command, file] = positionals
  if (command === 'import') return runImport(file, values, out, err)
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
