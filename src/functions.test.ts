import { describe, expect, it } from 'vitest'
import {
  arityMessage,
  CalcError,
  excelEdate,
  excelEomonth,
  excelFv,
  excelIrr,
  excelNpv,
  excelPmt,
  excelPv,
  excelRate,
  excelRound,
  FUNCTION_NAMES,
  FUNCTIONS,
  type FunctionDef,
  generalText,
  lookupFunction,
  type Value,
} from './functions.ts'
import { dateText, dayNumber } from './lexer.ts'

const call = (name: string, ...args: Value[]): Value => lookupFunction(name)!.evaluate(args)

/** The message of the CalcError `work` throws. */
function calcError(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    if (error instanceof CalcError) return error.message
    throw error
  }
  throw new Error('Expected a CalcError.')
}

const day = (year: number, month: number, d: number): number => dayNumber(year, month, d)!

describe('the registry', () => {
  it('has every function from the spec', () => {
    expect(FUNCTION_NAMES).toEqual([
      ...['SUM', 'MIN', 'MAX', 'AVERAGE', 'COUNT', 'ABS', 'ROUND', 'IF', 'AND', 'OR', 'NOT', 'PMT'],
      ...['YEAR', 'MONTH', 'DAY', 'SAMEMONTH', 'TODAY'],
      ...['CONCAT', 'LEFT', 'RIGHT', 'MID', 'LEN', 'UPPER', 'LOWER', 'TRIM', 'CONTAINS'],
      ...['MEDIAN', 'ROUNDUP', 'ROUNDDOWN', 'MOD', 'COUNTA'],
      ...['FV', 'PV', 'NPV', 'IRR', 'RATE'],
      ...['EDATE', 'EOMONTH', 'DAYS'],
    ])
  })

  it('gives every entry an arity, a unit rule and an implementation', () => {
    for (const name of FUNCTION_NAMES) {
      const fn: FunctionDef = FUNCTIONS[name]
      expect(fn.arity.min).toBeGreaterThanOrEqual(name === 'TODAY' ? 0 : 1)
      expect(fn.arity.max).toBeGreaterThanOrEqual(fn.arity.min)
      expect(fn.unitRule.result).toMatch(/^(bool|same|number|date|text)$/)
      expect(typeof fn.evaluate).toBe('function')
      // Fixed-arity functions explain their values in the "needs N values" message.
      if (fn.arity.max === 0) {
        expect(fn.unitRule.params).toHaveLength(0)
      } else if (fn.arity.max !== Infinity) {
        expect(fn.describe).toBeTruthy()
        expect(fn.unitRule.params).toHaveLength(fn.arity.max)
        expect(fn.unitRule.rest).toBeUndefined()
      } else {
        // Values before the repeated ones are all needed: NPV's rate.
        expect(fn.unitRule.params.length).toBeLessThan(fn.arity.min)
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

  it('text functions take text; CONCAT takes anything', () => {
    expect(FUNCTIONS.CONCAT.unitRule).toEqual({ params: [], rest: 'any', result: 'text' })
    expect(FUNCTIONS.LEFT.unitRule).toEqual({ params: ['text', 'plain'], result: 'text' })
    expect(FUNCTIONS.LEN.unitRule).toEqual({ params: ['text'], result: 'number' })
    expect(FUNCTIONS.CONTAINS.unitRule).toEqual({ params: ['text', 'text'], result: 'bool' })
  })

  it('MOD keeps the unit of x and takes a plain divisor or one of the same unit', () => {
    expect(FUNCTIONS.MOD.unitRule).toEqual({ params: ['same', 'plainOrSame'], same: 'numeric', result: 'same' })
  })

  it('FV, PV and NPV give the unit of the payments; IRR and RATE give a plain rate', () => {
    expect(FUNCTIONS.FV.unitRule).toEqual({ params: ['plain', 'plain', 'same', 'same'], same: 'numeric', result: 'same' })
    expect(FUNCTIONS.PV.unitRule).toEqual({ params: ['plain', 'plain', 'same'], same: 'numeric', result: 'same' })
    expect(FUNCTIONS.NPV.unitRule).toEqual({ params: ['plain'], rest: 'same', same: 'numeric', result: 'same' })
    expect(FUNCTIONS.IRR.unitRule.result).toBe('number')
    expect(FUNCTIONS.RATE.unitRule).toEqual({ params: ['plain', 'same', 'same'], same: 'numeric', result: 'number' })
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

  it('says which values are optional', () => {
    expect(arityMessage('LEFT', 0)).toBe('`LEFT` needs 1 or 2 values: the text and how many characters (1 if left out).')
    expect(arityMessage('LEFT', 3)).toBe('`LEFT` needs 1 or 2 values: the text and how many characters (1 if left out).')
    expect(arityMessage('LEFT', 1)).toBeUndefined()
    expect(arityMessage('FV', 2)).toBe(
      '`FV` needs 3 or 4 values: the rate, the number of periods, the payment per period and the amount at the start (0 if left out).',
    )
    expect(arityMessage('FV', 4)).toBeUndefined()
  })

  it('describes the values of functions taking two or more', () => {
    expect(arityMessage('NPV', 1)).toBe(
      '`NPV` needs at least 2 values: the rate and the cash flows, or the rate and a column like `NPV(8%, project.cash_flow)`.',
    )
  })
})

// Expected values below are what Excel gives for the formula in the comment.

describe('text', () => {
  it('CONCAT joins values as Excel shows them', () => {
    expect(call('CONCAT', 'Order ', 12, ': ', true)).toBe('Order 12: TRUE') // =CONCAT("Order ",12,": ",TRUE)
    expect(call('CONCAT', 'a')).toBe('a')
  })

  it('shows numbers in General format', () => {
    expect(generalText(1 / 3)).toBe('0.333333333333333') // ="x"&1/3 → x0.333333333333333
    expect(generalText(1234.5)).toBe('1234.5') // ="x"&1234.5
    expect(generalText(0.1 + 0.2)).toBe('0.3') // ="x"&(0.1+0.2)
    expect(generalText(-2.5)).toBe('-2.5')
    expect(generalText(100)).toBe('100')
    expect(generalText(0)).toBe('0')
    expect(generalText(123456789012345678)).toBe('1.23456789012346E+17') // ="x"&123456789012345678
    expect(generalText(1e-10)).toBe('1E-10') // ="x"&1E-10
  })

  it('LEFT, RIGHT and MID take characters from the text', () => {
    expect(call('LEFT', 'Sale Price', 4)).toBe('Sale') // =LEFT("Sale Price",4)
    expect(call('LEFT', 'Sweden')).toBe('S') // =LEFT("Sweden")
    expect(call('RIGHT', 'Sale Price', 5)).toBe('Price') // =RIGHT("Sale Price",5)
    expect(call('RIGHT', 'Stock Number')).toBe('r') // =RIGHT("Stock Number")
    expect(call('RIGHT', 'abc', 0)).toBe('') // =RIGHT("abc",0)
    expect(call('LEFT', 'abc', 10)).toBe('abc') // =LEFT("abc",10)
    expect(call('MID', 'Fluid Flow', 1, 5)).toBe('Fluid') // =MID("Fluid Flow",1,5)
    expect(call('MID', 'Fluid Flow', 7, 20)).toBe('Flow') // =MID("Fluid Flow",7,20)
    expect(call('MID', 'Fluid Flow', 20, 5)).toBe('') // =MID("Fluid Flow",20,5)
    expect(call('LEFT', 'abcdef', 2.9)).toBe('ab') // =LEFT("abcdef",2.9)
  })

  it('reports what Excel gives #VALUE! for', () => {
    expect(calcError(() => call('LEFT', 'abc', -1))).toBe('`LEFT` needs a number of characters of 0 or more.') // =LEFT("abc",-1) → #VALUE!
    expect(calcError(() => call('MID', 'abc', 0, 1))).toBe('`MID` needs a start position of 1 or more.') // =MID("abc",0,1) → #VALUE!
  })

  it('LEN counts characters', () => {
    expect(call('LEN', 'Phoenix, AZ')).toBe(11) // =LEN("Phoenix, AZ")
    expect(call('LEN', '')).toBe(0) // =LEN("")
    expect(call('LEN', '  One   ')).toBe(8) // =LEN("  One   ")
  })

  it('UPPER, LOWER and TRIM', () => {
    expect(call('UPPER', 'total')).toBe('TOTAL') // =UPPER("total")
    expect(call('LOWER', 'E. E. Cummings')).toBe('e. e. cummings') // =LOWER("E. E. Cummings")
    expect(call('TRIM', ' First Quarter   Earnings ')).toBe('First Quarter Earnings') // =TRIM(" First Quarter   Earnings ")
    expect(call('TRIM', '   ')).toBe('') // =TRIM("   ")
  })

  it('CONTAINS ignores case', () => {
    expect(call('CONTAINS', 'Coffee beans', 'BEAN')).toBe(true) // =ISNUMBER(SEARCH("BEAN","Coffee beans"))
    expect(call('CONTAINS', 'Coffee beans', 'tea')).toBe(false) // =ISNUMBER(SEARCH("tea","Coffee beans"))
    expect(call('CONTAINS', 'anything', '')).toBe(true) // =ISNUMBER(SEARCH("","anything"))
  })
})

describe('numbers', () => {
  it('MEDIAN finds the middle value', () => {
    expect(call('MEDIAN', 1, 2, 3, 4, 5)).toBe(3) // =MEDIAN(1,2,3,4,5)
    expect(call('MEDIAN', 1, 2, 3, 4, 5, 6)).toBe(3.5) // =MEDIAN(1,2,3,4,5,6)
    expect(call('MEDIAN', 9, 1, 5)).toBe(5) // =MEDIAN(9,1,5)
  })

  it('ROUNDUP goes away from zero', () => {
    expect(call('ROUNDUP', 3.2, 0)).toBe(4) // =ROUNDUP(3.2,0)
    expect(call('ROUNDUP', 76.9, 0)).toBe(77) // =ROUNDUP(76.9,0)
    expect(call('ROUNDUP', 3.14159, 3)).toBe(3.142) // =ROUNDUP(3.14159,3)
    expect(call('ROUNDUP', -3.14159, 1)).toBe(-3.2) // =ROUNDUP(-3.14159,1)
    expect(call('ROUNDUP', 31415.92654, -2)).toBe(31500) // =ROUNDUP(31415.92654,-2)
    expect(call('ROUNDUP', 0.1 + 0.2, 1)).toBe(0.3) // =ROUNDUP(0.1+0.2,1): 15 digits, so not 0.4
  })

  it('ROUNDDOWN goes towards zero', () => {
    expect(call('ROUNDDOWN', 3.2, 0)).toBe(3) // =ROUNDDOWN(3.2,0)
    expect(call('ROUNDDOWN', 76.9, 0)).toBe(76) // =ROUNDDOWN(76.9,0)
    expect(call('ROUNDDOWN', 3.14159, 3)).toBe(3.141) // =ROUNDDOWN(3.14159,3)
    expect(call('ROUNDDOWN', -3.14159, 1)).toBe(-3.1) // =ROUNDDOWN(-3.14159,1)
    expect(call('ROUNDDOWN', 31415.92654, -2)).toBe(31400) // =ROUNDDOWN(31415.92654,-2)
  })

  it('MOD takes the sign of the divisor', () => {
    expect(call('MOD', 3, 2)).toBe(1) // =MOD(3,2)
    expect(call('MOD', -3, 2)).toBe(1) // =MOD(-3,2)
    expect(call('MOD', 3, -2)).toBe(-1) // =MOD(3,-2)
    expect(call('MOD', -3, -2)).toBe(-1) // =MOD(-3,-2)
    expect(call('MOD', 10, 5)).toBe(0) // =MOD(10,5)
  })

  it('MOD by zero is an error', () => {
    expect(calcError(() => call('MOD', 3, 0))).toBe("`MOD` can't divide by zero.") // =MOD(3,0) → #DIV/0!
  })
})

describe('finance', () => {
  it('FV', () => {
    expect(excelFv(0.12 / 12, 12, -1000)).toBeCloseTo(12682.503013, 6) // =FV(0.12/12,12,-1000) → 12682.50
    expect(excelFv(0.06 / 12, 10, -200, -500)).toBeCloseTo(2571.175348, 6) // =FV(0.06/12,10,-200,-500) → 2571.18
    expect(excelFv(0, 12, -100, -1000)).toBe(2200) // =FV(0,12,-100,-1000)
    expect(call('FV', 0.1, 2, -100)).toBeCloseTo(210, 9) // =FV(10%,2,-100)
  })

  it('PV', () => {
    expect(excelPv(0.08 / 12, 12 * 20, 500)).toBeCloseTo(-59777.145851, 6) // =PV(0.08/12,12*20,500) → -59777.15
    expect(excelPv(0, 12, -100)).toBe(1200) // =PV(0,12,-100)
  })

  it('NPV discounts the first value by one period', () => {
    expect(excelNpv(0.1, [-10000, 3000, 4200, 6800])).toBeCloseTo(1188.443412, 6) // =NPV(10%,-10000,3000,4200,6800) → 1188.44
    expect(call('NPV', 0.08, 8000, 9200, 10000, 12000, 14500)).toBeCloseTo(41922.061555, 6) // =NPV(8%,8000,9200,10000,12000,14500) → 41922.06
  })

  it('IRR', () => {
    expect(excelIrr([-1000, 300, 400, 500])).toBeCloseTo(0.0889633947, 9) // =IRR({-1000,300,400,500}) → 0.0889633947
    expect(excelIrr([-70000, 12000, 15000, 18000, 21000])).toBeCloseTo(-0.0212448483, 9) // =IRR({-70000,12000,15000,18000,21000}) → -2.1%
    expect(excelIrr([-70000, 12000, 15000, 18000, 21000, 26000])).toBeCloseTo(0.086630948, 9) // =IRR({-70000,12000,15000,18000,21000,26000}) → 8.7%
  })

  it('IRR needs money out and money in', () => {
    expect(calcError(() => excelIrr([100, 200]))).toBe('`IRR` needs at least one negative and one positive cash flow.') // =IRR({100,200}) → #NUM!
  })

  it('IRR reports when 20 tries find no rate', () => {
    expect(calcError(() => excelIrr([-1, ...new Array<number>(19).fill(0), 1e12]))).toBe(
      "`IRR` couldn't find a rate in 20 tries. Excel stops after 20 tries too and gives #NUM!.",
    )
  })

  it('RATE', () => {
    expect(excelRate(4 * 12, -200, 8000)).toBeCloseTo(0.0077014725, 9) // =RATE(4*12,-200,8000) → 0.77% (1% to 0 places)
    expect(excelRate(60, excelPmt(0.05 / 12, 60, 50000), 50000) * 12).toBeCloseTo(0.05, 12) // =RATE(60,PMT(5%/12,60,50000),50000)*12 → 5%
    expect(excelRate(12, -100, 1200)).toBeCloseTo(0, 12) // =RATE(12,-100,1200) → 0
  })

  it('RATE reports when there is no rate', () => {
    // =RATE(12,100,1200) → #NUM!
    expect(calcError(() => excelRate(12, 100, 1200))).toBe(
      "`RATE` couldn't find a rate in 20 tries. Check the payment and the amount borrowed have opposite signs, like `RATE(60, −£943.56, £50,000)`.",
    )
  })
})

describe('more dates', () => {
  it('EDATE keeps the day where the month has it', () => {
    expect(dateText(excelEdate(day(2011, 1, 15), 1))).toBe('15 Feb 2011') // =EDATE(DATE(2011,1,15),1)
    expect(dateText(excelEdate(day(2011, 1, 15), -1))).toBe('15 Dec 2010') // =EDATE(DATE(2011,1,15),-1)
    expect(dateText(excelEdate(day(2011, 1, 15), 2))).toBe('15 Mar 2011') // =EDATE(DATE(2011,1,15),2)
    expect(dateText(excelEdate(day(2027, 1, 31), 1))).toBe('28 Feb 2027') // =EDATE(DATE(2027,1,31),1)
    expect(dateText(excelEdate(day(2028, 1, 31), 1))).toBe('29 Feb 2028') // =EDATE(DATE(2028,1,31),1)
    expect(dateText(excelEdate(day(2027, 3, 31), -13))).toBe('28 Feb 2026') // =EDATE(DATE(2027,3,31),-13)
    expect(dateText(excelEdate(day(2027, 3, 16), 1.9))).toBe('16 Apr 2027') // =EDATE(DATE(2027,3,16),1.9)
  })

  it('EOMONTH gives the last day of the month', () => {
    expect(dateText(excelEomonth(day(2011, 1, 1), 1))).toBe('28 Feb 2011') // =EOMONTH(DATE(2011,1,1),1)
    expect(dateText(excelEomonth(day(2011, 1, 1), -3))).toBe('31 Oct 2010') // =EOMONTH(DATE(2011,1,1),-3)
    expect(dateText(excelEomonth(day(2027, 12, 5), 0))).toBe('31 Dec 2027') // =EOMONTH(DATE(2027,12,5),0)
    expect(dateText(excelEomonth(day(2028, 1, 31), 1))).toBe('29 Feb 2028') // =EOMONTH(DATE(2028,1,31),1)
  })

  it('DAYS counts the days from start to end', () => {
    expect(call('DAYS', day(2021, 3, 15), day(2021, 2, 1))).toBe(42) // =DAYS("15-MAR-2021","1-FEB-2021")
    expect(call('DAYS', day(2021, 2, 1), day(2021, 3, 15))).toBe(-42) // =DAYS("1-FEB-2021","15-MAR-2021")
  })
})
