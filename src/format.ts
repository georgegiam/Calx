// How values are shown to people (an app, the command line). Pure, so it can be unit-tested.
// Numbers are never rounded while calculating, only here (spec §10).

import { dateText } from './lexer.ts'
import { mergeNumberFormats, type NumberFormat } from './styles.ts'
import type { CellValue, Currency, FormatResult, Unit } from './types.ts'

export interface FormattedValue {
  text: string
  /** True when the shown value is below zero, so the UI can colour it. */
  negative: boolean
}

const SYMBOLS: Record<Currency, string> = { GBP: '£', USD: '$', EUR: '€' }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MINUS = '−'
const EMPTY = '—'

const plain = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })
const pence = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Rounds to 2 decimal places, halves away from zero, without turning -0.001 into -0. */
function round2(x: number): number {
  const r = Math.sign(x) * Math.round(Math.abs(x) * 100) / 100
  return r === 0 ? 0 : r
}

/**
 * Rounds to `decimals` places, halves away from zero like Excel. Going through
 * 15 significant digits first (as Excel does) stops float noise turning a half
 * into just under one: 1.005 × 100 is 100.49999999999999, but 1.005 shows as 1.01.
 */
function roundTo(x: number, decimals: number): number {
  const factor = 10 ** decimals
  const r = (Math.sign(x) * Math.round(Number((Math.abs(x) * factor).toPrecision(15)))) / factor
  return r === 0 ? 0 : r
}

/** Number formatters by their options; making one is slow, and a sheet asks for the same few. */
const formatters = new Map<string, Intl.NumberFormat>()
function digitsFormat(minimumFractionDigits: number, maximumFractionDigits: number, useGrouping: boolean): Intl.NumberFormat {
  const key = `${minimumFractionDigits}/${maximumFractionDigits}/${useGrouping}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-GB', { minimumFractionDigits, maximumFractionDigits, useGrouping })
    formatters.set(key, formatter)
  }
  return formatter
}

/** True when the format sets anything; `{}` shows numbers the default way. */
const hasNumberFormat = (number: NumberFormat | undefined): number is NumberFormat =>
  number !== undefined && Object.values(number).some((v) => v !== undefined)

/**
 * Formats a calculated value for display.
 *
 * Money: `£1,234`, or `£3,307.50` when it has pence. Plain numbers: thousands
 * separators and at most 2 decimals (`0.05` stays `0.05`: the unit doesn't say
 * it was written as a percent). Negatives use a minus sign (`−£110`). A failed
 * cell is `—`; a blank table cell shows nothing. Text is shown as it is.
 *
 * `number`, from the `format:` section (see `numberFormatFor`), changes how
 * money and plain numbers show; other values ignore it. Without it, or with
 * nothing set in it, the text is exactly as above.
 */
export function formatValue(value: CellValue, unit: Unit, number?: NumberFormat): FormattedValue {
  if (value === null) return { text: EMPTY, negative: false }
  if (value === undefined) return { text: '', negative: false }
  if (typeof value === 'string') return { text: value, negative: false }
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', negative: false }
  if (unit.kind === 'date') return { text: dateText(value), negative: false }
  if (hasNumberFormat(number) && (unit.kind === 'money' || unit.kind === 'number')) return formatNumber(value, unit, number)

  const rounded = round2(value)
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const sign = negative ? MINUS : ''

  if (unit.kind === 'money') {
    const digits = Number.isInteger(abs) ? plain.format(abs) : pence.format(abs)
    return { text: `${sign}${SYMBOLS[unit.currency]}${digits}`, negative }
  }
  return { text: `${sign}${plain.format(abs)}`, negative }
}

/**
 * A number with a number format. Unset keys keep the defaults: up to 2
 * decimals (money whole or with pence), thousands separators, a minus sign.
 * `percent` with no decimals given shows none (`12%`), as Excel's `0%` does.
 * A percent of money shows without the currency symbol: it is a ratio now.
 */
function formatNumber(value: number, unit: Unit & { kind: 'money' | 'number' }, number: NumberFormat): FormattedValue {
  const scaled = number.percent ? value * 100 : value
  const decimals = number.decimals ?? (number.percent ? 0 : undefined)
  const grouping = number.thousands !== false

  let rounded: number
  let digits: Intl.NumberFormat
  if (decimals !== undefined) {
    rounded = roundTo(scaled, decimals)
    digits = digitsFormat(decimals, decimals, grouping)
  } else {
    // The default decimals, worked out as `formatValue` does with no format.
    rounded = round2(scaled)
    const pennies = unit.kind === 'money' && !number.percent && !Number.isInteger(rounded)
    digits = digitsFormat(pennies ? 2 : 0, 2, grouping)
  }

  const negative = rounded < 0
  const symbol = unit.kind === 'money' && !number.percent ? SYMBOLS[unit.currency] : ''
  const body = `${symbol}${digits.format(Math.abs(rounded))}${number.percent ? '%' : ''}`
  if (!negative) return { text: body, negative }
  return { text: number.negatives === 'brackets' ? `(${body})` : `${MINUS}${body}`, negative }
}

/**
 * The number format for one place in the results: every `format:` line that
 * reaches it, merged in source order so later lines win key by key.
 *
 * - An input or summary value: `numberFormatFor(formats, 'price')`.
 * - A table cell: `numberFormatFor(formats, 'conferences', 'budget', row)`,
 *   `row` counting from 0. Lines for the whole table and for that column both
 *   reach it; a `where` line only for the rows it picked.
 * - A monthly value: `numberFormatFor(formats, 'cash', undefined, month)`,
 *   `month` counting from 0; a `where` line only for the months it picked.
 *
 * `undefined` when no line sets a number format there, so `formatValue` shows
 * the default.
 */
export function numberFormatFor(
  formats: readonly FormatResult[],
  target: string,
  column?: string,
  index = 0,
): NumberFormat | undefined {
  let merged: NumberFormat | undefined
  for (const f of formats) {
    if (!f.number || f.target !== target) continue
    if (f.column !== undefined && f.column !== column) continue
    if (f.picked && !f.picked[index]) continue
    merged = mergeNumberFormats(merged, f.number)
  }
  return merged
}

/** `2026-12-12` → `12 Dec 2026`. */
export function formatDay(isoDay: string): string {
  const [year, month, day] = isoDay.split('-')
  return `${day} ${MONTHS[Number(month) - 1]} ${year}`
}

/** `2027-01` → `Jan 2027`. */
export function formatMonth(month: string): string {
  const [year, m] = month.split('-')
  return `${MONTHS[Number(m) - 1]} ${year}`
}

/** Like `formatValue`, for table cells: true/false shows as yes/no, the way it is typed in a table. */
export function formatCell(value: CellValue, unit: Unit, number?: NumberFormat): FormattedValue {
  if (typeof value === 'boolean') return { text: value ? 'yes' : 'no', negative: false }
  return formatValue(value, unit, number)
}
