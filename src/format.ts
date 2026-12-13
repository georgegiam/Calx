// How values are shown to people (an app, the command line). Pure, so it can be unit-tested.
// Numbers are never rounded while calculating, only here (spec §10).

import { dateText } from './lexer.ts'
import type { CellValue, Currency, Unit } from './types.ts'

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
 * Formats a calculated value for display.
 *
 * Money: `£1,234`, or `£3,307.50` when it has pence. Plain numbers: thousands
 * separators and at most 2 decimals (`0.05` stays `0.05`: the unit doesn't say
 * it was written as a percent). Negatives use a minus sign (`−£110`). A failed
 * cell is `—`; a blank table cell shows nothing. Text is shown as it is.
 */
export function formatValue(value: CellValue, unit: Unit): FormattedValue {
  if (value === null) return { text: EMPTY, negative: false }
  if (value === undefined) return { text: '', negative: false }
  if (typeof value === 'string') return { text: value, negative: false }
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', negative: false }
  if (unit.kind === 'date') return { text: dateText(value), negative: false }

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
export function formatCell(value: CellValue, unit: Unit): FormattedValue {
  if (typeof value === 'boolean') return { text: value ? 'yes' : 'no', negative: false }
  return formatValue(value, unit)
}
