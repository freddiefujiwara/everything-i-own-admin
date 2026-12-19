import { SHEETS } from './constants/app.js'
import { emptyItem, formFromItem, isFlagged } from './utils/admin.js'

// WebMCP tools for the belongings list. The read tools are views of
// what the page can show; the write tools are further down. Every call makes a fresh authenticated read (never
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

// --- Write tools ---
//
// The writes the page can do: add, edit and delete items (not on the
// read-only ROOM sheet) and the tidy-up flag. They use the screen's own
// actions through useAdmin's tool writes, which send each request only
// while the session the tool started with is still the page's session
// and the one saved on this device, and check again when the response
// arrives. Row-keyed writes first read the sheet fresh and check that
// the row still holds the item the caller means (expected_title), since
// spreadsheet rows shift when a row above is deleted.

const WRITABLE_KEYS = SHEETS.filter((sheet) => sheet.kind !== 'room').map((sheet) => sheet.key)
const PUBLIC_NOTE =
  'The belongings list is also published as a public blog article, so the change may become visible to other people.'
const NOT_SIGNED_IN = { error: 'Not signed in (or the share link expired). Sign in on the page first.' }
const SESSION_CHANGED = {
  error: 'The session changed or ended. Nothing was written. Sign in on the page again.',
}

const ENDED_AFTER = {
  error: 'The session changed or ended. Sign in on the page again and check the list: the change may have been saved.',
}

// `expected` is a validated string; a row's title may be missing.
const sameTitle = (title, expected) => String(title ?? '').trim() === expected.trim()

// Validates the item fields that are present and returns
// { fields, changed } or { error }.
const itemInput = (input, { requireTitle }) => {
  const fields = {}
  if (input.title !== undefined || requireTitle) {
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (!title) {
      return { error: requireTitle ? 'title is required.' : 'title cannot be empty.' }
    }
    fields.title = title
  }
  for (const key of ['image', 'url']) {
    if (input[key] !== undefined) {
      const link = typeof input[key] === 'string' ? input[key].trim() : null
      if (link === null || (link !== '' && !/^https?:\/\/\S+$/.test(link))) {
        return { error: `${key} must be an http(s) link, or "" to clear it.` }
      }
      fields[key] = link
    }
  }
  if (input.price !== undefined) {
    const blank = input.price === '' || input.price === null
    const price = blank ? '' : Number(input.price)
    if (!blank && (typeof input.price === 'boolean' || !Number.isFinite(price) || price < 0)) {
      return { error: 'price must be a number of 0 or more (yen), or "" to clear it.' }
    }
    fields.price = price
  }
  if (input.unit !== undefined) {
    const unit = Number(input.unit)
    if (typeof input.unit === 'boolean' || !Number.isInteger(unit) || unit < 1) {
      return { error: 'unit must be a whole number of 1 or more.' }
    }
    fields.unit = unit
  }
  if (input.comment !== undefined) {
    if (typeof input.comment !== 'string') {
      return { error: 'comment must be a string.' }
    }
    fields.comment = input.comment
  }
  if (input.genre !== undefined) {
    if (typeof input.genre !== 'string' || !input.genre.trim()) {
      return { error: 'genre must be a genre name.' }
    }
    fields.genre = input.genre.trim()
  }
  return { fields, changed: Object.keys(fields) }
}

const itemSchema = {
  title: { type: 'string', description: 'Item name (商品名).' },
  image: { type: 'string', description: 'Image link (http or https). "" clears it.' },
  url: { type: 'string', description: 'Product page link (http or https). "" clears it.' },
  price: { type: 'number', minimum: 0, description: 'Price in yen. "" clears it.' },
  unit: { type: 'integer', minimum: 1, description: 'How many (個数).' },
  genre: { type: 'string', description: 'A genre already in use (see get_belongings_summary).' },
  comment: { type: 'string', description: 'Comment.' },
}

const rowSchema = (sheets) => ({
  sheet: { type: 'string', enum: sheets, description: 'Sheet key.' },
  row: { type: 'integer', minimum: 1, description: 'Row number from list_belongings.' },
  expected_title: {
    type: 'string',
    description: 'The title list_belongings showed for this row. The write is refused if the row now holds another item.',
  },
})

/**
 * Builds the WebMCP write tools from the useAdmin() state.
 * `isEditingSheet(sheet)` tells whether the page's edit form is open
 * on that sheet: row-keyed writes wait until it is closed, so the
 * form's row number cannot go stale under it.
 */
export function createBelongingsWriteTools(admin, { isEditingSheet = () => false } = {}) {
  const fail = (res, what) => ({
    error: res.sessionEnded ? res.error : `Could not ${what}: ${res.error || 'unknown error'}`,
  })

  const guarded = (what, run) => async (input) => {
    const epoch = admin.toolSession()
    if (epoch === null) {
      return NOT_SIGNED_IN
    }
    try {
      const result = await run(input ?? {}, epoch)
      // Never answer for a session that has ended.
      return result.ok && !admin.isToolSession(epoch) ? ENDED_AFTER : result
    } catch (err) {
      return { error: `Could not ${what}: ${String(err)}` }
    }
  }

  // Reads the row fresh and checks it is still the item meant.
  // Returns { entry } or { error }.
  const findRow = async (input, epoch, sheets) => {
    if (!sheets.includes(input.sheet)) {
      return { error: `sheet must be one of: ${sheets.join(', ')}.` }
    }
    const row = Number(input.row)
    if (!Number.isInteger(row) || row < 1) {
      return { error: 'row must be a row number from list_belongings.' }
    }
    if (typeof input.expected_title !== 'string' || !input.expected_title.trim()) {
      return { error: 'expected_title is required: the title list_belongings showed for this row.' }
    }
    const read = await admin.readSheetItems(input.sheet)
    if (!admin.isToolSession(epoch)) {
      return SESSION_CHANGED
    }
    if (!read.ok) {
      return { error: `Could not read the list: ${read.error || 'unknown error'}` }
    }
    const entry = read.items.find((item) => String(item.row) === String(row))
    if (!entry) {
      return { error: `No item at row ${row} of ${input.sheet}. List the items again.` }
    }
    if (!sameTitle(entry.title, input.expected_title)) {
      return {
        error: `Row ${row} of ${input.sheet} now holds "${trimText(entry.title, 200)}", not "${trimText(input.expected_title, 200)}". List the items again.`,
      }
    }
    return { entry: { ...entry, sheet: input.sheet } }
  }

  const editingBlock = (sheet) =>
    isEditingSheet(sheet)
      ? { error: 'An item on this sheet is open in the page\'s edit form. Finish or cancel that edit first.' }
      : null

  const BUSY = { error: 'This sheet is busy (re-reading after a delete, or another change is in progress). Try again in a moment.' }

  // Run a row-numbered change with the sheet locked from the fresh
  // read of the row until the write is sent and any re-read has
  // started, so nothing else can shift the rows in between.
  const withRowLock = async (sheet, run) => {
    if (!SHEET_KEYS.includes(sheet)) {
      return run(null)
    }
    const lock = admin.lockSheetForTool(sheet)
    if (!lock) {
      return BUSY
    }
    try {
      return await run(lock)
    } finally {
      admin.unlockSheetForTool(lock)
    }
  }

  // A genre must be one the page offers (the genres in use), read fresh.
  const checkGenre = async (genre, epoch, keep) => {
    if (genre === undefined || genre === keep) {
      return null
    }
    const read = await admin.readGenreNames()
    if (!admin.isToolSession(epoch)) {
      return SESSION_CHANGED
    }
    if (!read.ok) {
      return { error: `Could not read the genres: ${read.error || 'unknown error'}` }
    }
    return read.genres.includes(genre)
      ? null
      : { error: `Unknown genre "${trimText(genre, 100)}". Use one of: ${read.genres.slice(0, 100).join(', ')}.` }
  }

  return [
    {
      name: 'add_belonging',
      description: `Add an item to one sheet (not the ROOM sheet, which the ROOM sync owns), as the signed-in user, like the page's 登録 form. ${PUBLIC_NOTE}`,
      inputSchema: {
        type: 'object',
        properties: {
          sheet: { type: 'string', enum: WRITABLE_KEYS, description: 'Sheet to add to.' },
          ...itemSchema,
        },
        required: ['sheet', 'title', 'genre'],
      },
      annotations: { readOnlyHint: false },
      execute: guarded('add the item', async (input, epoch) => {
        if (!WRITABLE_KEYS.includes(input.sheet)) {
          return { error: `sheet must be one of: ${WRITABLE_KEYS.join(', ')}.` }
        }
        const parsed = itemInput(input, { requireTitle: true })
        if (parsed.error) {
          return parsed
        }
        if (parsed.fields.genre === undefined) {
          return { error: 'genre is required (see get_belongings_summary).' }
        }
        const badGenre = await checkGenre(parsed.fields.genre, epoch)
        if (badGenre) {
          return badGenre
        }
        const item = { ...emptyItem(), ...parsed.fields }
        const res = await admin.toolCreateItem(epoch, input.sheet, item)
        if (!res.ok) {
          return fail(res, 'add the item')
        }
        return { ok: true, added: { sheet: input.sheet, title: item.title, genre: item.genre } }
      }),
    },
    {
      name: 'update_belonging',
      description: `Change an item (not on the ROOM sheet) as the signed-in user, like the page's edit form. Fields you leave out stay as they are. ${PUBLIC_NOTE}`,
      inputSchema: {
        type: 'object',
        properties: { ...rowSchema(WRITABLE_KEYS), ...itemSchema },
        required: ['sheet', 'row', 'expected_title'],
      },
      annotations: { readOnlyHint: false },
      execute: guarded('update the item', async (input, epoch) => {
        const parsed = itemInput(input, { requireTitle: false })
        if (parsed.error) {
          return parsed
        }
        if (!parsed.changed.length) {
          return { error: 'Give at least one field to change.' }
        }
        const blocked = WRITABLE_KEYS.includes(input.sheet) ? editingBlock(input.sheet) : null
        if (blocked) {
          return blocked
        }
        return withRowLock(input.sheet, async (lock) => {
          const found = await findRow(input, epoch, WRITABLE_KEYS)
          if (found.error) {
            return found
          }
          const badGenre = await checkGenre(parsed.fields.genre, epoch, found.entry.genre)
          if (badGenre) {
            return badGenre
          }
          // The edit form may have opened while the row was read.
          const stillBlocked = editingBlock(input.sheet)
          if (stillBlocked) {
            return stillBlocked
          }
          const item = { ...formFromItem(found.entry), ...parsed.fields }
          const res = await admin.toolUpdateItem(epoch, input.sheet, found.entry.row, item, lock)
          if (!res.ok) {
            return fail(res, 'update the item')
          }
          return { ok: true, updated: { sheet: input.sheet, row: found.entry.row, title: item.title }, changed: parsed.changed }
        })
      }),
    },
    {
      name: 'delete_belonging',
      description: `Delete an item (not on the ROOM sheet) as the signed-in user. This cannot be undone. The page asks for confirmation first, so confirm must be true. ${PUBLIC_NOTE}`,
      inputSchema: {
        type: 'object',
        properties: {
          ...rowSchema(WRITABLE_KEYS),
          confirm: { type: 'boolean', description: 'Must be true: the user confirmed deleting this item.' },
        },
        required: ['sheet', 'row', 'expected_title', 'confirm'],
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      execute: guarded('delete the item', async (input, epoch) => {
        if (input.confirm !== true) {
          return { error: 'Deleting cannot be undone. Set confirm: true once the user has agreed.' }
        }
        const blocked = WRITABLE_KEYS.includes(input.sheet) ? editingBlock(input.sheet) : null
        if (blocked) {
          return blocked
        }
        return withRowLock(input.sheet, async (lock) => {
          const found = await findRow(input, epoch, WRITABLE_KEYS)
          if (found.error) {
            return found
          }
          // The edit form may have opened while the row was read.
          const stillBlocked = editingBlock(input.sheet)
          if (stillBlocked) {
            return stillBlocked
          }
          const res = await admin.toolDeleteItem(epoch, input.sheet, found.entry.row, lock)
          if (!res.ok) {
            return fail(res, 'delete the item')
          }
          return { ok: true, deleted: { sheet: input.sheet, row: found.entry.row, title: trimText(found.entry.title, 200) } }
        })
      }),
    },
    {
      name: 'set_belonging_flag',
      description:
        'Mark an item as a tidy-up target (整理対象), or clear the mark, as the signed-in user, like the flag button on the list. Works on every sheet, ROOM included.',
      inputSchema: {
        type: 'object',
        properties: {
          ...rowSchema(SHEET_KEYS),
          flagged: { type: 'boolean', description: 'true marks it, false clears the mark.' },
        },
        required: ['sheet', 'row', 'expected_title', 'flagged'],
      },
      annotations: { readOnlyHint: false },
      execute: guarded('set the flag', async (input, epoch) => {
        if (typeof input.flagged !== 'boolean') {
          return { error: 'flagged must be true or false.' }
        }
        return withRowLock(input.sheet, async (lock) => {
          const found = await findRow(input, epoch, SHEET_KEYS)
          if (found.error) {
            return found
          }
          const res = await admin.toolSetFlag(epoch, found.entry, input.flagged, lock)
          if (!res.ok) {
            return fail(res, 'set the flag')
          }
          return { ok: true, sheet: input.sheet, row: found.entry.row, title: trimText(found.entry.title, 200), flagged: input.flagged }
        })
      }),
    },
  ]
}
