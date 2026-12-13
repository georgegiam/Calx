import { describe, expect, it } from 'vitest'
import {
  arityMessage,
  excelPmt,
  excelRound,
  FUNCTION_NAMES,
  FUNCTIONS,
  type FunctionDef,
  lookupFunction,
  type Value,
} from './functions.ts'

const call = (name: string, ...args: Value[]): Value => lookupFunction(name)!.evaluate(args)

describe('the registry', () => {
  it('has every function from the spec', () => {
    expect(FUNCTION_NAMES).toEqual(['SUM', 'MIN', 'MAX', 'AVERAGE', 'COUNT', 'ABS', 'ROUND', 'IF', 'AND', 'OR', 'NOT', 'PMT', 'YEAR', 'MONTH', 'DAY', 'SAMEMONTH', 'TODAY'])
  })

  it('gives every entry an arity, a unit rule and an implementation', () => {
    for (const name of FUNCTION_NAMES) {
      const fn: FunctionDef = FUNCTIONS[name]
      expect(fn.arity.min).toBeGreaterThanOrEqual(name === 'TODAY' ? 0 : 1)
      expect(fn.arity.max).toBeGreaterThanOrEqual(fn.arity.min)
      expect(fn.unitRule.result).toMatch(/^(bool|same|number|date)$/)
      expect(typeof fn.evaluate).toBe('function')
      // Fixed-arity functions explain their values in the "needs N values" message.
      if (fn.arity.max === 0) {
        expect(fn.unitRule.params).toHaveLength(0)
      } else if (fn.arity.max !== Infinity) {
        expect(fn.describe).toBeTruthy()
        expect(fn.unitRule.params).toHaveLength(fn.arity.max)
        expect(fn.unitRule.rest).toBeUndefined()
      } else {
        expect(fn.unitRule.params).toHaveLength(0)
        expect(fn.unitRule.rest).toBeDefined()
      }
    }
  })

  it('finds functions in any case', () => {
    for (const written of ['sum', 'Sum', 'SUM', 'sUm']) {
      expect(lookupFunction(written)).toBe(FUNCTIONS.SUM)
    }
    expect(call('round', 2.5, 0)).toBe(3)
    expect(call('Pmt', 0, 12, 1200)).toBe(-100)
  })

  it('finds nothing for unknown names', () => {
    expect(lookupFunction('SUMM')).toBeUndefined()
    expect(lookupFunction('constructor')).toBeUndefined()
    expect(lookupFunction('__proto__')).toBeUndefined()
  })
})

describe('unit rules (spec §9)', () => {
  it('SUM and AVERAGE take money or plain numbers; MIN and MAX dates too', () => {
    for (const name of ['SUM', 'AVERAGE'] as const) {
      expect(FUNCTIONS[name].unitRule).toEqual({ params: [], rest: 'same', same: 'numeric', result: 'same' })
    }
    for (const name of ['MIN', 'MAX'] as const) {
      expect(FUNCTIONS[name].unitRule).toEqual({ params: [], rest: 'same', same: 'ordered', result: 'same' })
    }
  })

  it('ABS and ROUND keep the unit of x; digits is plain', () => {
    expect(FUNCTIONS.ABS.unitRule).toEqual({ params: ['same'], same: 'numeric', result: 'same' })
    expect(FUNCTIONS.ROUND.unitRule).toEqual({ params: ['same', 'plain'], same: 'numeric', result: 'same' })
  })

  it('IF needs a true/false condition and branches of one unit', () => {
    expect(FUNCTIONS.IF.unitRule).toEqual({ params: ['bool', 'same', 'same'], same: 'any', result: 'same' })
  })

  it('AND, OR and NOT take and give true/false', () => {
    expect(FUNCTIONS.AND.unitRule).toEqual({ params: [], rest: 'bool', result: 'bool' })
    expect(FUNCTIONS.OR.unitRule).toEqual({ params: [], rest: 'bool', result: 'bool' })
    expect(FUNCTIONS.NOT.unitRule).toEqual({ params: ['bool'], result: 'bool' })
  })

  it('PMT takes a plain rate and periods and gives the unit of present_value', () => {
    expect(FUNCTIONS.PMT.unitRule).toEqual({ params: ['plain', 'plain', 'same'], same: 'numeric', result: 'same' })
  })
})

describe('SUM, MIN, MAX', () => {
  it('works on several values', () => {
    expect(call('SUM', 1, 2, 3.5)).toBe(6.5)
    expect(call('MIN', 4, -2, 7)).toBe(-2)
    expect(call('MAX', 4, -2, 7)).toBe(7)
  })

  it('works on one value', () => {
    expect(call('SUM', 5)).toBe(5)
    expect(call('MIN', 5)).toBe(5)
    expect(call('MAX', -5)).toBe(-5)
  })

  it('MAX(0, x) never goes below 0', () => {
    expect(call('MAX', 0, -120)).toBe(0)
    expect(call('MAX', 0, 120)).toBe(120)
  })
})

describe('ABS', () => {
  it('drops the sign', () => {
    expect(call('ABS', -50)).toBe(50)
    expect(call('ABS', 50)).toBe(50)
    expect(call('ABS', 0)).toBe(0)
  })
})

describe('ROUND', () => {
  it('rounds halves away from zero', () => {
    expect(call('ROUND', 2.5, 0)).toBe(3)
    expect(call('ROUND', -2.5, 0)).toBe(-3)
    expect(call('ROUND', 0.5, 0)).toBe(1)
    expect(call('ROUND', -0.5, 0)).toBe(-1)
  })

  it('rounds to tens, hundreds, … with negative digits', () => {
    expect(call('ROUND', 1234, -2)).toBe(1200)
    expect(call('ROUND', 1250, -2)).toBe(1300)
    expect(call('ROUND', -1250, -2)).toBe(-1300)
    expect(call('ROUND', 49, -2)).toBe(0)
  })

  it('rounds decimals the way Excel does, despite binary fractions', () => {
    expect(call('ROUND', 12.345, 2)).toBe(12.35) // spec example: ROUND(£12.345, 2) → £12.35
    expect(call('ROUND', 1.005, 2)).toBe(1.01)
    expect(call('ROUND', 2.675, 2)).toBe(2.68)
    expect(call('ROUND', -1.005, 2)).toBe(-1.01)
    expect(call('ROUND', 1.2345, 3)).toBe(1.235)
  })

  it('leaves values that are already round alone', () => {
    expect(call('ROUND', 943.56, 2)).toBe(943.56)
    expect(call('ROUND', 7, 0)).toBe(7)
    expect(call('ROUND', 0.1 + 0.2, 2)).toBe(0.3)
  })

  it('never gives negative zero', () => {
    expect(Object.is(excelRound(-0.4, 0), 0)).toBe(true)
    expect(Object.is(excelRound(-49, -2), 0)).toBe(true)
  })

  it('ignores the fractional part of digits, like Excel', () => {
    expect(call('ROUND', 1.256, 1.9)).toBe(1.3)
  })
})

describe('IF', () => {
  it('picks the branch for the condition', () => {
    expect(call('IF', true, 1, 2)).toBe(1)
    expect(call('IF', false, 1, 2)).toBe(2)
    expect(call('IF', true, false, true)).toBe(false)
  })
})

describe('AND, OR, NOT', () => {
  it('AND is true only if all are', () => {
    expect(call('AND', true)).toBe(true)
    expect(call('AND', true, true, true)).toBe(true)
    expect(call('AND', true, false, true)).toBe(false)
  })

  it('OR is true if any is', () => {
    expect(call('OR', false)).toBe(false)
    expect(call('OR', false, false, true)).toBe(true)
    expect(call('OR', false, false)).toBe(false)
  })

  it('NOT gives the opposite', () => {
    expect(call('NOT', true)).toBe(false)
    expect(call('NOT', false)).toBe(true)
  })
})

describe('PMT', () => {
  // Exact values from Excel's closed form, -pv × r ÷ (1 − (1 + r)^−n), rounded
  // to the nearest double from a 60-digit calculation; Excel shows -943.56 and -1,467.53.
  it.each([
    [0.05 / 12, 60, 50000, -943.5616822005466],
    [0.08 / 12, 360, 200000, -1467.5291477587523],
    [0, 12, 1200, -100],
    [0.1, 1, 100, -110],
  ])('PMT(%f, %i, %f) = %f', (rate, periods, presentValue, expected) => {
    expect(Math.abs((call('PMT', rate, periods, presentValue) as number) - expected)).toBeLessThan(1e-9)
  })

  it('gives a negative payment for a positive loan and a positive one for a negative loan', () => {
    expect(excelPmt(0.01, 10, 1000)).toBeLessThan(0)
    expect(excelPmt(0.01, 10, -1000)).toBeGreaterThan(0)
  })

  it('handles a zero rate as -pv ÷ periods', () => {
    expect(excelPmt(0, 4, 1000)).toBe(-250)
    expect(excelPmt(0, 4, -1000)).toBe(250)
  })
})

describe('arityMessage', () => {
  it('is undefined when the count is right', () => {
    expect(arityMessage('ROUND', 2)).toBeUndefined()
    expect(arityMessage('SUM', 1)).toBeUndefined()
    expect(arityMessage('SUM', 30)).toBeUndefined()
    expect(arityMessage('SUMM', 0)).toBeUndefined()
  })

  it('explains fixed-arity functions with the spec wording', () => {
    expect(arityMessage('ROUND', 1)).toBe('`ROUND` needs 2 values: the number and how many decimal places.')
    expect(arityMessage('if', 2)).toBe('`IF` needs 3 values: a condition, a value if true and a value if false.')
    expect(arityMessage('ABS', 2)).toBe('`ABS` needs 1 value: the number.')
  })

  it('asks for at least one value for SUM, MIN, MAX, AND and OR', () => {
    expect(arityMessage('MAX', 0)).toBe('`MAX` needs at least 1 value.')
  })
})
