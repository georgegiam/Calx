// The words of the `format:` section (docs/formatting.md): bold, italic,
// underline, strikethrough, a text colour and a fill colour, and how numbers
// show (decimals, percent, brackets for negatives, thousands separators).
//
// Colours are named, not hex: `#` starts a comment in Calx, and names read
// better. Each hue comes plain, `light` and `dark`. Number formats are words
// too, not Excel codes like `#,##0.00`, for the same reasons.

/** How one format line changes a cell. A key that is absent leaves the cell as it was. */
export interface CellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  /** A colour name, like `red` or `light blue`; `null` is `no colour` (back to automatic). */
  color?: string | null
  /** A colour name; `null` is `no fill`. */
  fill?: string | null
}

/**
 * How one format line shows a number (money or a plain number). Kept apart
 * from `CellStyle` because it changes the text of a value, not how the cell
 * looks, and only makes sense for numbers. A key that is absent leaves it as
 * it was; with no key set, numbers show the default way (docs/formatting.md).
 */
export interface NumberFormat {
  /** Always exactly this many decimals, 0 to 10. */
  decimals?: number
  /** Times 100, with `%` after it. */
  percent?: boolean
  /** `false` leaves out the commas between thousands. */
  thousands?: boolean
  /** `brackets` shows `(£110)`; `minus` (the default) shows `−£110`. */
  negatives?: 'minus' | 'brackets'
}

/** The most decimals a number format can ask for; Excel's `ROUND` goes further, but no one reads more. */
export const MAX_DECIMALS = 10

export const FLAGS = ['bold', 'italic', 'underline', 'strikethrough'] as const
export type Flag = (typeof FLAGS)[number]

/** Hex colours (RRGGBB) by name. Shades follow Excel's palette, so the sheet and the download match. */
export const COLOURS: Record<string, string> = {
  black: '000000',
  white: 'FFFFFF',
  grey: '808080',
  'light grey': 'D9D9D9',
  'dark grey': '404040',
  red: 'E53935',
  'light red': 'FFC7CE',
  'dark red': '9C0006',
  orange: 'FB8C00',
  'light orange': 'FFE0B2',
  'dark orange': 'C65911',
  yellow: 'FFEB3B',
  'light yellow': 'FFF2CC',
  'dark yellow': '9C6500',
  green: '43A047',
  'light green': 'C6EFCE',
  'dark green': '006100',
  teal: '00897B',
  'light teal': 'B2DFDB',
  'dark teal': '00695C',
  blue: '1E88E5',
  'light blue': 'DDEBF7',
  'dark blue': '1F4E79',
  purple: '8E24AA',
  'light purple': 'E1BEE7',
  'dark purple': '5B2C6F',
  pink: 'EC407A',
  'light pink': 'F8BBD0',
  'dark pink': 'AD1457',
  brown: '8D6E63',
  'light brown': 'D7CCC8',
  'dark brown': '5D4037',
}

/** Hues in the order the toolbar shows them. */
export const HUES = ['grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown']

/** `gray` is spelt either way; `light gray` too. */
export const colourName = (words: string): string => words.toLowerCase().replace(/\bgray\b/, 'grey')

export const colourHex = (name: string): string | undefined => COLOURS[colourName(name)]

/** The words of number formats. */
const NUMBER_WORDS = ['decimal', 'decimals', 'percent', 'negatives', 'in', 'with', 'brackets', 'minus', 'thousands', 'separator']

/** Every word a style can be made of, for "Did you mean …?". */
export const STYLE_WORDS = [...FLAGS, 'not', 'no', 'fill', 'colour', 'color', 'text', 'light', 'dark', 'black', 'white', 'gray', ...HUES, ...NUMBER_WORDS]

const DECIMALS_EXAMPLE = 'Say how many decimals, like `2 decimals`.'
const NEGATIVES_EXAMPLE = 'Write `negatives in brackets`, or `negatives with minus` for a minus sign again.'
const THOUSANDS_EXAMPLE = 'Write `thousands separator`, or `no thousands separator` to leave the commas out.'

/**
 * Reads one style, like `bold`, `not italic`, `red`, `red text`, `fill light
 * yellow`, `no fill` or `no colour`, into `style`, or one number format, like
 * `2 decimals`, `percent`, `negatives in brackets` or `no thousands
 * separator`, into `number`. Gives back a message when the words are neither.
 *
 * Two outputs rather than one combined object, so `CellStyle` stays what it
 * always was for apps that only know about looks.
 */
export function readStyle(words: string[], style: CellStyle, number: NumberFormat): string | undefined {
  const lower = words.map((w) => w.toLowerCase())
  const text = lower.join(' ')
  const [first, ...rest] = lower

  const numberProblem = readNumberFormat(lower, number)
  if (numberProblem !== false) return numberProblem

  if ((FLAGS as readonly string[]).includes(first) && rest.length === 0) {
    style[first as Flag] = true
    return undefined
  }
  if (first === 'not') {
    if (rest.length === 1 && (FLAGS as readonly string[]).includes(rest[0])) {
      style[rest[0] as Flag] = false
      return undefined
    }
    return '`not` goes before `bold`, `italic`, `underline`, `strikethrough` or `percent`, like `not bold`.'
  }
  if (first === 'no') {
    if (text === 'no fill') style.fill = null
    else if (text === 'no colour' || text === 'no color') style.color = null
    else return 'Use `no fill` to take a fill away, `no colour` for the text colour, or `no thousands separator`.'
    return undefined
  }
  if (first === 'fill') {
    if (rest.length === 0) return 'Say which colour to fill with, like `fill light yellow`.'
    const name = colourName(rest.join(' '))
    if (!COLOURS[name]) return unknownColour(rest.join(' '))
    style.fill = name
    return undefined
  }
  // `red`, `red text`, `text red`.
  const colourWords = lower[0] === 'text' ? rest : lower.at(-1) === 'text' ? lower.slice(0, -1) : lower
  if (colourWords.length === 0) return 'Say which colour, like `red text`.'
  const name = colourName(colourWords.join(' '))
  if (COLOURS[name]) {
    style.color = name
    return undefined
  }
  const single = words.length === 1 ? closest(lower[0]) : undefined
  if (single) return `I don't know the style \`${words[0]}\`. Did you mean \`${single}\`?`
  if (colourWords.length > 1 || HUES.includes(colourWords[0]) || colourWords[0] === 'light' || colourWords[0] === 'dark') {
    return unknownColour(colourWords.join(' '))
  }
  return `I don't know the style \`${words.join(' ')}\`. Use ${STYLE_LIST}.`
}

const STYLE_LIST = '`bold`, `italic`, `underline`, `strikethrough`, a colour like `red`, `fill` and a colour, or a number format like `2 decimals` or `percent`'

/**
 * Reads a number format into `number`. Gives back `false` when the words
 * aren't about numbers at all, so `readStyle` goes on to try them as a style;
 * `undefined` when read; a message when they are a number format written wrong.
 */
function readNumberFormat(lower: string[], number: NumberFormat): string | undefined | false {
  const [first, ...rest] = lower
  const last = lower[lower.length - 1]
  const isDecimals = (word: string | undefined) => word === 'decimal' || word === 'decimals'

  // `2 decimals`, `1 decimal`. A number can only start a number format.
  if (/^\d/.test(first)) {
    if (rest.length === 1 && isDecimals(rest[0])) {
      if (!/^\d+$/.test(first) || Number(first) > MAX_DECIMALS) {
        return `The number of decimals is a whole number from 0 to ${MAX_DECIMALS}, like \`2 decimals\`.`
      }
      number.decimals = Number(first)
      return undefined
    }
    if (rest.length === 1 && distance(rest[0], 'decimals') <= 2) {
      return `I don't know the style \`${lower.join(' ')}\`. Did you mean \`${first} decimals\`?`
    }
    return `After \`${first}\` goes \`decimals\`, like \`${/^\d+$/.test(first) ? first : 2} decimals\`.`
  }
  if (first === 'percent') {
    if (rest.length > 0) return '`percent` goes on its own. Put other formats after a comma, like `percent, 1 decimal`.'
    number.percent = true
    return undefined
  }
  // `decimals` on its own, or `two decimals`.
  if (isDecimals(last)) return DECIMALS_EXAMPLE

  // Like `not bold`: undoes `percent` from an earlier line.
  if (first === 'not' && lower.length === 2 && rest[0] === 'percent') {
    number.percent = false
    return undefined
  }
  if (first === 'negatives' || first === 'negative') {
    const text = rest.join(' ')
    if (text === 'in brackets') number.negatives = 'brackets'
    else if (text === 'with minus') number.negatives = 'minus'
    else return NEGATIVES_EXAMPLE
    return undefined
  }
  // `thousands separator`, `no thousands separator`; `separators` is fine too.
  const on = first === 'thousands'
  if (on || (first === 'no' && rest[0] === 'thousands')) {
    const after = on ? rest : rest.slice(1)
    if (after.length !== 1 || (after[0] !== 'separator' && after[0] !== 'separators')) return THOUSANDS_EXAMPLE
    number.thousands = on
    return undefined
  }
  return false
}

/** A number format as Calx code, in a fixed order: `percent, 1 decimal, negatives in brackets`. */
function numberFormatParts(number: NumberFormat | undefined): string[] {
  const parts: string[] = []
  if (!number) return parts
  if (number.percent === true) parts.push('percent')
  if (number.percent === false) parts.push('not percent')
  if (number.decimals !== undefined) parts.push(`${number.decimals} ${number.decimals === 1 ? 'decimal' : 'decimals'}`)
  if (number.negatives) parts.push(`negatives ${number.negatives === 'brackets' ? 'in brackets' : 'with minus'}`)
  if (number.thousands !== undefined) parts.push(number.thousands ? 'thousands separator' : 'no thousands separator')
  return parts
}

function unknownColour(written: string): string {
  return `I don't know the colour \`${written}\`. Use ${HUES.join(', ')}, black or white, with \`light\` or \`dark\` in front if you like.`
}

function closest(word: string): string | undefined {
  // Inline so this file needs nothing from the checker.
  let best: string | undefined
  let bestDistance = Infinity
  const allowed = Math.min(2, Math.floor(word.length / 3))
  for (const candidate of [...FLAGS, ...HUES, 'black', 'white', 'percent']) {
    const d = distance(word, candidate)
    if (d <= allowed && d < bestDistance) {
      best = candidate
      bestDistance = d
    }
  }
  return best
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)))
    prev = row
  }
  return prev[b.length]
}

/**
 * A style as Calx code, in a fixed order: `bold, italic, red, fill light
 * yellow`. A number format, if given, comes first: `2 decimals, bold`.
 */
export function styleText(style: CellStyle, number?: NumberFormat): string {
  const parts: string[] = numberFormatParts(number)
  for (const flag of FLAGS) if (style[flag] === true) parts.push(flag)
  for (const flag of FLAGS) if (style[flag] === false) parts.push(`not ${flag}`)
  if (style.color === null) parts.push('no colour')
  else if (style.color) parts.push(style.color)
  if (style.fill === null) parts.push('no fill')
  else if (style.fill) parts.push(`fill ${style.fill}`)
  return parts.join(', ')
}

/** `over` on top of `under`: what `over` sets wins. */
export function mergeStyles(under: CellStyle | undefined, over: CellStyle): CellStyle {
  const merged: CellStyle = { ...under }
  for (const [key, value] of Object.entries(over) as [keyof CellStyle, CellStyle[keyof CellStyle]][]) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value
  }
  return merged
}

/** `over` on top of `under`, like `mergeStyles`: what `over` sets wins, key by key. */
export function mergeNumberFormats(under: NumberFormat | undefined, over: NumberFormat): NumberFormat {
  const merged: NumberFormat = { ...under }
  for (const [key, value] of Object.entries(over) as [keyof NumberFormat, NumberFormat[keyof NumberFormat]][]) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value
  }
  return merged
}

/** True when the style changes nothing that shows. */
export function isPlain(style: CellStyle | undefined): boolean {
  if (!style) return true
  return FLAGS.every((f) => !style[f]) && !style.color && !style.fill
}
