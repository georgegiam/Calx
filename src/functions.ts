// Built-in functions (spec §8 Functions; dates from the v2 design §7). One
// entry per function holds how many values it takes, its unit rule (for the
// units checker) and how it calculates
// (for the evaluator), so adding a function, or later its Excel form, is a
// change in one place.

import { dateParts } from './lexer.ts'

/** A calculated value: money and plain numbers are numbers, true/false is a boolean. */
export type Value = number | boolean

/**
 * The unit a function's value must have.
 *
 * - `bool`: true/false.
 * - `plain`: a plain number.
 * - `date`: a date.
 * - `same`: one shared unit for every `same` slot of the call; what it may be
 *   is set by `UnitRule.same`. A plain `0` in a `same` slot takes the unit of
 *   the others (spec §9 "A plain 0 fits any unit").
 */
export type UnitSlot = 'bool' | 'plain' | 'date' | 'same'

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
  result: 'bool' | 'same' | 'number' | 'date'
}

export interface Arity {
  min: number
  /** `Infinity` for functions taking one or more values. */
  max: number
}

export interface FunctionDef {
  arity: Arity
  /** The values in plain English, for "`ROUND` needs 2 values: …". Fixed-arity functions only. */
  describe?: string
  unitRule: UnitRule
  /** Calculates the result. The checker has already made sure the values have the right count and units. */
  evaluate: (args: readonly Value[]) => Value
  /** A blank value gives a blank result, rather than counting as 0 (the date functions). */
  blankGivesBlank?: boolean
}

const ONE_OR_MORE: Arity = { min: 1, max: Infinity }
const exactly = (n: number): Arity => ({ min: n, max: n })

function asNumber(value: Value): number {
  if (typeof value !== 'number') throw new Error('Expected a number but got true/false.')
  return value
}

function asBool(value: Value): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected true/false but got a number.')
  return value
}

const numbers = (args: readonly Value[]): number[] => args.map(asNumber)

/**
 * Rounds like Excel's ROUND: halves go away from zero and negative `digits`
 * round to tens, hundreds, … Excel works to 15 significant digits, so the
 * scaled value is cut to 15 first: `12.345 × 100` is 1234.4999999999998 in
 * binary but 1234.5 to Excel, which rounds it up.
 */
export function excelRound(x: number, digits: number): number {
  const d = Math.trunc(digits)
  const sign = x < 0 ? -1 : 1
  const factor = 10 ** Math.abs(d)
  const scaled = d >= 0 ? Math.abs(x) * factor : Math.abs(x) / factor
  const rounded = Math.round(Number(scaled.toPrecision(15)))
  const result = sign * (d >= 0 ? rounded / factor : rounded * factor)
  return result === 0 ? 0 : result
}

/**
 * Excel's PMT(rate, periods, present_value) with no future value and payments
 * at the end of each period. Borrowing a positive amount gives a negative
 * payment.
 */
export function excelPmt(rate: number, periods: number, presentValue: number): number {
  if (rate === 0) return -presentValue / periods
  return (-presentValue * rate) / (1 - (1 + rate) ** -periods)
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
} satisfies Record<string, FunctionDef>

export type FunctionName = keyof typeof FUNCTIONS

/** Every function name, upper case (spec §3 Reserved names). */
export const FUNCTION_NAMES = Object.keys(FUNCTIONS) as FunctionName[]

/** The function called `name` in any case, or `undefined` if there is none. */
export function lookupFunction(name: string): FunctionDef | undefined {
  const upper = name.toUpperCase()
  return Object.hasOwn(FUNCTIONS, upper) ? FUNCTIONS[upper as FunctionName] : undefined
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
  const values = arity.min === 1 ? 'value' : 'values'
  if (arity.max === Infinity) return `\`${upper}\` needs at least ${arity.min} ${values}.`
  return `\`${upper}\` needs ${arity.min} ${values}${describe ? `: ${describe}` : ''}.`
}
