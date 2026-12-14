// Turns source text into tokens (spec docs/language-v1.md §2, §3, §7, and the
// v2 design docs/language-v2-design.md §3 for tables).
//
// Lexing never stops at a problem: it records a plain-English diagnostic and
// carries on, so one bad character doesn't hide problems further down.
//
// Positions are 1-based. Columns count UTF-16 code units (what CodeMirror
// uses); `£ € × − ÷` are each one unit. `endColumn` is exclusive.

import type { Currency, Diagnostic } from './types.ts'

export type Keyword = 'and' | 'or' | 'not' | 'where' | 'model' | 'timeline' | 'monthly' | 'from' | 'to'

export type SectionName = 'inputs' | 'table' | 'summary' | 'each month' | 'checks' | 'format'

/** Token kinds that carry nothing beyond their text and position. */
export type SimpleKind =
  | 'plus'
  | 'minus'
  | 'star'
  | 'slash'
  | 'caret'
  | 'amp'
  | 'gt'
  | 'lt'
  | 'ge'
  | 'le'
  | 'eq'
  | 'ne'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'colon'
  | 'dot'
  | 'newline'
  | 'eof'

/**
 * Words after a literal, like `per box` in `£15 per box` (spec §7 Labels).
 * They are documentation only; the span is kept for highlighting.
 */
export interface Label {
  text: string
  column: number
  endColumn: number
  /**
   * Set when the label was written `/ word`. If `word` is also a defined name
   * the checker warns that the user probably meant to divide.
   */
  slashWord?: string
}

interface TokenBase {
  /** The exact source text of the token (labels not included). */
  text: string
  line: number
  column: number
  endColumn: number
}

export type Token =
  | (TokenBase & { kind: 'number'; value: number; percent: boolean; label?: Label })
  | (TokenBase & { kind: 'money'; value: number; currency: Currency; label?: Label })
  /** `16 Mar 2027`; `value` is days since 1 January 1970 (v2 design §7). */
  | (TokenBase & { kind: 'date'; value: number })
  | (TokenBase & { kind: 'string'; value: string })
  | (TokenBase & { kind: 'name' })
  | (TokenBase & { kind: 'keyword'; keyword: Keyword })
  /** `YYYY-MM`, only on the timeline line. Whether it's a real month is the parser's job. */
  | (TokenBase & { kind: 'month' })
  /**
   * For `table name(columns):` the token is just `table name`, and `table`
   * holds the name and where it is written; the columns follow as tokens.
   */
  | (TokenBase & { kind: 'section'; section: SectionName; table?: { name: string; column: number; endColumn: number } })
  | (TokenBase & { kind: SimpleKind })

/** One cell of a table row, as written. What it holds is worked out by `classifyCell`. */
export interface RawCell {
  /** Without surrounding spaces, and without the quotes when `quoted`. */
  text: string
  /** The whole cell was in double quotes, so it is text whatever it looks like. */
  quoted: boolean
  column: number
  endColumn: number
}

export interface LexOutput {
  tokens: Token[]
  diagnostics: Diagnostic[]
}

const CURRENCIES: Record<string, Currency> = { '£': 'GBP', $: 'USD', '€': 'EUR' }

/** Keywords in every line, in any case (they are reserved names, spec §3). */
export const KEYWORDS = new Set<Keyword>(['and', 'or', 'not', 'where', 'model', 'timeline'])
/** Keywords only on the timeline line: elsewhere they are ordinary names. */
const TIMELINE_KEYWORDS = new Set<Keyword>(['monthly', 'from', 'to'])
/** Words that end a label (spec §12 decision 2). */
const LABEL_STOP_WORDS = new Set(['and', 'or', 'not', 'where'])

const SINGLE_CHAR: Record<string, SimpleKind> = {
  '+': 'plus',
  '-': 'minus',
  '−': 'minus',
  '*': 'star',
  '×': 'star',
  '/': 'slash',
  '÷': 'slash',
  '^': 'caret',
  '&': 'amp',
  '>': 'gt',
  '<': 'lt',
  '=': 'eq',
  '(': 'lparen',
  ')': 'rparen',
  ',': 'comma',
  ':': 'colon',
}

const TWO_CHAR: Record<string, SimpleKind> = { '>=': 'ge', '<=': 'le', '<>': 'ne' }

/** Characters that end a label. */
const LABEL_TERMINATORS = new Set([...Object.keys(SINGLE_CHAR), '"', '#'])

const SECTION_HEADER = /[ \t]*(inputs|each[ \t]+month|checks|summary|format)[ \t]*:/y
/** `table expenses` before its `(columns):` (or a mistaken `:`), or before `= group …:`. */
const TABLE_HEADER = /[ \t]*table[ \t]+([A-Za-z][A-Za-z0-9_]*)(?=[ \t]*[(:=])/y
const WORD = /[A-Za-z][A-Za-z0-9_]*/y
const MONTH = /\d{4}-\d{2}(?!\d)/y
const BAD_NAME = /\d+[A-Za-z_][A-Za-z0-9_]*/y
/** `16 Mar 2027`, `1 march 2027`: day, English month name, 4-digit year. */
// A comma may follow (`row(16 Mar 2027, £5)`), but not a thousands comma (`2027,000`).
const DATE = /(\d{1,2})[ \t]+([A-Za-z]+)[ \t]+(\d{4})(?![\d.%A-Za-z_]|,\d)/y
/** Dates written other ways, reported with a hint: `2027-03-16`, `16/03/2027`. */
const ISO_DATE = /(\d{4})-(\d{2})-(\d{2})(?![\d])/y
const SLASH_DATE = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d])/y

const MONTH_NUMBERS: Record<string, number> = {}
;[
  ['jan', 'january'],
  ['feb', 'february'],
  ['mar', 'march'],
  ['apr', 'april'],
  ['may', 'may'],
  ['jun', 'june'],
  ['jul', 'july'],
  ['aug', 'august'],
  ['sep', 'september', 'sept'],
  ['oct', 'october'],
  ['nov', 'november'],
  ['dec', 'december'],
].forEach((names, i) => {
  for (const name of names) MONTH_NUMBERS[name] = i + 1
})

/** The number of a month name in any case (`Mar`, `march` → 3), or undefined. */
export const monthNumber = (name: string): number | undefined => MONTH_NUMBERS[name.toLowerCase()]

const DAY_MS = 86_400_000
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** Days since 1 January 1970 for a real date, or undefined for one like 31 February. */
export function dayNumber(year: number, month: number, day: number): number | undefined {
  const date = new Date(Date.UTC(year, month - 1, day))
  date.setUTCFullYear(year) // years before 100 would otherwise mean 1900 + year
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined
  return Math.round(date.getTime() / DAY_MS)
}

/** The year, month (1–12) and day of a day number. */
export function dateParts(days: number): { year: number; month: number; day: number } {
  const date = new Date(days * DAY_MS)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

/** `16 Mar 2027`: how dates are always shown. */
export function dateText(days: number): string {
  const { year, month, day } = dateParts(days)
  return `${String(day).padStart(2, '0')} ${SHORT_MONTHS[month - 1]} ${year}`
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9'
const isLetter = (ch: string | undefined): boolean =>
  ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'))
const isSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\r'

function matchAt(re: RegExp, text: string, pos: number): string | undefined {
  re.lastIndex = pos
  return re.exec(text)?.[0]
}

export function tokenize(source: string): LexOutput {
  const tokens: Token[] = []
  const diagnostics: Diagnostic[] = []
  const lines = source.split('\n')

  lines.forEach((text, index) => {
    const lineTokens = lexLine(text, index + 1, diagnostics)
    tokens.push(...lineTokens)
    if (lineTokens.length > 0) {
      const column = text.length + 1
      tokens.push({ kind: 'newline', text: '\n', line: index + 1, column, endColumn: column + 1 })
    }
  })

  const lastLine = lines.length
  const column = lines[lastLine - 1].length + 1
  tokens.push({ kind: 'eof', text: '', line: lastLine, column, endColumn: column + 1 })
  return { tokens, diagnostics }
}

/** What to say about a date written with numbers only, like `2027-03-16` or `03/04/2027`. */
function otherDateMessage(written: string): string {
  const parts = written.split(/[-/]/).map(Number)
  const [year, a, b] = written.includes('-') ? parts : [parts[2], parts[0], parts[1]]
  if (!written.includes('-') && a <= 12 && b <= 12 && a !== b) {
    const first = `${String(a).padStart(2, '0')} ${SHORT_MONTHS[b - 1]} ${year}`
    const second = `${String(b).padStart(2, '0')} ${SHORT_MONTHS[a - 1]} ${year}`
    return `Calx can't tell if \`${written}\` is ${a} ${LONG_MONTHS[b - 1]} or ${b} ${LONG_MONTHS[a - 1]}. Write it as \`${first}\` or \`${second}\`.`
  }
  // 2027-03-16 is year, month, day; 16/03/2027 is day, month (the bigger number is the day).
  const [day, month] = written.includes('-') ? [b, a] : a > 12 ? [a, b] : [b, a]
  const value = month <= 12 ? dayNumber(year, month, day) : undefined
  if (value === undefined) return `\`${written}\` isn't a real date.`
  return `Write dates with the month's name, like \`${dateText(value)}\`.`
}

function lexLine(text: string, line: number, diagnostics: Diagnostic[]): Token[] {
  const tokens: Token[] = []
  let pos = 0
  let timelineLine = false

  const error = (column: number, endColumn: number, message: string): void => {
    diagnostics.push({ line, column, endColumn, severity: 'error', message })
  }
  const push = (token: Token): void => {
    tokens.push(token)
  }
  const span = (start: number, end: number) => ({
    text: text.slice(start, end),
    line,
    column: start + 1,
    endColumn: end + 1,
  })

  const header = matchAt(SECTION_HEADER, text, 0)
  const tableHeader = header === undefined ? matchAt(TABLE_HEADER, text, 0) : undefined
  if (header !== undefined) {
    const start = header.length - header.trimStart().length
    const word = header.trim().slice(0, -1).trim()
    const section: SectionName = word.startsWith('each') ? 'each month' : (word as SectionName)
    push({ kind: 'section', section, ...span(start, header.length) })
    pos = header.length
  } else if (tableHeader !== undefined) {
    const start = tableHeader.length - tableHeader.trimStart().length
    const name = tableHeader.trim().slice('table'.length).trim()
    const at = tableHeader.length - name.length
    push({
      kind: 'section',
      section: 'table',
      table: { name, column: at + 1, endColumn: at + name.length + 1 },
      ...span(start, tableHeader.length),
    })
    pos = tableHeader.length
  }

  /** Reads the words after a literal ending at `pos`, if any, and returns where they end. */
  const readLabel = (from: number): { label?: Label; end: number } => {
    if (timelineLine) return { end: from }
    let q = from
    while (isSpace(text[q])) q++

    let start: number
    let bodyFrom: number
    let slashWord: string | undefined
    if (text[q] === '/') {
      let r = q + 1
      while (isSpace(text[r])) r++
      const word = matchAt(WORD, text, r)
      if (word === undefined) return { end: from }
      start = q
      bodyFrom = r
      slashWord = word
    } else {
      const word = matchAt(WORD, text, q)
      if (word === undefined || LABEL_STOP_WORDS.has(word.toLowerCase())) return { end: from }
      start = q
      bodyFrom = q
    }

    let e = bodyFrom
    while (e < text.length && !LABEL_TERMINATORS.has(text[e])) {
      const atWordStart = isLetter(text[e]) && !/[A-Za-z0-9_]/.test(text[e - 1] ?? '')
      if (atWordStart) {
        const word = matchAt(WORD, text, e) as string
        if (LABEL_STOP_WORDS.has(word.toLowerCase())) break
        e += word.length
        continue
      }
      e++
    }
    while (e > start && isSpace(text[e - 1])) e--

    const label: Label = { text: text.slice(start, e), column: start + 1, endColumn: e + 1 }
    if (slashWord !== undefined) label.slashWord = slashWord
    return { label, end: e }
  }

  /**
   * Reads a number starting at `digitsStart` (the literal itself starts at
   * `start`, which is earlier for money), then any `%` and label.
   */
  const readNumber = (start: number, digitsStart: number, currency?: Currency): void => {
    let p = digitsStart
    while (isDigit(text[p])) p++
    const firstGroup = p - digitsStart
    let groups = 0
    let badGrouping = false

    // Spec §7 comma rule: a comma directly followed by a digit must be a
    // correct thousands separator.
    while (text[p] === ',' && isDigit(text[p + 1])) {
      let q = p + 1
      while (isDigit(text[q])) q++
      const groupLength = q - (p + 1)
      if (!badGrouping && groupLength === 3 && firstGroup <= 3) {
        groups++
        p = q
      } else if (!badGrouping && groupLength < 3 && groups === 0) {
        error(p + 1, q + 1, 'Put a space after the comma between values: `MAX(1, 2)`.')
        break
      } else {
        badGrouping = true
        p = q
      }
    }

    if (text[p] === '.' && isDigit(text[p + 1])) {
      p++
      while (isDigit(text[p])) p++
    }

    if (badGrouping) error(start + 1, p + 1, 'Commas go every three digits, like `10,000`.')

    const digits = text.slice(digitsStart, p).replaceAll(',', '')
    if (currency !== undefined) {
      const { label, end } = readLabel(p)
      push({ kind: 'money', value: Number(digits), currency, ...span(start, p), ...(label && { label }) })
      pos = end
      return
    }

    const percent = text[p] === '%'
    if (percent) p++
    // `e-2` avoids float noise like 1.1 / 100 = 0.011000000000000001.
    const value = percent ? Number(`${digits}e-2`) : Number(digits)
    const { label, end } = readLabel(p)
    push({ kind: 'number', value, percent, ...span(start, p), ...(label && { label }) })
    pos = end
  }

  while (pos < text.length) {
    const ch = text[pos]

    if (isSpace(ch)) {
      pos++
      continue
    }
    if (ch === '#') break

    if (timelineLine) {
      const month = matchAt(MONTH, text, pos)
      if (month !== undefined) {
        push({ kind: 'month', ...span(pos, pos + month.length) })
        pos += month.length
        continue
      }
    }

    if (isDigit(ch) && !timelineLine) {
      const date = matchAt(DATE, text, pos)
      if (date !== undefined) {
        DATE.lastIndex = pos
        const [, day, monthName, year] = DATE.exec(text)!
        const month = monthNumber(monthName)
        if (month !== undefined) {
          const end = pos + date.length
          const value = dayNumber(Number(year), month, Number(day))
          if (value === undefined) error(pos + 1, end + 1, `\`${date}\` isn't a real date.`)
          push({ kind: 'date', value: value ?? 0, ...span(pos, end) })
          pos = end
          continue
        }
      }
      const other = matchAt(ISO_DATE, text, pos) ?? matchAt(SLASH_DATE, text, pos)
      if (other !== undefined) {
        const end = pos + other.length
        error(pos + 1, end + 1, otherDateMessage(other))
        push({ kind: 'date', value: 0, ...span(pos, end) })
        pos = end
        continue
      }
    }

    if (isDigit(ch)) {
      const badName = matchAt(BAD_NAME, text, pos)
      if (badName !== undefined) {
        const end = pos + badName.length
        error(pos + 1, end + 1, 'A name must start with a letter, like `price_2`.')
        push({ kind: 'name', ...span(pos, end) })
        pos = end
        continue
      }
      readNumber(pos, pos)
      continue
    }

    // `expenses.amount`: a dot straight after a name and before a letter.
    if (ch === '.' && isLetter(text[pos + 1]) && tokens.at(-1)?.kind === 'name' && tokens.at(-1)!.endColumn === pos + 1) {
      push({ kind: 'dot', ...span(pos, pos + 1) })
      pos++
      continue
    }

    if (ch === '|') {
      // Once per line: a whole old-style row would otherwise give one per bar.
      if (!text.slice(0, pos).includes('|'))
        error(pos + 1, pos + 2, 'Calx tables don\'t use `|`. Write each row as `row("Hotel", £960)` under `table name(columns):`.')
      pos++
      continue
    }

    if (ch === '.' && isDigit(text[pos + 1])) {
      let end = pos + 1
      while (isDigit(text[end])) end++
      error(pos + 1, end + 1, 'Write decimals with a digit before the point, like `0.5`.')
      // Recover as if the leading 0 had been written.
      const value = Number(`0${text.slice(pos, end)}`)
      push({ kind: 'number', value, percent: false, ...span(pos, end) })
      pos = end
      continue
    }

    const currency = CURRENCIES[ch]
    if (currency !== undefined) {
      if (isDigit(text[pos + 1])) {
        readNumber(pos, pos + 1, currency)
      } else {
        error(pos + 1, pos + 2, `Put the amount straight after \`${ch}\`, like \`${ch}15\`.`)
        pos++
      }
      continue
    }

    if (isLetter(ch)) {
      const word = matchAt(WORD, text, pos) as string
      const lower = word.toLowerCase() as Keyword
      const isKeyword = KEYWORDS.has(lower) || (timelineLine && TIMELINE_KEYWORDS.has(lower))
      if (isKeyword) {
        if (lower === 'timeline' && tokens.length === 0) timelineLine = true
        push({ kind: 'keyword', keyword: lower, ...span(pos, pos + word.length) })
      } else {
        push({ kind: 'name', ...span(pos, pos + word.length) })
      }
      pos += word.length
      continue
    }

    if (ch === '"') {
      const close = text.indexOf('"', pos + 1)
      if (close === -1) {
        let end = text.length
        while (end > pos + 1 && isSpace(text[end - 1])) end--
        error(pos + 1, end + 1, 'This text is missing its closing quote `"`.')
        push({ kind: 'string', value: text.slice(pos + 1, end), ...span(pos, end) })
        pos = text.length
      } else {
        push({ kind: 'string', value: text.slice(pos + 1, close), ...span(pos, close + 1) })
        pos = close + 1
      }
      continue
    }

    const two = TWO_CHAR[text.slice(pos, pos + 2)]
    if (two !== undefined) {
      push({ kind: two, ...span(pos, pos + 2) })
      pos += 2
      continue
    }

    const single = SINGLE_CHAR[ch]
    if (single !== undefined) {
      push({ kind: single, ...span(pos, pos + 1) })
      pos++
      continue
    }

    error(pos + 1, pos + 2, `I don't recognise the character \`${ch}\`.`)
    pos++
  }

  return tokens
}
