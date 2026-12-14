import { describe, expect, it } from 'vitest'
import { closestName, editDistance } from './suggest.ts'

describe('editDistance', () => {
  it.each([
    ['', '', 0],
    ['abc', '', 3],
    ['revnue', 'revenue', 1],
    ['kitten', 'sitting', 3],
    ['price', 'price', 0],
  ])('%s → %s is %i', (a, b, distance) => {
    expect(editDistance(a, b)).toBe(distance)
  })
})

describe('closestName', () => {
  const names = ['price', 'revenue', 'costs', 'month_number']

  it('suggests a close spelling', () => {
    expect(closestName('revnue', names)).toBe('revenue')
    expect(closestName('cost', names)).toBe('costs')
    expect(closestName('month_numbr', names)).toBe('month_number')
  })

  it('prefers a name that differs only in case', () => {
    expect(closestName('Revenue', names)).toBe('revenue')
    expect(closestName('PRICE', ['prices', 'price'])).toBe('price')
  })

  it('gives nothing when no name is close', () => {
    expect(closestName('zzz', names)).toBeUndefined()
    expect(closestName('wages', names)).toBeUndefined()
  })

  it('never guesses for very short names', () => {
    expect(closestName('x', ['a', 'b'])).toBeUndefined()
    expect(closestName('ab', ['a', 'b'])).toBeUndefined()
  })

  it('breaks ties by order', () => {
    expect(closestName('cats', ['bats', 'hats'])).toBe('bats')
  })

  it('takes a number of edits allowed', () => {
    expect(closestName('cost', names, 0)).toBeUndefined()
    expect(closestName('PRICE', names, 0)).toBe('price')
    expect(closestName('revnue', names, 1)).toBe('revenue')
    expect(closestName('rvnue', names, 1)).toBeUndefined()
    expect(closestName('rvnue', names, 2)).toBe('revenue')
  })
})
