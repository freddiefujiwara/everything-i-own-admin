import { SHEETS } from './constants/app.js'
import { isFlagged } from './utils/admin.js'

// WebMCP tools for the belongings list: read-only views of what the
// page can show. Every call makes a fresh authenticated read (never
// the screen's cache alone), so the server re-checks the session or
// share link each time.

const MAX_TEXT = 500
const SHEET_KEYS = SHEETS.map((sheet) => sheet.key)

const trimText = (value, max = MAX_TEXT) => {
  const text = value === null || value === undefined ? '' : String(value)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

const clampInt = (value, fallback, min, max) => {
  const number = Number.parseInt(value, 10)
  if (Number.isNaN(number)) {
    return fallback
  }
  return Math.min(Math.max(number, min), max)
}

// The numeric price of a cell ("¥2,029" → 2029), or null.
const priceNumber = (value) => {
  const digits = String(value ?? '').replace(/[^\d.-]/g, '')
  const number = Number(digits)
  return digits === '' || !Number.isFinite(number) ? null : number
}

const unitCount = (value) => {
  const unit = Number(value)
  return Number.isFinite(unit) && unit >= 1 ? unit : 1
}

const httpUrl = (value) =>
  typeof value === 'string' && /^https?:\/\//.test(value) ? value : null

const row = (entry) => ({
  sheet: entry.sheet,
  row: entry.row,
  title: trimText(entry.title, 200),
  price: priceNumber(entry.price),
  unit: unitCount(entry.unit),
  genre: trimText(entry.genre, 100),
  flagged: isFlagged(entry),
})

/**
 * Builds the WebMCP tool list from the useAdmin() state:
 * isSessionActive() (signed in, share link not expired),
 * readSheetItems(key) and readGenreNames(), which both read fresh
 * from the server on every call.
 */
export function createBelongingsTools(admin) {
  const unavailable = () =>
    admin.isSessionActive()
      ? null
      : { error: 'Not signed in (or the share link expired). Sign in on the page first.' }

  // Rows of the given sheets, each tagged with its sheet key.
  const readSheets = async (keys) => {
    const results = await Promise.all(keys.map((key) => admin.readSheetItems(key)))
    const failed = results.find((res) => !res.ok)
    if (failed) {
      return { error: `Could not read the list: ${failed.error || 'unknown error'}` }
    }
    return {
      bySheet: keys.map((key, index) => ({
        key,
        entries: results[index].items.map((item) => ({ ...item, sheet: key })),
      })),
    }
  }

  const safely = (run) => async (input) => {
    const blocked = unavailable()
    if (blocked) {
      return blocked
    }
    try {
      const result = await run(input ?? {})
      // Signed out (logout, expired share) while the read was in flight.
      return unavailable() ?? result
    } catch (err) {
      return { error: `Could not read the list: ${String(err)}` }
    }
  }

  return [
    {
      name: 'get_belongings_summary',
      description:
        'Per sheet (workman, variety, others, room, apps, subscriptions): label, item count, items flagged for tidying up, and the sum of price × unit. Also the genre names in use.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: safely(async () => {
        const [read, genreRead] = await Promise.all([
          readSheets(SHEET_KEYS),
          admin.readGenreNames(),
        ])
        if (read.error) {
          return read
        }
        if (!genreRead.ok) {
          return { error: `Could not read the genres: ${genreRead.error || 'unknown error'}` }
        }
        const sheets = read.bySheet.map(({ key, entries }, index) => ({
          key,
          label: SHEETS[index].label,
          items: entries.length,
          flagged: entries.filter(isFlagged).length,
          total_price: entries.reduce(
            (sum, entry) => sum + (priceNumber(entry.price) ?? 0) * unitCount(entry.unit),
            0,
          ),
        }))
        return {
          total_items: sheets.reduce((sum, sheet) => sum + sheet.items, 0),
          sheets,
          genres: genreRead.genres.slice(0, 100),
        }
      }),
    },
    {
      name: 'list_belongings',
      description:
        'List owned items and subscriptions. Filter by sheet, genre, text in title or comment, or only items flagged for tidying up. Returns sheet, row, title, price, unit, genre, flagged.',
      inputSchema: {
        type: 'object',
        properties: {
          sheet: {
            type: 'string',
            enum: ['all', ...SHEET_KEYS],
            description: 'Sheet key, or all (default).',
          },
          genre: { type: 'string', description: 'Exact genre name.' },
          query: { type: 'string', description: 'Case-insensitive text to find in title, genre or comment.' },
          flagged_only: { type: 'boolean', description: 'Only items flagged for tidying up (整理対象).' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Max items to return (default 20).' },
          offset: { type: 'integer', minimum: 0, default: 0, description: 'Items to skip, for paging.' },
        },
      },
      annotations: { readOnlyHint: true },
      execute: safely(async (input) => {
        const keys = SHEET_KEYS.includes(input.sheet) ? [input.sheet] : SHEET_KEYS
        const read = await readSheets(keys)
        if (read.error) {
          return read
        }
        const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : ''
        const matches = read.bySheet
          .flatMap((sheet) => sheet.entries)
          .filter((entry) => {
            if (input.flagged_only === true && !isFlagged(entry)) {
              return false
            }
            if (input.genre && entry.genre !== input.genre) {
              return false
            }
            return (
              !query ||
              [entry.title, entry.genre, entry.comment].some((text) =>
                String(text ?? '').toLowerCase().includes(query),
              )
            )
          })
        const limit = clampInt(input.limit, 20, 1, 100)
        const offset = clampInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER)
        const items = matches.slice(offset, offset + limit).map(row)
        return { total_matches: matches.length, offset, returned: items.length, items }
      }),
    },
    {
      name: 'get_belonging',
      description:
        'Full details of one item by sheet and row (from list_belongings): title, price, unit, genre, comment, flag, product link, ROOM post link and image link.',
      inputSchema: {
        type: 'object',
        properties: {
          sheet: { type: 'string', enum: SHEET_KEYS, description: 'Sheet key.' },
          row: { type: 'integer', minimum: 1, description: 'Row number from list_belongings.' },
        },
        required: ['sheet', 'row'],
      },
      annotations: { readOnlyHint: true },
      execute: safely(async (input) => {
        if (!SHEET_KEYS.includes(input.sheet)) {
          return { error: `Unknown sheet. Use one of: ${SHEET_KEYS.join(', ')}.` }
        }
        const read = await readSheets([input.sheet])
        if (read.error) {
          return read
        }
        const entry = read.bySheet[0].entries.find(
          (item) => String(item.row) === String(input.row),
        )
        if (!entry) {
          return { error: `No item at row ${input.row} of ${input.sheet}.` }
        }
        return {
          ...row(entry),
          title: trimText(entry.title),
          comment: trimText(entry.comment),
          url: httpUrl(entry.url),
          room_url: httpUrl(entry.room_url),
          image_url: httpUrl(entry.image),
        }
      }),
    },
  ]
}
