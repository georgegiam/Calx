// Turns CSV text, or cells copied from Excel (separated by tabs), into a
// `table name(columns):` block with one `row(…)` per line (issue #1).
//
// This is a one-off conversion, not part of the language (v2 decision 7): the
// result is ordinary Calx source to paste into a model or add with
// `calx import --into`.
//
// Each cell is read as the Calx value it looks like: money, numbers,
// percentages, dates, yes/no, text (quoted) and empty cells as `blank`. When a
// column's cells don't agree, the table is still produced and the checker's
// usual messages point at the odd cells.

import { analyse } from './checker.ts'
import { dateText, dayNumber, KEYWORDS, monthNumber, tokenize } from './lexer.ts'
import { parse, RESERVED_WORDS } from './parser.ts'
import type { Diagnostic } from './types.ts'

export interface ImportOptions {
  /** The table's name. Cleaned up to follow the name rules, like the headings. */
  name: string
  /** What separates cells. Left out, it is worked out from the heading line. */
  delimiter?: ',' | '\t' | ';'
  /**
   * How to read dates like `03/04/2027`: day first (`dmy`) or month first
   * (`mdy`). Left out, each column is worked out from its dates, and day first
   * is assumed when they could be either.
   */
  dates?: 'dmy' | 'mdy'
}

/** A problem found while importing. Positions are in `source`. */
export interface ImportDiagnostic extends Diagnostic {
  /** The line of the imported text the problem is on (1 is the heading line). */
  inputLine?: number
  /** The column (as named in `source`) the problem is in. */
  field?: string
}

export interface ImportResult {
  /** The `table name(columns):` block and its rows, ending with a newline. Empty when there was nothing to import. */
  source: string
  name: string
  columns: string[]
  /** How many rows the table has. */
  rows: number
  diagnostics: ImportDiagnostic[]
}

// ─── Splitting the text into records ────────────────────────────────────────

interface InputRecord {
  cells: string[]
  /** The line of the input the record starts on. */
  line: number
}

/** The separator the heading line uses most: tab, then comma, then semicolon on a tie. */
function detectDelimiter(text: string): ',' | '\t' | ';' {
  const counts = { '\t': 0, ',': 0, ';': 0 }
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '\n') break
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts]++
  }
  if (counts['\t'] >= counts[','] && counts['\t'] >= counts[';'] && counts['\t'] > 0) return '\t'
  if (counts[';'] > counts[',']) return ';'
  return ','
}

/** CSV as Excel writes it: `"…"` around a cell that holds the separator, quotes (doubled) or line breaks. */
function splitRecords(text: string, delimiter: string): InputRecord[] {
  const records: InputRecord[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let start = 1

  const endCell = () => {
    cells.push(cell)
    cell = ''
  }
  const endRecord = () => {
    endCell()
    // Blank lines (no text in any cell) are skipped.
    if (cells.some((c) => c.trim() !== '')) records.push({ cells, line: start })
    cells = []
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') {
        quoted = false
      } else {
        if (ch === '\n') line++
        cell += ch
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true
      cell = ''
    } else if (ch === delimiter) {
      endCell()
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      endRecord()
      line++
      start = line
    } else {
      cell += ch
    }
  }
  endRecord()
  return records
}

// ─── Names ──────────────────────────────────────────────────────────────────

/** Words that can't be names: the language's own words, in any case. */
export function isReservedName(name: string): boolean {
  const lower = name.toLowerCase()
  return RESERVED_WORDS.has(lower) || KEYWORDS.has(lower as never)
}

/**
 * A heading as a Calx name: `Budget source` → `budget_source`. Returns
 * undefined when nothing usable is left.
 */
function cleanName(raw: string): string | undefined {
  let name = raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // accents: `Café` → `cafe`
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replaceAll('%', ' percent ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (name === '') return undefined
  if (/^\d/.test(name)) name = `col_${name}`
  return name
}

// ─── Reading cells ──────────────────────────────────────────────────────────

/** What a cell looks like before its column is taken into account. */
type Reading =
  | { kind: 'blank' }
  | { kind: 'bool'; value: boolean }
  | { kind: 'money'; literal: string }
  | { kind: 'number'; literal: string }
  | { kind: 'date'; days: number }
  /** `03/04/2027`: which part is the day depends on the column. */
  | { kind: 'slash date'; first: number; second: number; year: number }
  /** `code` marks digits with leading zeros, like `00123`: an ID, so its column is text. */
  | { kind: 'text'; text: string; code?: boolean }

/** Kinds as the checker sees them, for deciding what a column holds. */
type ColumnKind = 'money' | 'number' | 'date' | 'bool' | 'text'

const kindOf = (r: Reading): ColumnKind | undefined =>
  r.kind === 'blank' ? undefined : r.kind === 'slash date' ? 'date' : r.kind

/** `1,500` or `1500`, with optional decimals; also `.5`. Not codes like `007`. */
const PLAIN_NUMBER = /^(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/

/** `1500.5` → `1,500.5`, how Calx writes numbers. Returns undefined for anything else. */
function numberLiteral(written: string): string | undefined {
  if (written === '' || written === '.' || !PLAIN_NUMBER.test(written)) return undefined
  const [whole, decimals] = written.replaceAll(',', '').split('.')
  if (whole.length > 1 && whole.startsWith('0')) return undefined // `007` is a code, not 7
  const grouped = (whole || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return decimals === undefined ? grouped : `${grouped}.${decimals}`
}

const MONEY = /^([+-]?)\s*([£$€])\s*([+-]?)\s*([\d.,]+)$/
const MONEY_AFTER = /^([+-]?)\s*([\d.,]+)\s*([£$€])$/
const PERCENT = /^([+-]?)\s*([\d.,]+)\s*%$/
const NUMBER = /^([+-]?)\s*([\d.,]+)$/
const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const SLASH_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/
const NAMED_DATE = /^(\d{1,2})[ -]([A-Za-z]+)\.?,?[ -](\d{4})$/

function readCell(raw: string): Reading {
  const text = raw.trim()
  if (text === '') return { kind: 'blank' }

  const lower = text.toLowerCase()
  if (lower === 'yes' || lower === 'true') return { kind: 'bool', value: true }
  if (lower === 'no' || lower === 'false') return { kind: 'bool', value: false }

  // Accounting negatives: `(£1,500)`, `(300)`.
  const inBrackets = /^\((.+)\)$/.exec(text)
  const body = inBrackets ? inBrackets[1].trim() : text
  const sign = (s: string) => (inBrackets || s === '-' ? '-' : '')

  let m = MONEY.exec(body)
  if (m && !(m[1] && m[3])) {
    const amount = numberLiteral(m[4])
    if (amount !== undefined) return { kind: 'money', literal: `${sign(m[1] || m[3])}${m[2]}${amount}` }
  }
  m = MONEY_AFTER.exec(body)
  if (m) {
    const amount = numberLiteral(m[2])
    if (amount !== undefined) return { kind: 'money', literal: `${sign(m[1])}${m[3]}${amount}` }
  }
  m = PERCENT.exec(body)
  if (m) {
    const amount = numberLiteral(m[2])
    if (amount !== undefined) return { kind: 'number', literal: `${sign(m[1])}${amount}%` }
  }
  m = NUMBER.exec(body)
  if (m) {
    const amount = numberLiteral(m[2])
    if (amount !== undefined) return { kind: 'number', literal: `${sign(m[1])}${amount}` }
  }

  if (!inBrackets) {
    m = ISO_DATE.exec(text)
    if (m) {
      const days = dayNumber(Number(m[1]), Number(m[2]), Number(m[3]))
      if (days !== undefined) return { kind: 'date', days }
    }
    m = SLASH_DATE.exec(text)
    if (m) return { kind: 'slash date', first: Number(m[1]), second: Number(m[2]), year: Number(m[3]) }
    m = NAMED_DATE.exec(text)
    if (m) {
      const month = monthNumber(m[2])
      const days = month === undefined ? undefined : dayNumber(Number(m[3]), month, Number(m[1]))
      if (days !== undefined) return { kind: 'date', days }
    }
  }
  return /^0\d+$/.test(text) ? { kind: 'text', text, code: true } : { kind: 'text', text }
}

/** `"Hotel"`. Calx text can't hold `"` or line breaks, so those are changed (and reported). */
function textLiteral(text: string): { literal: string; changed: string[] } {
  const changed: string[] = []
  let value = text
  if (value.includes('"')) {
    changed.push('its double quotes `"` are now single quotes `\'`')
    value = value.replaceAll('"', "'")
  }
  if (/[\r\n]/.test(value)) {
    changed.push('its line breaks are now spaces')
    value = value.replace(/\s*[\r\n]+\s*/g, ' ')
  }
  return { literal: `"${value}"`, changed }
}

// ─── The table ──────────────────────────────────────────────────────────────

/** A cell as written in `source`, so problems can be traced back to the input. */
interface Placed {
  line: number
  column: number
  endColumn: number
  inputLine: number
  field: string
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function tableFromDelimited(text: string, options: ImportOptions): ImportResult {
  const diagnostics: ImportDiagnostic[] = []
  const warn = (message: string, at: Partial<ImportDiagnostic> = {}) =>
    diagnostics.push({ line: 1, column: 1, endColumn: 2, severity: 'warning', message, ...at })

  const name = cleanName(options.name) ?? 'imported'
  const tableName = isReservedName(name) ? `${name}_table` : name
  if (tableName !== name || cleanName(options.name) === undefined) {
    warn(`\`${options.name}\` can't be a table name, so the table is called \`${tableName}\`.`)
  }

  const input = text.replace(/^﻿/, '')
  const records = splitRecords(input, options.delimiter ?? detectDelimiter(input))
  const empty = (message: string): ImportResult => ({
    source: '',
    name: tableName,
    columns: [],
    rows: 0,
    diagnostics: [{ line: 1, column: 1, endColumn: 2, severity: 'error', message }],
  })
  if (records.length === 0) return empty('There is nothing to import: the text is empty.')
  if (records.length === 1) return empty('There are no rows to import, only the heading line.')

  // Headings → column names.
  const [heading, ...rows] = records
  const columns: string[] = []
  heading.cells.forEach((raw, i) => {
    let column = cleanName(raw)
    if (column === undefined) {
      column = `column_${i + 1}`
      warn(`Column ${i + 1} has no heading, so it is called \`${column}\`.`, { inputLine: heading.line })
    } else if (isReservedName(column)) {
      column = `${column}_col`
      warn(`\`${raw.trim()}\` is a word Calx uses itself, so the column is called \`${column}\`.`, { inputLine: heading.line })
    }
    if (columns.includes(column)) {
      let n = 2
      while (columns.includes(`${column}_${n}`)) n++
      warn(`There are two columns called \`${column}\`, so the second is called \`${column}_${n}\`.`, { inputLine: heading.line })
      column = `${column}_${n}`
    }
    columns.push(column)
  })

  // Cells, padded or cut to the number of columns.
  const readings = rows.map((record) => {
    const extra = record.cells.slice(columns.length).filter((c) => c.trim() !== '')
    if (extra.length) {
      warn(
        `Line ${record.line} has ${plural(columns.length + extra.length, 'value')} but there are ${plural(columns.length, 'column')}, so the last ${plural(extra.length, 'value')} (${extra.map((c) => `\`${c.trim()}\``).join(', ')}) ${extra.length === 1 ? 'was' : 'were'} left out.`,
        { inputLine: record.line },
      )
    }
    return columns.map((_, c) => readCell(record.cells[c] ?? ''))
  })

  // Each column: how to read `03/04/2027`, and whether it holds text.
  const literals: string[][] = rows.map(() => [])
  const textChanges: { row: number; column: number; changed: string[] }[] = []
  columns.forEach((column, c) => {
    const cells = readings.map((r) => r[c])

    let dayFirst = options.dates !== 'mdy'
    const slashDates = cells.filter((r): r is Extract<Reading, { kind: 'slash date' }> => r.kind === 'slash date')
    if (options.dates === undefined && slashDates.length) {
      const dayFirstSeen = slashDates.some((d) => d.first > 12)
      const monthFirstSeen = slashDates.some((d) => d.second > 12)
      if (monthFirstSeen && !dayFirstSeen) dayFirst = false
      else if (!dayFirstSeen && slashDates.some((d) => d.first !== d.second)) {
        const sample = slashDates.find((d) => d.first !== d.second)!
        const written = `${String(sample.first).padStart(2, '0')}/${String(sample.second).padStart(2, '0')}/${sample.year}`
        warn(
          `The dates in \`${column}\` could be day/month/year or month/day/year. They were read as day first (\`${written}\` is ${dateText(dayNumber(sample.year, sample.second, sample.first)!)}).`,
          { field: column },
        )
      }
    }
    const resolved = cells.map((r): Reading => {
      if (r.kind !== 'slash date') return r
      let [day, month] = dayFirst ? [r.first, r.second] : [r.second, r.first]
      // A date that only works the other way round (`12/25/2027` in a day-first column) is read that way.
      if (month > 12 && day <= 12) [day, month] = [month, day]
      const days = dayNumber(r.year, month, day)
      return days === undefined ? { kind: 'text', text: '' } : { kind: 'date', days }
    })

    // The kind most cells share, as the checker decides it; on a tie, the first.
    const counts = new Map<ColumnKind, number>()
    let majority: ColumnKind | undefined
    for (const r of resolved) {
      const kind = kindOf(r)
      if (kind === undefined) continue
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
      if (majority === undefined || counts.get(kind)! > counts.get(majority)!) majority = kind
    }
    if (resolved.some((r) => r.kind === 'text' && r.code)) majority = 'text'

    resolved.forEach((r, row) => {
      const raw = (rows[row].cells[c] ?? '').trim()
      if (r.kind === 'blank') return (literals[row][c] = 'blank')
      // In a text column every cell is text, so codes like `123` stay as written.
      if (majority === 'text' || r.kind === 'text') {
        const { literal, changed } = textLiteral(raw)
        if (changed.length) textChanges.push({ row, column: c, changed })
        return (literals[row][c] = literal)
      }
      if (r.kind === 'bool') return (literals[row][c] = r.value ? 'yes' : 'no')
      if (r.kind === 'date') return (literals[row][c] = dateText(r.days))
      if (r.kind === 'money' || r.kind === 'number') return (literals[row][c] = r.literal)
    })
  })

  // Write the block, noting where each cell ends up.
  const headLine = `table ${tableName}(${columns.join(', ')}):`
  const lines = [headLine]
  const placed: Placed[][] = []
  literals.forEach((cells, row) => {
    let line = '  row('
    const spans: Placed[] = []
    cells.forEach((literal, c) => {
      if (c > 0) line += ', '
      spans.push({ line: row + 2, column: line.length + 1, endColumn: line.length + literal.length + 1, inputLine: rows[row].line, field: columns[c] })
      line += literal
    })
    lines.push(line + ')')
    placed.push(spans)
  })
  const source = lines.join('\n') + '\n'

  for (const { row, column, changed } of textChanges) {
    const at = placed[row][column]
    warn(`The text in \`${columns[column]}\` on line ${at.inputLine} was changed: ${changed.join(' and ')}.`, { ...at })
  }

  // The checker's own messages for cells that don't fit their column.
  const WRAPPER = 'model "Import"\n\n'
  const wrapperLines = WRAPPER.split('\n').length - 1
  const parsed = parse(WRAPPER + source)
  const found = [...parsed.diagnostics, ...(parsed.program ? analyse(parsed.program).diagnostics : [])]
  for (const d of found) {
    const line = d.line - wrapperLines
    if (line < 1) continue
    const cell = line === 1 ? undefined : placed[line - 2]?.find((p) => d.column < p.endColumn && d.endColumn > p.column)
    diagnostics.push({
      ...d,
      line,
      inputLine: line === 1 ? heading.line : rows[line - 2]?.line,
      ...(cell && { field: cell.field }),
    })
  }

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column)
  return { source, name: tableName, columns, rows: rows.length, diagnostics }
}

/** Sections that must come after every table (language-v2 §2). */
const AFTER_TABLES = new Set(['summary', 'each month', 'checks', 'format'])

/**
 * `model` with `table` (a block from `tableFromDelimited`) added where tables
 * go: before `summary:` and the sections after it, with the comment lines just
 * above that section left with it; at the end when there is none.
 */
export function addTableToModel(model: string, table: string): string {
  const header = tokenize(model).tokens.find((t) => t.kind === 'section' && AFTER_TABLES.has(t.section))
  const block = table.trimEnd() + '\n'
  if (!header) return `${model.trimEnd()}\n\n${block}`

  const lines = model.split('\n')
  let at = header.line - 1
  while (at > 0 && lines[at - 1].trim().startsWith('#')) at--
  const before = lines.slice(0, at).join('\n').trimEnd()
  const after = lines.slice(at).join('\n')
  return `${before}\n\n${block}\n${after}`
}
