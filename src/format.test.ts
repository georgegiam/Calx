import { describe, expect, it } from 'vitest'
import type { FormatResult, Unit } from './index.ts'
import { formatCell, formatMonth, formatValue, numberFormatFor } from './format.ts'

const gbp: Unit = { kind: 'money', currency: 'GBP' }
const usd: Unit = { kind: 'money', currency: 'USD' }
const eur: Unit = { kind: 'money', currency: 'EUR' }
const num: Unit = { kind: 'number' }
const bool: Unit = { kind: 'bool' }

describe('formatValue', () => {
  it('shows whole money with no pence', () => {
    expect(formatValue(1234, gbp)).toEqual({ text: '£1,234', negative: false })
  })

  it('shows money with pence to 2 places', () => {
    expect(formatValue(3307.5, gbp).text).toBe('£3,307.50')
    expect(formatValue(9958.225, gbp).text).toBe('£9,958.23')
  })

  it('puts a minus sign before the currency and flags negatives', () => {
    expect(formatValue(-110, gbp)).toEqual({ text: '−£110', negative: true })
  })

  it('uses $ and € for USD and EUR', () => {
    expect(formatValue(27440, usd).text).toBe('$27,440')
    expect(formatValue(-943.5616822005466, eur)).toEqual({ text: '−€943.56', negative: true })
  })

  it('shows plain numbers with thousands separators and at most 2 decimals', () => {
    expect(formatValue(1234.5678, num)).toEqual({ text: '1,234.57', negative: false })
    expect(formatValue(220.5, num).text).toBe('220.5')
    expect(formatValue(210, num).text).toBe('210')
    expect(formatValue(-1234.5, num)).toEqual({ text: '−1,234.5', negative: true })
  })

  it('shows a percent input as the plain number it is (0.05, not 5%)', () => {
    expect(formatValue(0.05, num).text).toBe('0.05')
  })

  it('does not show tiny negatives as −0', () => {
    expect(formatValue(-0.001, num)).toEqual({ text: '0', negative: false })
    expect(formatValue(-0.001, gbp)).toEqual({ text: '£0', negative: false })
  })

  it('shows true/false as text', () => {
    expect(formatValue(true, bool)).toEqual({ text: 'true', negative: false })
    expect(formatValue(false, bool)).toEqual({ text: 'false', negative: false })
  })

  it('shows an empty cell as —', () => {
    expect(formatValue(null, gbp)).toEqual({ text: '—', negative: false })
  })
})

describe('formatValue with a number format', () => {
  const text: Unit = { kind: 'text' }

  it('shows exactly the decimals asked for, rounding halves away from zero', () => {
    expect(formatValue(1234, gbp, { decimals: 2 }).text).toBe('£1,234.00')
    expect(formatValue(3307.5, gbp, { decimals: 0 }).text).toBe('£3,308')
    expect(formatValue(-2.5, num, { decimals: 0 })).toEqual({ text: '−3', negative: true })
    expect(formatValue(1.005, num, { decimals: 2 }).text).toBe('1.01')
    expect(formatValue(0.123456789, num, { decimals: 4 }).text).toBe('0.1235')
    expect(formatValue(1.5, num, { decimals: 3 }).text).toBe('1.500')
  })

  it('does not show a value that rounds to zero as negative', () => {
    expect(formatValue(-0.4, gbp, { decimals: 0 })).toEqual({ text: '£0', negative: false })
  })

  it('shows percent as ×100 with %, with no decimals unless asked (Excel `0%`)', () => {
    expect(formatValue(0.05, num, { percent: true }).text).toBe('5%')
    expect(formatValue(0.1234, num, { percent: true }).text).toBe('12%')
    expect(formatValue(0.1234, num, { percent: true, decimals: 1 }).text).toBe('12.3%')
    expect(formatValue(-0.025, num, { percent: true, decimals: 1 })).toEqual({ text: '−2.5%', negative: true })
    expect(formatValue(12.5, num, { percent: true }).text).toBe('1,250%')
  })

  it('puts negatives in brackets, or uses a minus sign', () => {
    expect(formatValue(-110, gbp, { negatives: 'brackets' })).toEqual({ text: '(£110)', negative: true })
    expect(formatValue(110, gbp, { negatives: 'brackets' }).text).toBe('£110')
    expect(formatValue(-0.05, num, { percent: true, negatives: 'brackets' }).text).toBe('(5%)')
    expect(formatValue(-110, gbp, { negatives: 'minus' }).text).toBe('−£110')
  })

  it('can leave out thousands separators', () => {
    expect(formatValue(1234567.891, num, { thousands: false }).text).toBe('1234567.89')
    expect(formatValue(1234567, gbp, { thousands: false, decimals: 2 }).text).toBe('£1234567.00')
    expect(formatValue(1234567, gbp, { thousands: true }).text).toBe('£1,234,567')
  })

  it('keeps the default decimals when only other keys are set', () => {
    expect(formatValue(3307.5, gbp, { negatives: 'brackets' }).text).toBe('£3,307.50')
    expect(formatValue(220.5, num, { thousands: false }).text).toBe('220.5')
  })

  it('is exactly the default with no format or an empty one', () => {
    for (const [value, unit] of [
      [1234, gbp],
      [3307.5, gbp],
      [-943.5616822005466, eur],
      [1234.5678, num],
      [-0.001, num],
      [0.05, num],
    ] as [number, Unit][]) {
      expect(formatValue(value, unit, {})).toEqual(formatValue(value, unit))
      expect(formatValue(value, unit, { decimals: undefined })).toEqual(formatValue(value, unit))
    }
  })

  it('leaves text, true/false, dates and empty cells alone', () => {
    expect(formatValue('Hotel', text, { decimals: 2 }).text).toBe('Hotel')
    expect(formatValue(true, bool, { percent: true }).text).toBe('true')
    expect(formatValue(null, gbp, { decimals: 2 }).text).toBe('—')
    expect(formatCell(undefined, gbp, { decimals: 2 }).text).toBe('')
    expect(formatCell(1.5, num, { decimals: 0 }).text).toBe('2')
  })
})

describe('numberFormatFor', () => {
  const line = (f: Partial<FormatResult> & { target: string }): FormatResult => ({ line: 1, style: {}, ...f })

  it('is undefined when no line has a number format', () => {
    expect(numberFormatFor([line({ target: 'price', style: { bold: true } })], 'price')).toBeUndefined()
    expect(numberFormatFor([], 'price')).toBeUndefined()
  })

  it('merges the lines for a value in source order, later lines winning key by key', () => {
    const formats = [
      line({ target: 'rate', number: { percent: true, decimals: 2 } }),
      line({ target: 'other', number: { decimals: 5 } }),
      line({ target: 'rate', number: { decimals: 1 } }),
    ]
    expect(numberFormatFor(formats, 'rate')).toEqual({ percent: true, decimals: 1 })
  })

  it('uses a value line with `where` only when it picked the value', () => {
    expect(numberFormatFor([line({ target: 'total', number: { negatives: 'brackets' }, picked: [false] })], 'total')).toBeUndefined()
    expect(numberFormatFor([line({ target: 'total', number: { negatives: 'brackets' }, picked: [true] })], 'total')).toEqual({ negatives: 'brackets' })
  })

  it('applies table and column lines to a cell, honouring the rows a `where` picked', () => {
    const formats = [
      line({ target: 'costs', number: { decimals: 0 } }),
      line({ target: 'costs', column: 'amount', number: { decimals: 2 } }),
      line({ target: 'costs', column: 'amount', number: { negatives: 'brackets' }, picked: [false, true] }),
      line({ target: 'costs', column: 'share', number: { percent: true } }),
    ]
    expect(numberFormatFor(formats, 'costs', 'amount', 0)).toEqual({ decimals: 2 })
    expect(numberFormatFor(formats, 'costs', 'amount', 1)).toEqual({ decimals: 2, negatives: 'brackets' })
    expect(numberFormatFor(formats, 'costs', 'share', 0)).toEqual({ decimals: 0, percent: true })
    expect(numberFormatFor(formats, 'costs', 'count', 0)).toEqual({ decimals: 0 })
  })

  it('honours the months a `where` picked for a monthly value', () => {
    const formats = [line({ target: 'cash', number: { negatives: 'brackets' }, picked: [false, true, true] })]
    expect(numberFormatFor(formats, 'cash', undefined, 0)).toBeUndefined()
    expect(numberFormatFor(formats, 'cash', undefined, 2)).toEqual({ negatives: 'brackets' })
  })
})

describe('formatMonth', () => {
  it('turns YYYY-MM into a short month and year', () => {
    expect(formatMonth('2027-01')).toBe('Jan 2027')
    expect(formatMonth('2028-12')).toBe('Dec 2028')
  })
})
