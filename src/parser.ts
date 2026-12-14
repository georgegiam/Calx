// Builds a Program from source text (spec docs/language-v1.md §2–§7, and the
// v2 design docs/language-v2-design.md §2–§5 and §8).
//
// Each line is parsed on its own. The first problem on a line ends that line
// and parsing carries on with the next one, so one bad line doesn't hide
// problems on the others. Messages are written for accountants: no
// programmer words like "token" or "unexpected".

import type {
  ArithmeticOp,
  CellLiteral,
  Check,
  CompareOp,
  Definition,
  Expr,
  FormatRule,
  GroupBy,
  NameExpr,
  Program,
  Span,
  TableCell,
  TableColumn,
  TableDef,
  TableRow,
  Timeline,
  YearMonth,
} from './ast.ts'
import { tokenize, type SectionName, type Token } from './lexer.ts'
import { readStyle, type CellStyle, type NumberFormat } from './styles.ts'
import type { Diagnostic } from './types.ts'

export interface ParseOutput {
  /** Present only when there are no errors. */
  program?: Program
  diagnostics: Diagnostic[]
}

const MODEL_MESSAGE = 'A model needs a `model "Name"` line at the top.'
const TIMELINE_MESSAGE = 'The timeline should look like `timeline monthly from 2027-01 to 2028-12`.'
const CHECK_MESSAGE = 'A check needs a message in quotes after it, like `cash > 0 "We must not run out of money"`.'
const PREVIOUS_MESSAGE = '`previous` needs the name of a monthly value first, like `previous(cash, start_cash)`.'
const UNCLOSED_MESSAGE = "There's an opening bracket without a closing one."
const UNOPENED_MESSAGE = "There's a closing bracket without an opening one."
const CHAIN_MESSAGE = 'Compare two values at a time. Use `and`: `cash > 0 and cash < £5,000`.'

const SECTION_ORDER: SectionName[] = ['inputs', 'table', 'summary', 'each month', 'checks', 'format']
const SECTION_ARTICLE: Record<SectionName, string> = {
  inputs: 'an',
  table: 'a',
  summary: 'a',
  'each month': 'an',
  checks: 'a',
  format: 'a',
}
const SECTION_EXAMPLE: Record<DefinitionSection, string> = {
  inputs: 'price = £15',
  table: 'left = budget − spent',
  summary: 'total = SUM(expenses.amount)',
  'each month': 'revenue = price × cups',
}
type DefinitionSection = Exclude<SectionName, 'checks' | 'format'>
const sectionText = (name: SectionName): string => (name === 'table' ? 'table name(…)' : name)

const NO_TIMELINE_MESSAGE =
  '`each month:` needs a timeline. Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.'

/** Words Calx uses itself that arrive from the lexer as names. */
export const RESERVED_WORDS = new Set([
  'previous',
  'month_number',
  'this_month',
  'row_number',
  'blank',
  'yes',
  'no',
  'true',
  'false',
  'table',
  'summary',
  'row',
  'format',
])
const TRUE_WORDS = new Set(['yes', 'true'])
const FALSE_WORDS = new Set(['no', 'false'])

const ARITHMETIC: Partial<Record<Token['kind'], ArithmeticOp>> = {
  plus: 'add',
  minus: 'subtract',
  star: 'multiply',
  slash: 'divide',
}
const COMPARE: Partial<Record<Token['kind'], CompareOp>> = {
  gt: 'gt',
  lt: 'lt',
  ge: 'ge',
  le: 'le',
  eq: 'eq',
  ne: 'ne',
}

/** A problem that ends the current line. */
class LineError extends Error {
  span: Span
  constructor(span: Span, message: string) {
    super(message)
    this.span = span
  }
}

const spanOf = (token: Token): Span => ({ line: token.line, column: token.column, endColumn: token.endColumn })
const join = (from: Span, to: Span): Span => ({ line: from.line, column: from.column, endColumn: to.endColumn })
const lineSpan = (tokens: Token[]): Span => join(spanOf(tokens[0]), spanOf(tokens[tokens.length - 1]))

const isKeyword = (token: Token | undefined, keyword: string): boolean =>
  token?.kind === 'keyword' && token.keyword === keyword

/** The tokens of each non-empty line, without `newline` and `eof`. */
function splitLines(tokens: Token[]): Token[][] {
  const lines: Token[][] = []
  let current: Token[] = []
  for (const token of tokens) {
    if (token.kind === 'newline' || token.kind === 'eof') {
      if (current.length > 0) lines.push(current)
      current = []
    } else {
      current.push(token)
    }
  }
  return lines
}

/** Why a word can't be a value name, or undefined if it can. */
function reservedMessage(token: Token): string | undefined {
  return reservedWordMessage(token.text, token.kind === 'keyword')
}

/** Words the lexer reads as keywords everywhere, for names that don't come from the lexer. */
const KEYWORD_WORDS = new Set(['and', 'or', 'not', 'where', 'model', 'timeline'])

function reservedWordMessage(word: string, isKeywordToken = false): string | undefined {
  const lower = word.toLowerCase()
  if (isKeywordToken || KEYWORD_WORDS.has(lower) || RESERVED_WORDS.has(lower)) {
    return `\`${word}\` is a word Calx uses itself, so it can't be used as a value name.`
  }
  // Function names are not reserved since v2 (design decision 4): a name
  // followed by `(` is the function, anywhere else it is a value.
  return undefined
}

export function parse(source: string): ParseOutput {
  const lexed = tokenize(source)
  const diagnostics: Diagnostic[] = [...lexed.diagnostics]
  // A line the lexer already complained about gets no second message.
  const lexerLines = new Set(lexed.diagnostics.map((d) => d.line))
  const report = (span: Span, message: string): void => {
    if (!lexerLines.has(span.line)) diagnostics.push({ ...span, severity: 'error', message })
  }
  /** Runs `work` for one line, turning a LineError into a diagnostic. */
  const attempt = <T>(work: () => T): T | undefined => {
    try {
      return work()
    } catch (error) {
      if (!(error instanceof LineError)) throw error
      report(error.span, error.message)
      return undefined
    }
  }

  const lines = splitLines(lexed.tokens)
  if (lines.length === 0) {
    report({ line: 1, column: 1, endColumn: 1 }, MODEL_MESSAGE)
    return { diagnostics }
  }

  let index = 0
  let model: { name: string; nameSpan: Span } | undefined
  let timeline: Timeline | undefined

  if (isKeyword(lines[0][0], 'model')) {
    model = attempt(() => parseModelLine(lines[0]))
    index++
  } else {
    report(spanOf(lines[0][0]), MODEL_MESSAGE)
  }

  // The timeline is optional since v2 (design §2): only `each month:` needs it.
  let timelineFailed = false
  const timelineLine = lines[index]
  if (timelineLine !== undefined && isKeyword(timelineLine[0], 'timeline')) {
    timeline = attempt(() => parseTimelineLine(timelineLine))
    timelineFailed = timeline === undefined
    index++
  }

  const inputs: Definition[] = []
  const tables: TableDef[] = []
  const summary: Definition[] = []
  const monthly: Definition[] = []
  const checks: Check[] = []
  const formats: FormatRule[] = []
  const seen = new Set<SectionName>()
  let section: SectionName | undefined
  let table: TableDef | undefined
  const sourceLines = source.split('\n')

  for (const line of lines.slice(index)) {
    const first = line[0]

    if (isKeyword(first, 'model')) {
      report(lineSpan(line), model ? 'There is already a `model` line.' : MODEL_MESSAGE)
      continue
    }
    if (isKeyword(first, 'timeline')) {
      report(lineSpan(line), timeline ? 'There is already a `timeline` line.' : TIMELINE_MESSAGE)
      continue
    }

    if (first.kind === 'section') {
      const name = first.section
      const shown = sectionText(name)
      const later = SECTION_ORDER.slice(SECTION_ORDER.indexOf(name) + 1).find((s) => seen.has(s))
      if (seen.has(name) && name !== 'table') {
        report(spanOf(first), `There is already ${SECTION_ARTICLE[name]} \`${shown}:\` section.`)
      } else if (later !== undefined) {
        report(spanOf(first), `\`${shown}:\` must come before \`${sectionText(later)}:\`.`)
      } else if (line.length > 1 && name !== 'table') {
        report(join(spanOf(line[1]), spanOf(line[line.length - 1])), `Start a new line after \`${shown}:\`.`)
      } else if (name === 'each month' && !timeline && !timelineFailed) {
        report(spanOf(first), NO_TIMELINE_MESSAGE)
      }
      table = undefined
      if (name === 'table' && first.table) {
        const t = first.table
        const nameSpan = { line: first.line, column: t.column, endColumn: t.endColumn }
        const reserved = reservedWordMessage(t.name)
        if (reserved !== undefined) report(nameSpan, reserved)
        const created: TableDef = { kind: 'table', name: t.name, nameSpan, columns: [], rows: [], calculated: [] }
        if (line[1]?.kind === 'eq') {
          // `table by_category = group expenses by category:` (v2 design §5 "Group tables").
          const group = attempt(() => parseGroupHeader(line.slice(1), t.name))
          if (group) {
            created.group = group
            created.columns = [{ name: group.by.name, span: group.by.span }]
            table = created
            tables.push(created)
          }
        } else {
          const columns = attempt(() => parseTableColumns(line.slice(1), created, first))
          // A table whose columns have a problem can't read its rows: skip them.
          if (columns) {
            created.columns = columns
            table = created
            tables.push(created)
          }
        }
      }
      seen.add(name)
      section = name
      continue
    }

    if (first.kind === 'name' && first.text.toLowerCase() === 'table' && line[1]?.kind === 'colon') {
      report(lineSpan(line), `A table needs a name and columns, like ${TABLE_EXAMPLE}.`)
      continue
    }

    if (section === undefined) {
      report(
        lineSpan(line),
        'This line needs to be under a section: `inputs:`, `table name:`, `summary:`, `each month:`, `checks:` or `format:`.',
      )
      continue
    }

    if (section === 'table') {
      if (!table) continue // its first line had a problem, already reported
      const current = table
      if (isRowLine(line)) {
        if (current.group) {
          report(
            lineSpan(line),
            `The rows of \`${current.name}\` come from \`${current.group.table.name}\`, one for each \`${current.group.by.name}\`, so it can't have \`row(…)\` lines. Add rows to \`${current.group.table.name}\` instead.`,
          )
          continue
        }
        attempt(() => current.rows.push(parseTableRow(line, current, sourceLines)))
        continue
      }
      const definition = attempt(() => parseDefinitionLine(line, 'table'))
      if (definition) current.calculated.push(definition)
      continue
    }

    if (section === 'format') {
      const rule = attempt(() => parseFormatLine(line))
      if (rule) formats.push(rule)
      continue
    }

    if (section === 'checks') {
      const check = attempt(() => parseCheckLine(line))
      if (check) checks.push(check)
    } else {
      const sectionName = section
      const definition = attempt(() => parseDefinitionLine(line, sectionName))
      if (!definition) continue
      if (sectionName === 'inputs') inputs.push(definition)
      else if (sectionName === 'summary') summary.push(definition)
      else monthly.push(definition)
    }
  }

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column)
  const hasErrors = diagnostics.some((d) => d.severity === 'error')
  if (hasErrors || !model) return { diagnostics }
  return {
    program: { kind: 'program', ...model, ...(timeline && { timeline }), inputs, tables, summary, monthly, checks, formats },
    diagnostics,
  }
}

const TABLE_EXAMPLE = '`table expenses(date, item, amount):`'

/**
 * The columns after `table name`: `(date, item, amount):` (v2 design §3).
 * `tokens` is the rest of the header line, after the section token.
 */
function parseTableColumns(tokens: Token[], table: TableDef, header: Token): TableColumn[] {
  const [open] = tokens
  if (open === undefined || open.kind === 'colon') {
    throw new LineError(spanOf(open ?? header), `List the table's columns in brackets, like ${TABLE_EXAMPLE}.`)
  }
  if (open.kind !== 'lparen') throw new LineError(spanOf(open), `After the table's name come its columns in brackets, like ${TABLE_EXAMPLE}.`)
  const close = tokens.findIndex((t) => t.kind === 'rparen')
  if (close === -1) throw new LineError(spanOf(tokens.at(-1)!), 'The list of columns is missing its closing bracket `)`.')
  const after = tokens.slice(close + 1)
  if (after[0]?.kind !== 'colon') {
    throw new LineError(spanOf(after[0] ?? tokens[close]), `End the table's first line with \`:\`, like ${TABLE_EXAMPLE}.`)
  }
  if (after.length > 1) throw new LineError(join(spanOf(after[1]), spanOf(after.at(-1)!)), 'Start a new line after `:`.')

  const columns: TableColumn[] = []
  const inside = tokens.slice(1, close)
  if (inside.length === 0) throw new LineError(join(spanOf(open), spanOf(tokens[close])), `A table needs at least one column, like ${TABLE_EXAMPLE}.`)
  for (const whole of splitAtCommas(inside, open)) {
    // `product from products.name`: a linked column (v2 design "Linked columns").
    const fromAt = whole.findIndex((t, i) => i > 0 && t.kind === 'name' && t.text.toLowerCase() === 'from')
    const part = fromAt === -1 ? whole : whole.slice(0, fromAt)
    let link: TableColumn['link']
    if (fromAt !== -1) {
      const [table, dot, column, ...extra] = whole.slice(fromAt + 1)
      if (table?.kind !== 'name' || dot?.kind !== 'dot' || column?.kind !== 'name' || extra.length > 0) {
        const bad = whole.slice(fromAt)
        throw new LineError(
          join(spanOf(bad[0]), spanOf(bad.at(-1)!)),
          `After \`from\` goes a table's column, like \`${part.map((t) => t.text).join(' ')} from products.name\`.`,
        )
      }
      link = {
        table: { kind: 'name', name: table.text, span: spanOf(table) },
        column: { kind: 'name', name: column.text, span: spanOf(column) },
      }
    }
    const span = join(spanOf(part[0]), spanOf(part.at(-1)!))
    const written = part.map((t) => t.text).join(' ')
    if (part.length !== 1 || part[0].kind !== 'name') {
      const suggestion = written.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
      const hint = /^[a-z]/.test(suggestion) ? `, like \`${suggestion}\`` : ''
      throw new LineError(span, `\`${written}\` can't be a column name. Use letters, digits and \`_\`, starting with a letter${hint}.`)
    }
    const reserved = reservedMessage(part[0])
    if (reserved !== undefined) throw new LineError(span, reserved)
    if (columns.some((c) => c.name === written)) {
      throw new LineError(span, `The table \`${table.name}\` already has a column called \`${written}\`.`)
    }
    columns.push({ name: written, span, ...(link && { link }) })
  }
  return columns
}

/**
 * `= group expenses by category:` after `table by_category` (v2 design §5
 * "Group tables"). `group` and `by` are only special here, so they stay
 * usable as names everywhere else.
 */
function parseGroupHeader(tokens: Token[], name: string): GroupBy {
  const example = `\`table ${name} = group expenses by category:\``
  const [eq, group, source, by, column, colon, ...extra] = tokens
  const isWord = (token: Token | undefined, word: string): boolean => token?.kind === 'name' && token.text.toLowerCase() === word
  const fail = (token: Token | undefined, message: string): never => {
    throw new LineError(spanOf(token ?? tokens.at(-1)!), message)
  }
  if (!isWord(group, 'group')) fail(group ?? eq, `After \`=\` goes \`group\`, a table and the column to group by, like ${example}.`)
  if (source?.kind !== 'name') fail(source ?? group, `After \`group\` goes the name of the table whose rows are grouped, like ${example}.`)
  if (!isWord(by, 'by')) fail(by ?? source, `After the table's name goes \`by\` and a column, like ${example}.`)
  if (column?.kind !== 'name') fail(column ?? by, `After \`by\` goes the column to group by, like ${example}.`)
  if (colon?.kind === 'comma') fail(colon, 'A table can be grouped by only one column for now.')
  if (colon?.kind !== 'colon') fail(colon ?? column, `End the table's first line with \`:\`, like ${example}.`)
  if (extra.length > 0) throw new LineError(join(spanOf(extra[0]), spanOf(extra.at(-1)!)), 'Start a new line after `:`.')
  return {
    table: { kind: 'name', name: source!.text, span: spanOf(source!) },
    by: { kind: 'name', name: column!.text, span: spanOf(column!) },
    span: join(spanOf(eq), spanOf(colon!)),
  }
}

/**
 * The tokens between brackets, split at commas. An empty part (`a, , b` or a
 * trailing comma) is an error pointing at the comma.
 */
function splitAtCommas(tokens: Token[], open: Token): Token[][] {
  const parts: Token[][] = [[]]
  let depth = 0
  let lastComma: Token = open
  for (const token of tokens) {
    if (token.kind === 'lparen') depth++
    if (token.kind === 'rparen') depth--
    if (token.kind === 'comma' && depth === 0) {
      if (parts.at(-1)!.length === 0) throw new LineError(spanOf(token), `Something is missing before \`,\`.`)
      parts.push([])
      lastComma = token
    } else {
      parts.at(-1)!.push(token)
    }
  }
  if (parts.at(-1)!.length === 0) throw new LineError(spanOf(lastComma), 'Something is missing after `,`.')
  return parts
}

const isRowLine = (line: Token[]): boolean =>
  line[0].kind === 'name' && line[0].text.toLowerCase() === 'row' && line[1]?.kind === 'lparen'

/**
 * `row("Hotel", 15 Mar 2027, £960)`, or with names:
 * `row(category = "Hotel", amount = £960)` (columns left out are blank).
 */
function parseTableRow(line: Token[], table: TableDef, source: string[]): TableRow {
  const span = lineSpan(line)
  const open = line[1]
  const close = line.at(-1)!
  if (close.kind !== 'rparen') throw new LineError(spanOf(close), 'A row ends with its closing bracket `)`.')
  const inside = line.slice(2, -1)
  const names = table.columns.map((c) => `\`${c.name}\``).join(', ')
  const columnCount = `${table.columns.length} ${table.columns.length === 1 ? 'column' : 'columns'} (${names})`
  if (inside.length === 0) {
    throw new LineError(span, `This row is empty, but the table has ${columnCount}.`)
  }
  const parts = splitAtCommas(inside, open)
  const named = parts.map((part) => part[0].kind === 'name' && part[1]?.kind === 'eq')
  if (named.some((n) => n) && !named.every((n) => n)) {
    const at = parts[named.indexOf(!named[0])]
    throw new LineError(join(spanOf(at[0]), spanOf(at.at(-1)!)), 'Name every value in a row, like `amount = £960`, or none of them.')
  }

  const cell = (tokens: Token[], before: Token): TableCell => {
    const cellSpan = join(spanOf(tokens[0]), spanOf(tokens.at(-1)!))
    const text = source[cellSpan.line - 1].slice(cellSpan.column - 1, cellSpan.endColumn - 1)
    const word = tokens.find((t) => t.kind === 'name' && !CELL_WORDS.has(t.text.toLowerCase()))
    if (word !== undefined) {
      throw new LineError(cellSpan, `Text in a row goes in double quotes: \`"${text}"\`.`)
    }
    const value = cellLiteral(parseExpression(tokens, before))
    if (value === undefined) {
      throw new LineError(
        cellSpan,
        'A row holds plain values, like `£960`, `15 Mar 2027`, `"Hotel"` or `yes`. To work something out, add a calculated column: `name = …`.',
      )
    }
    return { value, text, span: cellSpan }
  }

  if (!named[0]) {
    if (parts.length !== table.columns.length) {
      const values = parts.length === 1 ? '1 value' : `${parts.length} values`
      throw new LineError(span, `This row has ${values} but the table has ${columnCount}. Use \`blank\` for a value you don't have yet.`)
    }
    return { cells: parts.map((part, i) => cell(part, i === 0 ? open : parts[i - 1].at(-1)!)), span }
  }

  const cells: (TableCell | undefined)[] = table.columns.map(() => undefined)
  for (const part of parts) {
    const [name, eq] = part
    const index = table.columns.findIndex((c) => c.name === name.text)
    if (index === -1) throw new LineError(spanOf(name), `The table \`${table.name}\` has no column \`${name.text}\`. Its columns are ${names}.`)
    if (cells[index]) throw new LineError(spanOf(name), `\`${name.text}\` is given twice in this row.`)
    if (part.length === 2) throw new LineError(spanOf(eq), `\`${name.text}\` needs a value after \`=\`.`)
    cells[index] = cell(part.slice(2), eq)
  }
  return {
    cells: cells.map((c) => c ?? { value: { kind: 'blank' }, text: '', span }),
    span,
  }
}

/** Words a row may hold without quotes. */
const CELL_WORDS = new Set(['blank', 'yes', 'no', 'true', 'false'])

/** The value of a row cell, or undefined if it isn't a plain value. */
function cellLiteral(expr: Expr): CellLiteral | undefined {
  switch (expr.kind) {
    case 'number':
      return { kind: 'number', value: expr.value }
    case 'money':
      return { kind: 'money', value: expr.value, currency: expr.currency }
    case 'date':
      return { kind: 'date', value: expr.value }
    case 'text':
      return { kind: 'text', value: expr.value }
    case 'bool':
      return { kind: 'bool', value: expr.value }
    case 'blank':
      return { kind: 'blank' }
    case 'unary': {
      if (expr.op !== 'negate') return undefined
      const inner = cellLiteral(expr.operand)
      if (inner?.kind === 'number' || inner?.kind === 'money') return { ...inner, value: -inner.value }
      return undefined
    }
    default:
      return undefined
  }
}

function parseModelLine(line: Token[]): { name: string; nameSpan: Span } {
  const [, name] = line
  if (line.length !== 2 || name.kind !== 'string') throw new LineError(lineSpan(line), MODEL_MESSAGE)
  return { name: name.value, nameSpan: spanOf(name) }
}

function parseTimelineLine(line: Token[]): Timeline {
  const [, frequency, from, start, to, end] = line
  if (frequency?.kind === 'name' && isKeyword(from, 'from')) {
    throw new LineError(spanOf(frequency), 'Only `monthly` timelines are supported for now.')
  }
  const shapeOk =
    line.length === 6 &&
    isKeyword(frequency, 'monthly') &&
    isKeyword(from, 'from') &&
    start.kind === 'month' &&
    isKeyword(to, 'to') &&
    end.kind === 'month'
  if (!shapeOk) throw new LineError(lineSpan(line), TIMELINE_MESSAGE)

  const startMonth = readMonth(start)
  const endMonth = readMonth(end)
  if (endMonth.year * 12 + endMonth.month < startMonth.year * 12 + startMonth.month) {
    throw new LineError(
      lineSpan(line),
      `The timeline ends (${endMonth.text}) before it starts (${startMonth.text}).`,
    )
  }
  return { kind: 'timeline', frequency: 'monthly', start: startMonth, end: endMonth, span: lineSpan(line) }
}

function readMonth(token: Token): YearMonth {
  const [year, month] = token.text.split('-').map(Number)
  if (month < 1 || month > 12) {
    throw new LineError(
      spanOf(token),
      `\`${token.text}\` isn't a real month. Write months as YYYY-MM, like \`2027-01\`.`,
    )
  }
  return { year, month, text: token.text, span: spanOf(token) }
}

function parseDefinitionLine(line: Token[], section: DefinitionSection): Definition {
  const [name, eq] = line
  if (name.kind === 'eq') throw new LineError(spanOf(name), 'This line is missing a name before `=`.')
  if (eq?.kind !== 'eq') {
    throw new LineError(
      lineSpan(line),
      `Lines under \`${sectionText(section)}:\` look like \`name = value\`, like \`${SECTION_EXAMPLE[section]}\`.`,
    )
  }
  const reserved = reservedMessage(name)
  if (reserved !== undefined) throw new LineError(spanOf(name), reserved)
  if (name.kind !== 'name') throw new LineError(spanOf(name), 'This line is missing a name before `=`.')
  if (line.length === 2) throw new LineError(spanOf(eq), 'This line needs a value after `=`.')

  const value = parseExpression(line.slice(2), eq)
  return { kind: 'definition', name: name.text, nameSpan: spanOf(name), value, span: lineSpan(line) }
}

function parseCheckLine(line: Token[]): Check {
  const message = line[line.length - 1]
  if (message.kind !== 'string') throw new LineError(lineSpan(line), CHECK_MESSAGE)
  if (line.length === 1) {
    throw new LineError(
      spanOf(message),
      'A check needs a statement before its message, like `cash > 0 "We must not run out of money"`.',
    )
  }
  // `conferences: left >= 0 "…"` is tested on every row of the table (v2 design §8).
  const [first, second] = line
  if (second?.kind === 'colon') {
    if (first.kind !== 'name') {
      throw new LineError(spanOf(first), 'Before `:` goes the name of a table, like `conferences: left >= 0 "…"`.')
    }
    if (line.length === 3) {
      throw new LineError(spanOf(message), 'A check needs a statement before its message, like `conferences: left >= 0 "Stays within budget"`.')
    }
    const condition = parseExpression(line.slice(2, -1), second)
    return {
      kind: 'check',
      table: { name: first.text, span: spanOf(first) },
      condition,
      message: message.value,
      messageSpan: spanOf(message),
      span: lineSpan(line),
    }
  }
  const condition = parseExpression(line.slice(0, -1))
  return { kind: 'check', condition, message: message.value, messageSpan: spanOf(message), span: lineSpan(line) }
}

const FORMAT_EXAMPLE = '`total: bold, fill yellow`'

/**
 * `target: style, style` (docs/formatting.md). The target is `name`,
 * `table.column`, or either with `where condition`.
 */
function parseFormatLine(line: Token[]): FormatRule {
  const colonAt = line.findIndex((t) => t.kind === 'colon')
  if (colonAt === -1) {
    throw new LineError(lineSpan(line), `Lines under \`format:\` look like \`name: style\`, like ${FORMAT_EXAMPLE}.`)
  }
  const colon = line[colonAt]
  const head = line.slice(0, colonAt)
  const [target, dot, column] = head
  if (target === undefined || target.kind !== 'name') {
    throw new LineError(spanOf(target ?? colon), `Before \`:\` goes what to format: a value, a table or \`table.column\`, like ${FORMAT_EXAMPLE}.`)
  }
  let rest = head.slice(1)
  let columnExpr: NameExpr | undefined
  if (dot?.kind === 'dot') {
    if (column?.kind !== 'name') throw new LineError(spanOf(dot), 'After the `.` goes a column name, like `conferences.budget`.')
    columnExpr = { kind: 'name', name: column.text, span: spanOf(column) }
    rest = head.slice(3)
  }
  let where: Expr | undefined
  if (rest.length > 0) {
    const [word] = rest
    if (!isKeyword(word, 'where')) {
      throw new LineError(join(spanOf(word), spanOf(rest[rest.length - 1])), 'Only `where` and a condition can come before `:`, like `conferences where left < 0: red`.')
    }
    if (rest.length === 1) throw new LineError(spanOf(word), 'Say which rows after `where`, like `conferences where left < 0: red`.')
    where = parseExpression(rest.slice(1), word)
  }

  const styleTokens = line.slice(colonAt + 1)
  if (styleTokens.length === 0) throw new LineError(spanOf(colon), `Say how to format it after \`:\`, like ${FORMAT_EXAMPLE}.`)
  const style: CellStyle = {}
  const number: NumberFormat = {}
  let words: Token[] = []
  const finish = (after: Token): void => {
    if (words.length === 0) throw new LineError(spanOf(after), `Something is missing after \`${after.text}\`.`)
    // A number may start `2 decimals`; `readStyle` says if it is anywhere else.
    const bad = words.find((w) => w.kind !== 'name' && !isKeyword(w, 'not') && w.kind !== 'number')
    if (bad) throw new LineError(spanOf(bad), `\`${bad.text}\` isn't a style. Use words like \`bold\`, \`red\`, \`fill yellow\` or \`2 decimals\`, separated by commas.`)
    const problem = readStyle(words.flatMap(formatWords), style, number)
    if (problem) throw new LineError(join(spanOf(words[0]), spanWithLabel(words[words.length - 1])), problem)
    words = []
  }
  let last = colon
  for (const token of styleTokens) {
    if (token.kind === 'comma') {
      finish(last)
      last = token
    } else {
      words.push(token)
    }
  }
  finish(last)

  return {
    kind: 'format',
    target: { kind: 'name', name: target.text, span: spanOf(target) },
    ...(columnExpr && { column: columnExpr }),
    ...(where && { where }),
    style,
    ...(Object.keys(number).length > 0 && { number }),
    styleSpan: join(spanOf(styleTokens[0]), spanWithLabel(styleTokens[styleTokens.length - 1])),
    span: join(spanOf(line[0]), spanWithLabel(line[line.length - 1])),
  }
}

/**
 * The words of one style. The lexer reads `2 decimals` as the number 2 with
 * the label `decimals` (like `300 cups`), so the label's words are put back.
 */
function formatWords(token: Token): string[] {
  if (token.kind === 'number' && token.label) return [token.text, ...token.label.text.split(/\s+/)]
  return [token.text]
}

/** A token's span including its label, so `2 decimals` is marked whole. */
function spanWithLabel(token: Token): Span {
  const label = token.kind === 'number' || token.kind === 'money' ? token.label : undefined
  return label ? { ...spanOf(token), endColumn: label.endColumn } : spanOf(token)
}

/**
 * Parses a whole expression from `tokens`. `before` is the token just before
 * the expression (the `=` of a definition), used in "missing" messages.
 */
function parseExpression(tokens: Token[], before?: Token): Expr {
  let pos = 0
  const peek = (): Token | undefined => tokens[pos]
  const previousToken = (): Token | undefined => (pos > 0 ? tokens[pos - 1] : before)
  const next = (): Token => tokens[pos++]

  /** The error for a place where a value should start but doesn't. */
  const missingValue = (): LineError => {
    const token = peek()
    const prior = previousToken()
    if (token?.kind === 'rparen' && prior?.kind !== 'lparen') {
      return new LineError(spanOf(token), UNOPENED_MESSAGE)
    }
    if (prior !== undefined) {
      return new LineError(spanOf(prior), `Something is missing after \`${prior.text}\`.`)
    }
    const at = token as Token
    return new LineError(spanOf(at), `Something is missing before \`${at.text}\`.`)
  }

  /** Leftover text where an operator or the end of the line should be. */
  const leftover = (token: Token): LineError => {
    if (token.kind === 'rparen') return new LineError(spanOf(token), UNOPENED_MESSAGE)
    return new LineError(
      spanOf(token),
      `I don't understand \`${token.text}\` here. Is an operator like \`+\` or \`×\` missing?`,
    )
  }

  const parseOr = (): Expr => {
    let left = parseAnd()
    while (isKeyword(peek(), 'or')) {
      const op = next()
      const right = parseAnd()
      left = { kind: 'logical', op: 'or', left, right, opSpan: spanOf(op), span: join(left.span, right.span) }
    }
    return left
  }

  const parseAnd = (): Expr => {
    let left = parseNot()
    while (isKeyword(peek(), 'and')) {
      const op = next()
      const right = parseNot()
      left = { kind: 'logical', op: 'and', left, right, opSpan: spanOf(op), span: join(left.span, right.span) }
    }
    return left
  }

  /** True when the keyword at `pos` is a function call like `AND(`. */
  const opensCall = (): boolean => {
    const keyword = peek()
    const paren = tokens[pos + 1]
    if (keyword?.kind !== 'keyword' || paren?.kind !== 'lparen') return false
    // `NOT(x)` is the function; `not (x)` with a space is the operator.
    return keyword.keyword !== 'not' || paren.column === keyword.endColumn
  }

  const parseNot = (): Expr => {
    if (isKeyword(peek(), 'not') && !opensCall()) {
      const op = next()
      const operand = parseNot()
      return { kind: 'unary', op: 'not', operand, opSpan: spanOf(op), span: join(spanOf(op), operand.span) }
    }
    return parseComparison()
  }

  const parseComparison = (): Expr => {
    const left = parseConcat()
    const opToken = peek()
    const op = opToken && COMPARE[opToken.kind]
    if (opToken === undefined || op === undefined) return left
    next()
    const right = parseConcat()
    const again = peek()
    if (again !== undefined && COMPARE[again.kind] !== undefined) {
      throw new LineError(join(left.span, spanOf(again)), CHAIN_MESSAGE)
    }
    return { kind: 'compare', op, left, right, opSpan: spanOf(opToken), span: join(left.span, right.span) }
  }

  /** `&` comes after `+ −` and before comparisons, as in Excel: `"Total: " & a + b`. */
  const parseConcat = (): Expr => {
    let left = parseAdditive()
    for (let token = peek(); token?.kind === 'amp'; token = peek()) {
      next()
      const right = parseAdditive()
      left = { kind: 'concat', left, right, opSpan: spanOf(token), span: join(left.span, right.span) }
    }
    return left
  }

  const parseAdditive = (): Expr => {
    let left = parseMultiplicative()
    for (let token = peek(); token?.kind === 'plus' || token?.kind === 'minus'; token = peek()) {
      next()
      const right = parseMultiplicative()
      const op = ARITHMETIC[token.kind] as ArithmeticOp
      left = { kind: 'arithmetic', op, left, right, opSpan: spanOf(token), span: join(left.span, right.span) }
    }
    return left
  }

  const parseMultiplicative = (): Expr => {
    let left = parsePower()
    for (let token = peek(); token?.kind === 'star' || token?.kind === 'slash'; token = peek()) {
      next()
      const right = parsePower()
      const op = ARITHMETIC[token.kind] as ArithmeticOp
      left = { kind: 'arithmetic', op, left, right, opSpan: spanOf(token), span: join(left.span, right.span) }
    }
    return left
  }

  /** `^` groups right to left, and its operands may carry a leading minus. */
  const parsePower = (): Expr => {
    const base = parseUnary()
    const token = peek()
    if (token?.kind !== 'caret') return base
    next()
    const exponent = parsePower()
    return {
      kind: 'arithmetic',
      op: 'power',
      left: base,
      right: exponent,
      opSpan: spanOf(token),
      span: join(base.span, exponent.span),
    }
  }

  /** A leading minus binds tighter than `^`, as in Excel: `-2^2` is 4. */
  const parseUnary = (): Expr => {
    const token = peek()
    if (token?.kind === 'minus') {
      next()
      const operand = parseUnary()
      return { kind: 'unary', op: 'negate', operand, opSpan: spanOf(token), span: join(spanOf(token), operand.span) }
    }
    return parsePrimary()
  }

  /** Reads `( a, b, … )` after a function name; `pos` is at the `(`. */
  const parseArguments = (written: string): { args: Expr[]; close: Token } => {
    const open = next()
    const args: Expr[] = []
    if (peek()?.kind === 'rparen') return { args, close: next() }
    for (;;) {
      args.push(parseOr())
      const token = peek()
      if (token === undefined) throw new LineError(spanOf(open), UNCLOSED_MESSAGE)
      if (token.kind === 'rparen') return { args, close: next() }
      if (token.kind !== 'comma') {
        throw new LineError(spanOf(token), `Put a comma between values, like \`${written}(1, 2)\`.`)
      }
      next()
      const after = peek()
      if (after === undefined || after.kind === 'comma' || after.kind === 'rparen') {
        throw new LineError(spanOf(token), "There's a value missing after this comma.")
      }
    }
  }

  const parsePrimary = (): Expr => {
    const token = peek()
    if (token === undefined) throw missingValue()

    switch (token.kind) {
      case 'number':
        next()
        return {
          kind: 'number',
          value: token.value,
          percent: token.percent,
          text: token.text,
          ...(token.label && { label: token.label }),
          span: spanOf(token),
        }
      case 'money':
        next()
        return {
          kind: 'money',
          value: token.value,
          currency: token.currency,
          text: token.text,
          ...(token.label && { label: token.label }),
          span: spanOf(token),
        }
      case 'date':
        next()
        return { kind: 'date', value: token.value, text: token.text, span: spanOf(token) }
      case 'lparen': {
        next()
        const inner = parseOr()
        const close = peek()
        if (close === undefined) throw new LineError(spanOf(token), UNCLOSED_MESSAGE)
        if (close.kind !== 'rparen') throw leftover(close)
        next()
        // No node for brackets: they only shape the tree. The span grows to cover them.
        return { ...inner, span: join(spanOf(token), spanOf(close)) }
      }
      case 'keyword': {
        if (opensCall()) {
          const written = token.text
          next()
          const { args, close } = parseArguments(written)
          return {
            kind: 'call',
            name: written.toUpperCase(),
            written,
            nameSpan: spanOf(token),
            args,
            span: join(spanOf(token), spanOf(close)),
          }
        }
        if (token.keyword === 'model' || token.keyword === 'timeline') {
          throw new LineError(spanOf(token), `\`${token.text}\` is a word Calx uses itself, so it can't be used as a value name.`)
        }
        throw missingValue()
      }
      case 'name':
        return parseNamed(token)
      case 'string':
        next()
        return { kind: 'text', value: token.value, span: spanOf(token) }
      default:
        throw missingValue()
    }
  }

  const parseNamed = (token: Token): Expr => {
    next()
    const word = token.text
    const lower = word.toLowerCase()
    const opensBracket = peek()?.kind === 'lparen'

    if (lower === 'previous') {
      if (!opensBracket) throw new LineError(spanOf(token), PREVIOUS_MESSAGE)
      const { args, close } = parseArguments(word)
      const [target, start] = args
      if (args.length < 1 || args.length > 2 || target.kind !== 'name') {
        throw new LineError(target?.span ?? join(spanOf(token), spanOf(close)), PREVIOUS_MESSAGE)
      }
      return {
        kind: 'previous',
        target: target as NameExpr,
        ...(start && { start }),
        span: join(spanOf(token), spanOf(close)),
      }
    }

    const plainWord = TRUE_WORDS.has(lower) || FALSE_WORDS.has(lower) || lower === 'blank'
    if (plainWord || lower === 'row_number' || lower === 'this_month') {
      if (opensBracket) {
        throw new LineError(spanOf(token), `\`${word}\` isn't a function, so it doesn't take brackets.`)
      }
      if (lower === 'blank') return { kind: 'blank', span: spanOf(token) }
      if (lower === 'this_month') return { kind: 'this_month', span: spanOf(token) }
      if (lower === 'row_number') return { kind: 'row_number', span: spanOf(token) }
      return { kind: 'bool', value: TRUE_WORDS.has(lower), span: spanOf(token) }
    }

    if (peek()?.kind === 'dot' || isKeyword(peek(), 'where')) {
      const tableName: NameExpr = { kind: 'name', name: word, span: spanOf(token) }
      let column: NameExpr | undefined
      let end = spanOf(token)
      if (peek()?.kind === 'dot') {
        const dot = next()
        const col = peek()
        if (col?.kind !== 'name') {
          throw new LineError(spanOf(dot), `Write a column name after the dot, like \`${word}.amount\`.`)
        }
        next()
        column = { kind: 'name', name: col.text, span: spanOf(col) }
        end = spanOf(col)
      }
      let where: Expr | undefined
      if (isKeyword(peek(), 'where')) {
        const keyword = next()
        if (peek() === undefined || peek()?.kind === 'rparen' || peek()?.kind === 'comma') {
          throw new LineError(spanOf(keyword), 'Write a condition after `where`, like `where source = "Marketing"`.')
        }
        where = parseOr()
        end = where.span
      }
      return {
        kind: 'tableref',
        table: tableName,
        ...(column && { column }),
        ...(where && { where }),
        span: join(spanOf(token), end),
      }
    }

    if (lower === 'month_number') {
      if (opensBracket) {
        throw new LineError(spanOf(token), "`month_number` isn't a function, so it doesn't take brackets.")
      }
      return { kind: 'month_number', span: spanOf(token) }
    }

    if (opensBracket) {
      const { args, close } = parseArguments(word)
      return {
        kind: 'call',
        name: word.toUpperCase(),
        written: word,
        nameSpan: spanOf(token),
        args,
        span: join(spanOf(token), spanOf(close)),
      }
    }

    return { kind: 'name', name: word, span: spanOf(token) }
  }

  const expr = parseOr()
  const rest = peek()
  if (rest !== undefined) throw leftover(rest)
  return expr
}
