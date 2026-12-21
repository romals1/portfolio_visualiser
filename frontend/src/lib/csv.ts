/**
 * Small CSV helpers shared by the broker importers and the CSV export: an RFC 4180 tokenizer,
 * a matching writer, and a forgiving number parser. No dependencies.
 */

const BOM = 0xfeff

/**
 * Split CSV text into rows of cells.
 *
 * Handles quoted fields containing commas, line breaks and doubled quotes (`""`), CRLF / LF / lone-CR
 * line endings and a leading UTF-8 BOM. Blank lines between rows come back as `['']` so row numbers still
 * line up with the file; trailing blank lines are dropped. A quote in the middle of an unquoted field is
 * kept as-is. Throws if a quoted field is never closed.
 */
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === BOM ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let atFieldStart = true // nothing of the current field has been read yet
  let line = 1
  let quoteLine = 1

  const endField = () => {
    row.push(field)
    field = ''
    atFieldStart = true
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
  }

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        if (ch === '\n') line++
        field += ch
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true
      atFieldStart = false
      quoteLine = line
    } else if (ch === ',') {
      endField()
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      endRow()
      line++
    } else {
      field += ch
      atFieldStart = false
    }
  }
  if (inQuotes) throw new Error(`Malformed CSV: the quoted field starting on line ${quoteLine} is never closed`)
  if (!atFieldStart || row.length > 0) endRow() // last line had no line break

  while (rows.length > 0) {
    const last = rows[rows.length - 1]
    if (last.length === 1 && last[0].trim() === '') rows.pop()
    else break
  }
  return rows
}

/**
 * Parse a number as brokers print it: `1,602.50`, `$0.00`, `-$1,602.00`, `$-5`, `(12.30)`.
 * Spaces, thousands commas and one `$` are ignored. Returns NaN for anything else, including `''`.
 */
export function parseNumber(s: string): number {
  let t = String(s ?? '')
    .replace(/[\s,]/g, '')
    .replace(/\u2212/g, '-') // typographic minus
  if (t === '') return NaN
  let sign = 1
  if (t.startsWith('(') && t.endsWith(')')) {
    sign = -1 // accounting style negative
    t = t.slice(1, -1)
  }
  t = t.replace('$', '') // the sign may sit before or after the currency symbol
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return NaN
  const n = sign * Number(t)
  return n === 0 ? 0 : n // never -0
}

/** One cell as CSV text, quoted only when it must be (comma, quote, line break or edge whitespace). */
export function csvField(value: string | number | null | undefined): string {
  const s = value == null ? '' : String(value)
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Rows to CSV text: one `\n`-terminated line per row. */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  return rows.map((r) => r.map(csvField).join(',') + '\n').join('')
}
