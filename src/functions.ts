// Built-in functions (spec §8 Functions; dates from the v2 design §7). One
// entry per function holds how many values it takes, its unit rule (for the
// units checker) and how it calculates
// (for the evaluator), so adding a function, or later its Excel form, is a
// change in one place.

import { dateParts, dayNumber } from './lexer.ts'

/** A calculated value: money and plain numbers are numbers, true/false is a boolean, text is a string. */
export type Value = number | boolean | string

/**
 * The unit a function's value must have.
 *
 * - `bool`: true/false.
 * - `plain`: a plain number.
 * - `date`: a date.
 * - `text`: text.
 * - `any`: any value at all, each on its own (`CONCAT` joins whatever it gets).
 * - `same`: one shared unit for every `same` slot of the call; what it may be
 *   is set by `UnitRule.same`. A plain `0` in a `same` slot takes the unit of
 *   the others (spec §9 "A plain 0 fits any unit").
 * - `plainOrSame`: a plain number, or the shared `same` unit. `MOD(£10, 3)`
 *   and `MOD(£10, £3)` are both £1: the divisor may carry the unit or not.
 */
export type UnitSlot = 'bool' | 'plain' | 'date' | 'text' | 'any' | 'same' | 'plainOrSame'

export interface UnitRule {
  /** The unit of each fixed value, in order. */
  params: readonly UnitSlot[]
  /** The unit of every value after `params`, for functions taking one or more. */
  rest?: UnitSlot
  /**
   * What the shared `same` unit may be: money or a plain number (`numeric`),
   * those or dates (`ordered`, for MIN and MAX), or any unit.
   */
  same?: 'numeric' | 'ordered' | 'any'
  /** The unit of the result. */
  result: 'bool' | 'same' | 'number' | 'date' | 'text'
}

export interface Arity {
  min: number
  /** `Infinity` for functions taking one or more values. */
  max: number
}

export interface FunctionDef {
  arity: Arity
  /**
   * The values in plain English, for "`ROUND` needs 2 values: …". Fixed-arity
   * functions always have one; optional values say what they are when left out.
   */
  describe?: string
  unitRule: UnitRule
  /**
   * Calculates the result. The checker has already made sure the values have
   * the right count and units. Throws `CalcError` for values Excel would
   * answer with an error, like `MOD(x, 0)`.
   */
  evaluate: (args: readonly Value[]) => Value
  /** A blank value gives a blank result, rather than counting as 0 (the date functions). */
  blankGivesBlank?: boolean
}

/**
 * A value a function can't work with, found while calculating (Excel shows
 * #DIV/0!, #NUM! or #VALUE!). The evaluator reports it like a division by
 * zero: `what`, then where it happened, then `hint`.
 */
export class CalcError extends Error {
  /** The first sentence, without its full stop, so the place can follow it. */
  what: string
  /** Sentences that follow, with their full stops. */
  hint?: string
  constructor(what: string, hint?: string) {
    super(hint === undefined ? `${what}.` : `${what}. ${hint}`)
    this.what = what
    if (hint !== undefined) this.hint = hint
  }
}

const ONE_OR_MORE: Arity = { min: 1, max: Infinity }
const exactly = (n: number): Arity => ({ min: n, max: n })
const between = (min: number, max: number): Arity => ({ min, max })

/** The unit slot of the value at `index` in a call. */
export const slotOf = (rule: UnitRule, index: number): UnitSlot =>
  index < rule.params.length ? rule.params[index] : rule.rest!

function asNumber(value: Value): number {
  if (typeof value !== 'number') throw new Error(`Expected a number but got ${typeof value === 'string' ? 'text' : 'true/false'}.`)
  return value
}

function asBool(value: Value): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected true/false.')
  return value
}

function asText(value: Value): string {
  if (typeof value !== 'string') throw new Error('Expected text.')
  return value
}

const numbers = (args: readonly Value[]): number[] => args.map(asNumber)

/**
 * Rounds `|x|` scaled to `digits` places with `step` (round, ceil or trunc),
 * keeping the sign. Excel works to 15 significant digits, so the scaled
 * value is cut to 15 first: `12.345 × 100` is 1234.4999999999998 in binary
 * but 1234.5 to Excel, which rounds it up.
 */
function roundMagnitude(x: number, digits: number, step: (n: number) => number): number {
  const d = Math.trunc(digits)
  const sign = x < 0 ? -1 : 1
  const factor = 10 ** Math.abs(d)
  const scaled = d >= 0 ? Math.abs(x) * factor : Math.abs(x) / factor
  const rounded = step(Number(scaled.toPrecision(15)))
  const result = sign * (d >= 0 ? rounded / factor : rounded * factor)
  return result === 0 ? 0 : result
}

/**
 * Rounds like Excel's ROUND: halves go away from zero and negative `digits`
 * round to tens, hundreds, …
 */
export const excelRound = (x: number, digits: number): number => roundMagnitude(x, digits, Math.round)

/** Excel's ROUNDUP: always away from zero, so `ROUNDUP(-3.2, 0)` is −4. */
export const excelRoundUp = (x: number, digits: number): number => roundMagnitude(x, digits, Math.ceil)

/** Excel's ROUNDDOWN: always towards zero, so `ROUNDDOWN(-3.9, 0)` is −3. */
export const excelRoundDown = (x: number, digits: number): number => roundMagnitude(x, digits, Math.trunc)

/** Excel's MOD: the remainder takes the sign of the divisor, so `MOD(-3, 2)` is 1. */
export function excelMod(x: number, divisor: number): number {
  if (divisor === 0) throw new CalcError("`MOD` can't divide by zero")
  const result = x - divisor * Math.floor(x / divisor)
  return result === 0 ? 0 : result
}

/** The middle value, or the average of the two middle values. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * A number as Excel's General format turns it into text for `&`: up to 15
 * significant digits, no thousands separators, and E notation for very big
 * or very small numbers (`1.23456789012346E+17`).
 */
export function generalText(x: number): string {
  if (x === 0) return '0'
  const v = Number(x.toPrecision(15))
  const exponent = Math.floor(Math.log10(Math.abs(v)))
  if (exponent >= 15 || exponent < -9) {
    const [mantissa, power] = v.toExponential().split('e')
    const sign = power.startsWith('-') ? '-' : '+'
    return `${mantissa}E${sign}${power.replace(/^[+-]/, '').padStart(2, '0')}`
  }
  // toFixed, not String: String(0.0000001) is "1e-7".
  const fixed = v.toFixed(Math.max(0, 14 - exponent))
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed
}

/** Any value as `&` and `CONCAT` show it: numbers in General format, true/false as TRUE/FALSE. */
export function textOf(value: Value): string {
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  return generalText(value)
}

/** `LEFT`, `RIGHT` and `MID` take a whole number of characters, 0 or more, like Excel. */
function characterCount(name: string, n: number): number {
  if (n < 0) throw new CalcError(`\`${name}\` needs a number of characters of 0 or more`)
  return Math.trunc(n)
}

/** Excel's TRIM: spaces at the ends go, and runs of spaces inside become one. Tabs and other spaces stay. */
export const excelTrim = (text: string): string => text.replace(/ +/g, ' ').replace(/^ | $/g, '')

/**
 * Excel's PMT(rate, periods, present_value) with no future value and payments
 * at the end of each period. Borrowing a positive amount gives a negative
 * payment.
 */
export function excelPmt(rate: number, periods: number, presentValue: number): number {
  if (rate === 0) return -presentValue / periods
  return (-presentValue * rate) / (1 - (1 + rate) ** -periods)
}

/**
 * Excel's FV(rate, periods, payment, present_value): the balance after the
 * last payment, payments at the end of each period. Signs follow Excel's
 * cash-flow rule: money paid out is negative, so saving £200 a month
 * (`payment` −£200) gives a positive future value.
 */
export function excelFv(rate: number, periods: number, payment: number, presentValue = 0): number {
  if (rate === 0) return -(presentValue + payment * periods)
  const growth = (1 + rate) ** periods
  return -(presentValue * growth + (payment * (growth - 1)) / rate)
}

/** Excel's PV(rate, periods, payment): what a run of payments is worth today, with the opposite sign. */
export function excelPv(rate: number, periods: number, payment: number): number {
  if (rate === 0) return -payment * periods
  return (-payment * (1 - (1 + rate) ** -periods)) / rate
}

/** Excel's NPV(rate, values…): the first value is discounted one period, like Excel (not today's value). */
export function excelNpv(rate: number, values: readonly number[]): number {
  if (rate === -1) throw new CalcError("`NPV` can't use a rate of −100%")
  return values.reduce((total, value, i) => total + value / (1 + rate) ** (i + 1), 0)
}

/** Excel's IRR and RATE: Newton's method from a guess of 10%, at most 20 tries. */
const GUESS = 0.1
const MAX_TRIES = 20
/** Excel stops when a try moves the rate by less than 0.00001%. */
const EXCEL_TOLERANCE = 1e-7
/** We carry on while it helps, for a result accurate to more digits than Excel shows. */
const FINE_TOLERANCE = 1e-12

/**
 * Finds a rate where `f` is 0 by Newton's method, as Excel's IRR and RATE do,
 * or `undefined` if 20 tries don't settle on one.
 */
function newton(f: (rate: number) => { value: number; slope: number }): number | undefined {
  let rate = GUESS
  let lastStep = Infinity
  for (let i = 0; i < MAX_TRIES; i++) {
    const { value, slope } = f(rate)
    if (value === 0) return rate
    const next = rate - value / slope
    if (!Number.isFinite(next) || next <= -1) return undefined
    lastStep = Math.abs(next - rate)
    rate = next
    if (lastStep < FINE_TOLERANCE) return rate
  }
  return lastStep < EXCEL_TOLERANCE ? rate : undefined
}

/**
 * Excel's IRR(values): the rate at which the cash flows' NPV is 0, taking the
 * first value as today's. Needs a payment out and one in, like Excel.
 */
export function excelIrr(values: readonly number[]): number {
  if (!values.some((v) => v < 0) || !values.some((v) => v > 0)) {
    throw new CalcError('`IRR` needs at least one negative and one positive cash flow')
  }
  const rate = newton((r) => {
    let value = 0
    let slope = 0
    values.forEach((v, t) => {
      value += v / (1 + r) ** t
      slope -= (t * v) / (1 + r) ** (t + 1)
    })
    return { value, slope }
  })
  if (rate === undefined) {
    throw new CalcError("`IRR` couldn't find a rate in 20 tries", 'Excel stops after 20 tries too and gives #NUM!.')
  }
  return rate
}

/**
 * Excel's RATE(periods, payment, present_value): the rate per period that
 * pays off `present_value` with `periods` payments at the end of each period.
 * `payment` and `present_value` need opposite signs, as in Excel.
 */
export function excelRate(periods: number, payment: number, presentValue: number): number {
  const rate = newton((r) => {
    // (1 + r)^n − 1 through expm1 and log1p stays accurate when r is close to 0.
    const grown = Math.expm1(periods * Math.log1p(r))
    const annuity = r === 0 ? periods : grown / r
    const value = presentValue * (grown + 1) + payment * annuity
    const step = periods * (1 + r) ** (periods - 1)
    const annuitySlope = Math.abs(r) < 1e-6 ? (periods * (periods - 1)) / 2 : (step * r - grown) / r ** 2
    return { value, slope: presentValue * step + payment * annuitySlope }
  })
  if (rate === undefined) {
    throw new CalcError(
      "`RATE` couldn't find a rate in 20 tries",
      'Check the payment and the amount borrowed have opposite signs, like `RATE(60, −£943.56, £50,000)`.',
    )
  }
  return rate
}

/** The date `months` months after `date` (before, if negative), keeping the day where the month has it. */
function addMonths(date: number, months: number): { year: number; month: number; day: number } {
  const { year, month, day } = dateParts(date)
  const index = year * 12 + (month - 1) + Math.trunc(months)
  const y = Math.floor(index / 12)
  const m = index - y * 12 + 1
  return { year: y, month: m, day: Math.min(day, daysInMonth(y, m)) }
}

/** 28 to 31: the first of the next month, less the first of this one. */
const daysInMonth = (year: number, month: number): number =>
  dayNumber(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1)! - dayNumber(year, month, 1)!

/** Excel's EDATE: the same day `months` months later; 31 Jan + 1 month is 28 (or 29) Feb. */
export function excelEdate(date: number, months: number): number {
  const { year, month, day } = addMonths(date, months)
  return dayNumber(year, month, day)!
}

/** Excel's EOMONTH: the last day of the month `months` months later. */
export function excelEomonth(date: number, months: number): number {
  const { year, month } = addMonths(date, months)
  return dayNumber(year, month, daysInMonth(year, month))!
}

export const FUNCTIONS = {
  SUM: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'same', same: 'numeric', result: 'same' },
    evaluate: (args) => numbers(args).reduce((total, x) => total + x, 0),
  },
  MIN: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'same', same: 'ordered', result: 'same' },
    evaluate: (args) => Math.min(...numbers(args)),
  },
  MAX: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'same', same: 'ordered', result: 'same' },
    evaluate: (args) => Math.max(...numbers(args)),
  },
  AVERAGE: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'same', same: 'numeric', result: 'same' },
    evaluate: (args) => numbers(args).reduce((total, x) => total + x, 0) / args.length,
  },
  // COUNT only works on a table (`COUNT(expenses)`, v2 design §5). The
  // checker and evaluator handle it themselves; this entry gives it a name
  // for "Did you mean `COUNT`?" and the reserved-name rule.
  COUNT: {
    arity: exactly(1),
    describe: 'a table, like `COUNT(expenses)`',
    unitRule: { params: ['same'], same: 'any', result: 'same' },
    evaluate: () => {
      throw new Error('COUNT is worked out by the evaluator.')
    },
  },
  ABS: {
    arity: exactly(1),
    describe: 'the number',
    unitRule: { params: ['same'], same: 'numeric', result: 'same' },
    evaluate: ([x]) => Math.abs(asNumber(x)),
  },
  ROUND: {
    arity: exactly(2),
    describe: 'the number and how many decimal places',
    unitRule: { params: ['same', 'plain'], same: 'numeric', result: 'same' },
    evaluate: ([x, digits]) => excelRound(asNumber(x), asNumber(digits)),
  },
  IF: {
    arity: exactly(3),
    describe: 'a condition, a value if true and a value if false',
    unitRule: { params: ['bool', 'same', 'same'], same: 'any', result: 'same' },
    evaluate: ([condition, then, otherwise]) => (asBool(condition) ? then : otherwise),
  },
  AND: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'bool', result: 'bool' },
    evaluate: (args) => args.every(asBool),
  },
  OR: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'bool', result: 'bool' },
    evaluate: (args) => args.some(asBool),
  },
  NOT: {
    arity: exactly(1),
    describe: 'a true/false value',
    unitRule: { params: ['bool'], result: 'bool' },
    evaluate: ([x]) => !asBool(x),
  },
  PMT: {
    arity: exactly(3),
    describe: 'the rate, the number of periods and the amount borrowed',
    unitRule: { params: ['plain', 'plain', 'same'], same: 'numeric', result: 'same' },
    evaluate: ([rate, periods, presentValue]) =>
      excelPmt(asNumber(rate), asNumber(periods), asNumber(presentValue)),
  },
  YEAR: {
    arity: exactly(1),
    describe: 'a date',
    unitRule: { params: ['date'], result: 'number' },
    evaluate: ([d]) => dateParts(asNumber(d)).year,
    blankGivesBlank: true,
  },
  MONTH: {
    arity: exactly(1),
    describe: 'a date',
    unitRule: { params: ['date'], result: 'number' },
    evaluate: ([d]) => dateParts(asNumber(d)).month,
    blankGivesBlank: true,
  },
  DAY: {
    arity: exactly(1),
    describe: 'a date',
    unitRule: { params: ['date'], result: 'number' },
    evaluate: ([d]) => dateParts(asNumber(d)).day,
    blankGivesBlank: true,
  },
  SAMEMONTH: {
    arity: exactly(2),
    describe: 'two dates',
    unitRule: { params: ['date', 'date'], result: 'bool' },
    evaluate: ([a, b]) => {
      const x = dateParts(asNumber(a))
      const y = dateParts(asNumber(b))
      return x.year === y.year && x.month === y.month
    },
    blankGivesBlank: true,
  },
  // TODAY needs to know the date, so the evaluator works it out itself.
  TODAY: {
    arity: exactly(0),
    unitRule: { params: [], result: 'date' },
    evaluate: () => {
      throw new Error('TODAY is worked out by the evaluator.')
    },
  },

  // Text. A blank counts as "" (Excel's empty cell).
  CONCAT: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'any', result: 'text' },
    evaluate: (args) => args.map(textOf).join(''),
  },
  LEFT: {
    arity: between(1, 2),
    describe: 'the text and how many characters (1 if left out)',
    unitRule: { params: ['text', 'plain'], result: 'text' },
    evaluate: ([text, n = 1]) => asText(text).slice(0, characterCount('LEFT', asNumber(n))),
  },
  RIGHT: {
    arity: between(1, 2),
    describe: 'the text and how many characters (1 if left out)',
    unitRule: { params: ['text', 'plain'], result: 'text' },
    evaluate: ([text, n = 1]) => {
      const s = asText(text)
      const count = characterCount('RIGHT', asNumber(n))
      return count === 0 ? '' : s.slice(-count)
    },
  },
  MID: {
    arity: exactly(3),
    describe: 'the text, the position of the first character (1 for the start) and how many characters',
    unitRule: { params: ['text', 'plain', 'plain'], result: 'text' },
    evaluate: ([text, start, n]) => {
      const from = Math.trunc(asNumber(start))
      if (from < 1) throw new CalcError('`MID` needs a start position of 1 or more')
      return asText(text).slice(from - 1, from - 1 + characterCount('MID', asNumber(n)))
    },
  },
  LEN: {
    arity: exactly(1),
    describe: 'the text',
    unitRule: { params: ['text'], result: 'number' },
    evaluate: ([text]) => asText(text).length,
  },
  UPPER: {
    arity: exactly(1),
    describe: 'the text',
    unitRule: { params: ['text'], result: 'text' },
    evaluate: ([text]) => asText(text).toUpperCase(),
  },
  LOWER: {
    arity: exactly(1),
    describe: 'the text',
    unitRule: { params: ['text'], result: 'text' },
    evaluate: ([text]) => asText(text).toLowerCase(),
  },
  TRIM: {
    arity: exactly(1),
    describe: 'the text',
    unitRule: { params: ['text'], result: 'text' },
    evaluate: ([text]) => excelTrim(asText(text)),
  },
  // Not in Excel, which writes this ISNUMBER(SEARCH(part, text)). Like `=` on
  // text, it ignores upper and lower case.
  CONTAINS: {
    arity: exactly(2),
    describe: 'the text and the part to look for',
    unitRule: { params: ['text', 'text'], result: 'bool' },
    evaluate: ([text, part]) => asText(text).toLowerCase().includes(asText(part).toLowerCase()),
  },

  // Numbers and statistics.
  MEDIAN: {
    arity: ONE_OR_MORE,
    unitRule: { params: [], rest: 'same', same: 'numeric', result: 'same' },
    evaluate: (args) => median(numbers(args)),
  },
  ROUNDUP: {
    arity: exactly(2),
    describe: 'the number and how many decimal places',
    unitRule: { params: ['same', 'plain'], same: 'numeric', result: 'same' },
    evaluate: ([x, digits]) => excelRoundUp(asNumber(x), asNumber(digits)),
  },
  ROUNDDOWN: {
    arity: exactly(2),
    describe: 'the number and how many decimal places',
    unitRule: { params: ['same', 'plain'], same: 'numeric', result: 'same' },
    evaluate: ([x, digits]) => excelRoundDown(asNumber(x), asNumber(digits)),
  },
  MOD: {
    arity: exactly(2),
    describe: 'the number and what to divide it by',
    unitRule: { params: ['same', 'plainOrSame'], same: 'numeric', result: 'same' },
    evaluate: ([x, divisor]) => excelMod(asNumber(x), asNumber(divisor)),
  },
  // Like COUNT, COUNTA only works on a table: `COUNTA(expenses.paid)` counts
  // the cells of the column that aren't blank.
  COUNTA: {
    arity: exactly(1),
    describe: 'a column, like `COUNTA(expenses.paid)`',
    unitRule: { params: ['same'], same: 'any', result: 'number' },
    evaluate: () => {
      throw new Error('COUNTA is worked out by the evaluator.')
    },
  },

  // Finance, with Excel's signs: money paid out is negative.
  FV: {
    arity: between(3, 4),
    describe: 'the rate, the number of periods, the payment per period and the amount at the start (0 if left out)',
    unitRule: { params: ['plain', 'plain', 'same', 'same'], same: 'numeric', result: 'same' },
    evaluate: ([rate, periods, payment, presentValue = 0]) =>
      excelFv(asNumber(rate), asNumber(periods), asNumber(payment), asNumber(presentValue)),
  },
  PV: {
    arity: exactly(3),
    describe: 'the rate, the number of periods and the payment per period',
    unitRule: { params: ['plain', 'plain', 'same'], same: 'numeric', result: 'same' },
    evaluate: ([rate, periods, payment]) => excelPv(asNumber(rate), asNumber(periods), asNumber(payment)),
  },
  NPV: {
    arity: { min: 2, max: Infinity },
    describe: 'the rate and the cash flows, or the rate and a column like `NPV(8%, project.cash_flow)`',
    unitRule: { params: ['plain'], rest: 'same', same: 'numeric', result: 'same' },
    evaluate: ([rate, ...values]) => excelNpv(asNumber(rate), numbers(values)),
  },
  // IRR needs a run of cash flows, which in Calx is a column: `IRR(project.cash_flow)`.
  IRR: {
    arity: exactly(1),
    describe: 'a column of cash flows, like `IRR(project.cash_flow)`',
    unitRule: { params: ['same'], same: 'numeric', result: 'number' },
    evaluate: (args) => excelIrr(numbers(args)),
  },
  RATE: {
    arity: exactly(3),
    describe: 'the number of periods, the payment per period and the amount borrowed',
    unitRule: { params: ['plain', 'same', 'same'], same: 'numeric', result: 'number' },
    evaluate: ([periods, payment, presentValue]) =>
      excelRate(asNumber(periods), asNumber(payment), asNumber(presentValue)),
  },

  // More dates.
  EDATE: {
    arity: exactly(2),
    describe: 'a date and how many months to move it',
    unitRule: { params: ['date', 'plain'], result: 'date' },
    evaluate: ([d, months]) => excelEdate(asNumber(d), asNumber(months)),
    blankGivesBlank: true,
  },
  EOMONTH: {
    arity: exactly(2),
    describe: 'a date and how many months to move it',
    unitRule: { params: ['date', 'plain'], result: 'date' },
    evaluate: ([d, months]) => excelEomonth(asNumber(d), asNumber(months)),
    blankGivesBlank: true,
  },
  // Like `end − start`, a blank date gives a blank.
  DAYS: {
    arity: exactly(2),
    describe: 'the end date and the start date',
    unitRule: { params: ['date', 'date'], result: 'number' },
    evaluate: ([end, start]) => asNumber(end) - asNumber(start),
    blankGivesBlank: true,
  },
} satisfies Record<string, FunctionDef>

export type FunctionName = keyof typeof FUNCTIONS

/** Every function name, upper case (spec §3 Reserved names). */
export const FUNCTION_NAMES = Object.keys(FUNCTIONS) as FunctionName[]

/** The function called `name` in any case, or `undefined` if there is none. */
export function lookupFunction(name: string): FunctionDef | undefined {
  const upper = name.toUpperCase()
  return Object.hasOwn(FUNCTIONS, upper) ? FUNCTIONS[upper as FunctionName] : undefined
}

/** "2", "1 or 2", "3 to 5": how many values a function takes. */
function countText({ min, max }: Arity): string {
  if (min === max) return `${min}`
  return max === min + 1 ? `${min} or ${max}` : `${min} to ${max}`
}

/**
 * Why a call has the wrong number of values, or `undefined` if the count is
 * right (or there is no such function). Messages use the upper-case name, as
 * in the spec.
 */
export function arityMessage(name: string, count: number): string | undefined {
  const fn = lookupFunction(name)
  if (!fn) return undefined
  const { arity, describe } = fn
  if (count >= arity.min && count <= arity.max) return undefined
  const upper = name.toUpperCase()
  if (arity.max === 0) return `\`${upper}\` takes no values: write \`${upper}()\`.`
  const what = describe ? `: ${describe}` : ''
  if (arity.max === Infinity) return `\`${upper}\` needs at least ${arity.min} ${arity.min === 1 ? 'value' : 'values'}${what}.`
  return `\`${upper}\` needs ${countText(arity)} ${arity.max === 1 ? 'value' : 'values'}${what}.`
}
