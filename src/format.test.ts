import { describe, expect, it } from 'vitest'
import type { Unit } from './index.ts'
import { formatMonth, formatValue } from './format.ts'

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

describe('formatMonth', () => {
  it('turns YYYY-MM into a short month and year', () => {
    expect(formatMonth('2027-01')).toBe('Jan 2027')
    expect(formatMonth('2028-12')).toBe('Dec 2028')
  })
})
