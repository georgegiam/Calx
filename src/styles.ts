// The words of the `format:` section (docs/formatting.md): bold, italic,
// underline, strikethrough, a text colour and a fill colour.
//
// Colours are named, not hex: `#` starts a comment in Calx, and names read
// better. Each hue comes plain, `light` and `dark`.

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

/** Every word a style can be made of, for "Did you mean …?". */
export const STYLE_WORDS = [...FLAGS, 'not', 'no', 'fill', 'colour', 'color', 'text', 'light', 'dark', 'black', 'white', 'gray', ...HUES]

/**
 * Reads one style, like `bold`, `not italic`, `red`, `red text`, `fill light
 * yellow`, `no fill` or `no colour`, into `style`. Gives back a message when
 * the words aren't a style.
 */
export function readStyle(words: string[], style: CellStyle): string | undefined {
  const lower = words.map((w) => w.toLowerCase())
  const text = lower.join(' ')
  const [first, ...rest] = lower

  if ((FLAGS as readonly string[]).includes(first) && rest.length === 0) {
    style[first as Flag] = true
    return undefined
  }
  if (first === 'not') {
    if (rest.length === 1 && (FLAGS as readonly string[]).includes(rest[0])) {
      style[rest[0] as Flag] = false
      return undefined
    }
    return '`not` goes before `bold`, `italic`, `underline` or `strikethrough`, like `not bold`.'
  }
  if (first === 'no') {
    if (text === 'no fill') style.fill = null
    else if (text === 'no colour' || text === 'no color') style.color = null
    else return 'Use `no fill` to take a fill away, or `no colour` for the text colour.'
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

const STYLE_LIST = '`bold`, `italic`, `underline`, `strikethrough`, a colour like `red`, or `fill` and a colour'

function unknownColour(written: string): string {
  return `I don't know the colour \`${written}\`. Use ${HUES.join(', ')}, black or white, with \`light\` or \`dark\` in front if you like.`
}

function closest(word: string): string | undefined {
  // Inline so this file needs nothing from the checker.
  let best: string | undefined
  let bestDistance = Infinity
  const allowed = Math.min(2, Math.floor(word.length / 3))
  for (const candidate of [...FLAGS, ...HUES, 'black', 'white']) {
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

/** A style as Calx code, in a fixed order: `bold, italic, red, fill light yellow`. */
export function styleText(style: CellStyle): string {
  const parts: string[] = []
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

/** True when the style changes nothing that shows. */
export function isPlain(style: CellStyle | undefined): boolean {
  if (!style) return true
  return FLAGS.every((f) => !style[f]) && !style.color && !style.fill
}
