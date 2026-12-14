# Formatting: the `format:` section

> Status: built. Added after Calx version 2 ([version 2](language-v2.md)).

Calx models can say how their cells look: bold, italic, underline, strikethrough, a text colour and a fill colour, and how numbers show: decimals, percent, brackets for negatives and thousands separators. Formatting lives in its own section at the end of the model, like CSS lives apart from HTML, so formulas stay easy to read. Apps show it with the results (see [In apps and Excel](#in-apps-and-excel)).

```
model "Conference budget"

table conferences(name, budget, spent):
  row("Fintech Forum", £4,000, £3,180)
  row("Data Summit",   £3,000, £3,240)

  left = budget − spent

summary:
  total_left = SUM(conferences.left)

format:
  conferences.name:            bold
  conferences where left < 0:  red, fill light red
  total_left:                  bold, underline, fill yellow
```

Here every conference name is bold, the Data Summit row (over budget) is red on light red, and `total_left` is bold, underlined and yellow.

## Where it goes

`format:` is the **last** section, after `checks:`, and appears at most once. Each line is

```
target: style, style, …
```

## What a line formats

| Target | Formats |
|---|---|
| `price` (an input or summary value) | its name and value |
| `cash` (a monthly value) | its name and every month |
| `conferences` (a table) | every row of the table, including row-check columns |
| `conferences.budget` | that column, in every row (not its header) |

Any target can be followed by **`where` and a condition**, like in `SUM(… where …)`:

- For a table or `table.column`, `where` picks rows, and bare names are that table's columns: `conferences where left < 0`, `expenses.amount where amount > £1,000`.
- For a monthly value, `where` picks months: `cash where cash < 0`, `revenue where month_number > 6`.
- For an input or summary value, the line applies only while the condition is true: `total_left where total_left < 0: red`.

The condition must be true or false, and may use anything a check could use in the same place.

❌ `conferences where budget: red`
> After `where` goes something true or false, but this is money.

❌ `conferences.nme: bold`
> The table `conferences` has no column called `nme`. Did you mean `name`?

❌ `total.amount: bold`
> `total` is a summary value, not a table, so it has no columns.

## Styles

Separate styles with commas.

| You write | It does |
|---|---|
| `bold`, `italic`, `underline`, `strikethrough` | turns that on |
| `not bold`, `not italic`, … | turns it off again (to undo an earlier line) |
| `red`, `red text`, `text red` | text colour |
| `fill light yellow` | cell colour |
| `no colour` (or `no color`) | text colour back to automatic |
| `no fill` | cell colour back to none |

❌ `total: bolt`
> I don't know the style `bolt`. Did you mean `bold`?

❌ `total: fill`
> Say which colour to fill with, like `fill light yellow`.

### Colours

Colours are names, not hex codes (`#` starts a comment in Calx):

grey, red, orange, yellow, green, teal, blue, purple, pink, brown — each also `light …` and `dark …` — plus black and white. `gray` is accepted too.

Light colours make good fills; plain and dark ones make good text colours. They follow Excel's palette (`light red` fill with `dark red` text is Excel's "Bad" style, `light green` with `dark green` its "Good").

## Number formats

A line can also say how money and plain numbers show. Number formats go in the same list as styles, in any order:

```
format:
  expenses.cost:  2 decimals
  growth_rate:    percent, 1 decimal
  customers:      0 decimals, bold
  profit:         negatives in brackets
  big_number:     no thousands separator
```

| You write | It does | `-1234.5` shows as |
|---|---|---|
| `2 decimals` (`1 decimal`, `0 decimals`, … up to 10) | always exactly that many decimals | `−1,234.50` |
| `percent` | times 100, with `%` | `−123,450%` |
| `not percent` | undoes `percent` from an earlier line | `−1,234.5` |
| `negatives in brackets` | `(1,234.5)` instead of a minus sign | `(1,234.5)` |
| `negatives with minus` | a minus sign again | `−1,234.5` |
| `no thousands separator` | leaves out the commas | `−1234.5` |
| `thousands separator` | puts the commas back | `−1,234.5` |

**Without a number format**, numbers show as they always have:

- money is whole (`£1,234`) or has pence (`£3,307.50`);
- plain numbers have up to 2 decimals (`220.5`, `1,234.57`), so `5%` written as an input shows `0.05`;
- thousands have commas, and negatives a minus sign (`−£110`).

A number format only changes what it says; the rest stays as above. Some details, chosen to match Excel:

- Rounding is to the nearest, with halves away from zero: `2.5` with `0 decimals` is `3`, and `−2.5` is `−3`. Only what is shown is rounded; sums still use the exact values.
- `percent` without decimals shows none (`12%`), like Excel's `0%`. Add `1 decimal` for `12.3%`.
- `percent` on money leaves out the currency symbol: `£0.25` shows `25%`.
- A value that rounds to zero isn't negative: `−£0.40` with `0 decimals` is `£0`.
- Number formats work on money and plain numbers only. On a whole table, columns of text, true/false and dates are left as they are.

Later lines win here too, for the parts they set: after `rate: percent, 2 decimals` and then `rate: 1 decimal`, `rate` shows as a percent with 1 decimal.

❌ `total: decimals`
> Say how many decimals, like `2 decimals`.

❌ `total: 2.5 decimals`
> The number of decimals is a whole number from 0 to 10, like `2 decimals`.

❌ `growth_rate: percent 1 decimal`
> `percent` goes on its own. Put other formats after a comma, like `percent, 1 decimal`.

❌ `profit: negatives in red`
> Write `negatives in brackets`, or `negatives with minus` for a minus sign again.

## When lines overlap

Later lines win, for the styles they set, as in CSS. Styles a later line doesn't mention are kept:

```
format:
  conferences: fill light blue, bold
  conferences.left: not bold, fill yellow   # the left column: yellow, not bold
```

## In apps and Excel

Calx works out *which* cells get *which* style (the `formats` part of `compile()`'s result, with `picked` saying which rows or months a `where` line chose). How that looks is up to the app showing the results. Modelor, for example, shows it in its results sheet and carries it into Excel downloads, where a `where` line becomes Excel conditional formatting.

## Decisions

1. **A section, not inline tags**: formulas stay clean, and `where` gives conditional formatting, which Excel users use a lot.
2. **Named colours only**: `#` already starts a comment, and names are easier to read and for AI to write.
3. **`format` is reserved**, like `summary` and `table`.
4. Not yet: borders, alignment, fonts and sizes, formatting headers, dates in other formats.
5. **Number formats are words, not Excel format codes** like `#,##0.00;(#,##0.00)`: codes are hard to read and easy to get wrong, `#` starts a comment in Calx, and words cover what people actually change. An exporter can still turn the words into a code for Excel.
6. **`percent` shows no decimals unless asked**, like Excel's `0%`, so `percent` alone gives the familiar `12%`.
