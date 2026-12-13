# Formatting: the `format:` section

> Status: built. Added after Calx version 2 ([version 2](language-v2.md)).

Calx models can say how their cells look: bold, italic, underline, strikethrough, a text colour and a fill colour. Formatting lives in its own section at the end of the model, like CSS lives apart from HTML, so formulas stay easy to read. Apps show it with the results (see [In apps and Excel](#in-apps-and-excel)).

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
4. Not yet: number formats (decimals, percent), borders, alignment, fonts and sizes, formatting headers.
