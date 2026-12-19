import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import App from '../../src/App.vue'
import { useAdmin } from '../../src/composables/useAdmin.js'
import { createBelongingsWriteTools } from '../../src/webmcpTools.js'

// Every request goes to a stubbed fetch: no real backend is called.

const ROWS = {
  workman: [
    { row: 2, title: 'Rain jacket', image: 'https://img.example/a.jpg', url: 'https://example.com/a', price: 1500, unit: 2, genre: '衣料', comment: 'Blue', flag: '' },
    { row: 3, title: 'Gloves', image: '', url: '', price: '', unit: '', genre: '衣料', comment: '' },
  ],
  room: [{ row: 2, title: 'Lamp', url: 'https://item.rakuten.co.jp/lamp', genre: null, flag: '整理対象' }],
}

const fakeAdmin = (overrides = {}) => {
  const admin = {
    epoch: 1,
    toolSession: vi.fn(() => admin.epoch),
    isToolSession: vi.fn((epoch) => epoch !== null && epoch === admin.epoch),
    isReconciling: vi.fn(() => false),
    lockSheetForTool: vi.fn((sheet) => (admin.isReconciling(sheet) ? null : { sheet })),
    unlockSheetForTool: vi.fn(),
    readSheetItems: vi.fn(async (key) => ({ ok: true, items: ROWS[key] ?? [] })),
    readGenreNames: vi.fn(async () => ({ ok: true, genres: ['衣料', '住まい'] })),
    toolCreateItem: vi.fn(async () => ({ ok: true })),
    toolUpdateItem: vi.fn(async () => ({ ok: true })),
    toolDeleteItem: vi.fn(async () => ({ ok: true })),
    toolSetFlag: vi.fn(async () => ({ ok: true })),
    ...overrides,
  }
  return admin
}

const toolsOf = (admin, options) =>
  Object.fromEntries(createBelongingsWriteTools(admin, options).map((tool) => [tool.name, tool]))

const writes = (admin) =>
  admin.toolCreateItem.mock.calls.length +
  admin.toolUpdateItem.mock.calls.length +
  admin.toolDeleteItem.mock.calls.length +
  admin.toolSetFlag.mock.calls.length

afterEach(() => {
  delete document.modelContext
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('belongings WebMCP write tools (tool logic)', () => {
  it('defines write tools with schemas and annotations', () => {
    const tools = createBelongingsWriteTools(fakeAdmin())
    expect(tools.map((tool) => tool.name)).toEqual([
      'add_belonging',
      'update_belonging',
      'delete_belonging',
      'set_belonging_flag',
    ])
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(false)
      expect(tool.inputSchema.type).toBe('object')
    }
    expect(tools[2].annotations.destructiveHint).toBe(true)
    expect(tools[2].inputSchema.required).toContain('confirm')
    expect(tools[0].description).toMatch(/public blog article/)
    expect(tools[0].inputSchema.properties.sheet.enum).not.toContain('room')
    expect(tools[3].inputSchema.properties.sheet.enum).toContain('room')
  })

  it('does nothing when not signed in', async () => {
    const admin = fakeAdmin({ epoch: null })
    for (const tool of Object.values(toolsOf(admin))) {
      expect((await tool.execute()).error).toMatch(/Not signed in/)
    }
    expect(admin.readSheetItems).not.toHaveBeenCalled()
    expect(writes(admin)).toBe(0)
  })

  it('adds an item with the form fields and a known genre', async () => {
    const admin = fakeAdmin()
    const result = await toolsOf(admin).add_belonging.execute({
      sheet: 'variety', title: ' Hook ', price: '110', unit: 3, genre: '住まい', comment: 'bath',
      image: 'https://img.example/h.jpg', url: '',
    })
    expect(admin.toolCreateItem).toHaveBeenCalledWith(1, 'variety', {
      title: 'Hook', image: 'https://img.example/h.jpg', url: '', price: 110, unit: 3, genre: '住まい', comment: 'bath',
    })
    expect(result).toEqual({ ok: true, added: { sheet: 'variety', title: 'Hook', genre: '住まい' } })

    await toolsOf(admin).add_belonging.execute({ sheet: 'apps', title: 'Maps', genre: '衣料', price: '' })
    expect(admin.toolCreateItem.mock.calls[1][2]).toEqual({
      title: 'Maps', image: '', url: '', price: '', unit: 1, genre: '衣料', comment: '',
    })
  })

  it('validates input before any read or write', async () => {
    const admin = fakeAdmin()
    const { add_belonging: add, update_belonging: update, delete_belonging: remove, set_belonging_flag: flag } = toolsOf(admin)
    const row = { sheet: 'workman', row: 2, expected_title: 'Rain jacket' }
    const cases = [
      [add, { sheet: 'room', title: 'x', genre: '衣料' }, /sheet must be one of: workman/],
      [add, { sheet: 'workman', genre: '衣料' }, /title is required/],
      [add, { sheet: 'workman', title: 'x' }, /genre is required/],
      [add, { sheet: 'workman', title: 'x', genre: ' ' }, /genre must be a genre name/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', image: 'ftp://x' }, /image must be an http/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', url: 5 }, /url must be an http/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', price: -1 }, /price must be a number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', price: '¥100' }, /price must be a number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', price: true }, /price must be a number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', unit: 0 }, /unit must be a whole number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', unit: 1.5 }, /unit must be a whole number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', unit: true }, /unit must be a whole number/],
      [add, { sheet: 'workman', title: 'x', genre: '衣料', comment: 1 }, /comment must be a string/],
      [update, { ...row }, /at least one field/],
      [update, { ...row, title: '' }, /title cannot be empty/],
      [update, { ...row, sheet: 'room', comment: 'x' }, /sheet must be one of: workman/],
      [update, { ...row, row: 0, comment: 'x' }, /row must be a row number/],
      [update, { ...row, row: 'two', comment: 'x' }, /row must be a row number/],
      [update, { ...row, expected_title: ' ', comment: 'x' }, /expected_title is required/],
      [remove, { ...row }, /confirm: true/],
      [remove, { ...row, confirm: 'yes' }, /confirm: true/],
      [remove, { ...row, sheet: 'room', confirm: true }, /sheet must be one of/],
      [flag, { ...row }, /flagged must be true or false/],
      [flag, { ...row, sheet: 'nope', flagged: true }, /sheet must be one of: workman, variety, others, room/],
    ]
    for (const [tool, input, message] of cases) {
      expect((await tool.execute(input)).error).toMatch(message)
    }
    expect(admin.readSheetItems).not.toHaveBeenCalled()
    expect(writes(admin)).toBe(0)
  })

  it('rejects a genre the page does not offer, or genres it cannot read', async () => {
    const admin = fakeAdmin()
    expect((await toolsOf(admin).add_belonging.execute({ sheet: 'workman', title: 'x', genre: '食品' })).error)
      .toMatch(/Unknown genre "食品". Use one of: 衣料, 住まい/)
    admin.readGenreNames.mockResolvedValueOnce({ ok: false })
    expect((await toolsOf(admin).add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error)
      .toBe('Could not read the genres: unknown error')
    expect(writes(admin)).toBe(0)
  })

  it('updates the fresh row with only the given fields', async () => {
    const admin = fakeAdmin()
    const { update_belonging: update } = toolsOf(admin)
    const result = await update.execute({ sheet: 'workman', row: '2', expected_title: ' Rain jacket ', comment: 'Navy', unit: '1' })
    expect(admin.readSheetItems).toHaveBeenCalledWith('workman')
    expect(admin.readGenreNames).not.toHaveBeenCalled()
    expect(admin.toolUpdateItem).toHaveBeenCalledWith(1, 'workman', 2, {
      title: 'Rain jacket', image: 'https://img.example/a.jpg', url: 'https://example.com/a', price: 1500, unit: 1, genre: '衣料', comment: 'Navy',
    }, { sheet: 'workman' })
    expect(admin.unlockSheetForTool).toHaveBeenCalledWith({ sheet: 'workman' })
    expect(result).toEqual({ ok: true, updated: { sheet: 'workman', row: 2, title: 'Rain jacket' }, changed: ['unit', 'comment'] })

    // The row's own genre needs no lookup; another one is checked.
    await update.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', genre: '衣料' })
    expect(admin.readGenreNames).not.toHaveBeenCalled()
    await update.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', genre: '住まい', title: 'Work gloves' })
    expect(admin.readGenreNames).toHaveBeenCalledTimes(1)
    expect(admin.toolUpdateItem.mock.calls[2][3]).toMatchObject({ title: 'Work gloves', genre: '住まい' })
    expect((await update.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', genre: '食品' })).error)
      .toMatch(/Unknown genre/)
    expect(admin.toolUpdateItem).toHaveBeenCalledTimes(3)
  })

  it('validates a call with no input while signed in', async () => {
    const admin = fakeAdmin()
    expect((await toolsOf(admin).add_belonging.execute()).error).toMatch(/sheet must be one of/)
    admin.readSheetItems.mockResolvedValueOnce({ ok: true, items: [{ row: 5, title: null }] })
    expect((await toolsOf(admin).set_belonging_flag.execute({ sheet: 'others', row: 5, expected_title: 'x', flagged: true })).error)
      .toBe('Row 5 of others now holds "", not "x". List the items again.')
    expect(writes(admin)).toBe(0)
  })

  it('refuses a row that now holds another item, or no item', async () => {
    const admin = fakeAdmin()
    const { update_belonging: update, delete_belonging: remove, set_belonging_flag: flag } = toolsOf(admin)
    expect((await update.execute({ sheet: 'workman', row: 2, expected_title: 'Gloves', comment: 'x' })).error)
      .toBe('Row 2 of workman now holds "Rain jacket", not "Gloves". List the items again.')
    expect((await remove.execute({ sheet: 'workman', row: 9, expected_title: 'Gloves', confirm: true })).error)
      .toMatch(/No item at row 9 of workman/)
    admin.readSheetItems.mockResolvedValueOnce({ ok: false, error: 'busy' })
    expect((await flag.execute({ sheet: 'room', row: 2, expected_title: 'Lamp', flagged: false })).error)
      .toBe('Could not read the list: busy')
    admin.readSheetItems.mockResolvedValueOnce({ ok: false })
    expect((await flag.execute({ sheet: 'room', row: 2, expected_title: 'Lamp', flagged: false })).error)
      .toMatch(/unknown error/)
    expect(writes(admin)).toBe(0)
  })

  it('waits while the sheet is re-read after a delete, or open in the edit form', async () => {
    const admin = fakeAdmin({ isReconciling: vi.fn((sheet) => sheet === 'workman') })
    const tools = toolsOf(admin)
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).error)
      .toMatch(/This sheet is busy/)

    const editing = fakeAdmin()
    const editTools = toolsOf(editing, { isEditingSheet: (sheet) => sheet === 'workman' })
    expect((await editTools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })).error)
      .toMatch(/open in the page's edit form/)
    expect((await editTools.delete_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', confirm: true })).error)
      .toMatch(/open in the page's edit form/)
    // Flags do not move rows, so they still work while editing.
    expect((await editTools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).ok).toBe(true)
    expect(writes(admin)).toBe(0)
  })

  it('deletes and flags the checked row', async () => {
    const admin = fakeAdmin()
    const tools = toolsOf(admin)
    expect(await tools.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', confirm: true }))
      .toEqual({ ok: true, deleted: { sheet: 'workman', row: 3, title: 'Gloves' } })
    expect(admin.toolDeleteItem).toHaveBeenCalledWith(1, 'workman', 3, { sheet: 'workman' })
    expect(await tools.set_belonging_flag.execute({ sheet: 'room', row: 2, expected_title: 'Lamp', flagged: false }))
      .toEqual({ ok: true, sheet: 'room', row: 2, title: 'Lamp', flagged: false })
    expect(admin.toolSetFlag).toHaveBeenCalledWith(1, { ...ROWS.room[0], sheet: 'room' }, false, { sheet: 'room' })
    // Every lock taken is given back.
    expect(admin.unlockSheetForTool).toHaveBeenCalledTimes(admin.lockSheetForTool.mock.calls.length)
  })

  it('refuses when the edit form opens while the row is being read', async () => {
    let editing = false
    const admin = fakeAdmin()
    admin.readSheetItems = vi.fn(async (key) => {
      editing = true // the user opened the editor meanwhile
      return { ok: true, items: ROWS[key] }
    })
    const tools = toolsOf(admin, { isEditingSheet: () => editing })
    expect((await tools.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', confirm: true })).error)
      .toMatch(/open in the page's edit form/)
    editing = false
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', comment: 'x' })).error)
      .toMatch(/open in the page's edit form/)
    expect(writes(admin)).toBe(0)
    expect(admin.unlockSheetForTool).toHaveBeenCalledTimes(2)
  })

  it('does not lock for an unknown sheet', async () => {
    const admin = fakeAdmin()
    expect((await toolsOf(admin).set_belonging_flag.execute({ sheet: 'nope', row: 2, expected_title: 'x', flagged: true })).error)
      .toMatch(/sheet must be one of/)
    expect(admin.lockSheetForTool).not.toHaveBeenCalled()
  })

  it('writes nothing when the session changes during the fresh read', async () => {
    const admin = fakeAdmin()
    admin.readSheetItems = vi.fn(async (key) => {
      admin.epoch = 2 // signed out and in again, or another share link
      return { ok: true, items: ROWS[key] }
    })
    const tools = toolsOf(admin)
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })).error)
      .toMatch(/Nothing was written/)
    admin.epoch = 1
    admin.readGenreNames = vi.fn(async () => {
      admin.epoch = null
      return { ok: true, genres: ['衣料'] }
    })
    expect((await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error)
      .toMatch(/Nothing was written/)
    expect(writes(admin)).toBe(0)
  })

  it('passes on write failures and session endings, and never answers for an ended session', async () => {
    const admin = fakeAdmin()
    const tools = toolsOf(admin)
    admin.toolCreateItem.mockResolvedValueOnce({ ok: false, error: 'sheet locked' })
    expect((await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error)
      .toBe('Could not add the item: sheet locked')
    admin.toolUpdateItem.mockResolvedValueOnce({ ok: false })
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })).error)
      .toBe('Could not update the item: unknown error')
    admin.toolDeleteItem.mockResolvedValueOnce({ ok: false, sessionEnded: true, error: 'The session changed or ended while the request was out.' })
    expect((await tools.delete_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', confirm: true })).error)
      .toBe('The session changed or ended while the request was out.')
    admin.toolSetFlag.mockResolvedValueOnce({ ok: false, error: 'nope' })
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).error)
      .toBe('Could not set the flag: nope')
    admin.toolSetFlag.mockRejectedValueOnce(new Error('offline'))
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).error)
      .toBe('Could not set the flag: Error: offline')

    admin.toolCreateItem.mockImplementationOnce(async () => {
      admin.epoch = null
      return { ok: true }
    })
    const late = await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })
    expect(late).toEqual({ error: expect.stringMatching(/may have been saved/) })
  })
})

// The real useAdmin with a stubbed fetch.
const stubApi = (handler = () => ({ ok: true })) => {
  const calls = []
  const fetchMock = vi.fn(async (url, opts) => {
    const body = JSON.parse(opts.body)
    calls.push(body)
    const res = await handler(body)
    return { json: async () => res }
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

const rowsFor = (body) => ({ ok: true, items: ROWS[body.sheet] ?? [], genres: ['衣料', '住まい'] })

const ownerAdmin = async (handler = rowsFor) => {
  const calls = stubApi(handler)
  localStorage.setItem('everything-i-own-admin-session-token', 'owner-sess')
  const admin = useAdmin()
  await admin.restoreSession()
  calls.length = 0
  return { admin, calls, tools: toolsOf(admin) }
}

const writesIn = (calls) => calls.filter((body) => !['list_items', 'list_genres'].includes(body.action))

describe('belongings WebMCP write tools (session model, real useAdmin)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('adds as the owner session and re-reads the sheet on screen', async () => {
    const { admin, calls, tools } = await ownerAdmin()
    expect(admin.toolSession()).toBeTypeOf('number')
    const result = await tools.add_belonging.execute({ sheet: 'workman', title: 'Cap', genre: '衣料' })
    expect(result.ok).toBe(true)
    await flushPromises()
    expect(writesIn(calls)).toEqual([
      expect.objectContaining({ action: 'create_item', sheet: 'workman', session_token: 'owner-sess', item: expect.objectContaining({ title: 'Cap' }) }),
    ])
    // list_genres for the genre check, then the screen's re-read of workman.
    expect(calls.map((body) => body.action)).toEqual(['list_genres', 'create_item', 'list_items'])
    expect(JSON.stringify(result)).not.toContain('owner-sess')

    // A write to a sheet not on screen only drops that sheet's cache.
    calls.length = 0
    await tools.add_belonging.execute({ sheet: 'apps', title: 'Maps', genre: '衣料' })
    await flushPromises()
    expect(calls.map((body) => body.action)).toEqual(['list_genres', 'create_item'])
    await admin.selectSheet('apps')
    expect(calls.at(-1)).toMatchObject({ action: 'list_items', sheet: 'apps' })
  })

  it('refreshes the cross-sheet view and swallows nothing on failure', async () => {
    const { admin, calls, tools } = await ownerAdmin((body) =>
      body.action === 'update_item' ? { ok: false, error: 'locked' } : rowsFor(body),
    )
    await admin.selectSheet('all')
    calls.length = 0
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })).error)
      .toBe('Could not update the item: locked')
    await flushPromises()
    expect(calls.map((body) => body.action)).toEqual(['list_items', 'update_item'])

    // Flags re-read the sheet even when the call fails, like the screen.
    calls.length = 0
    await tools.set_belonging_flag.execute({ sheet: 'room', row: 2, expected_title: 'Lamp', flagged: false })
    await flushPromises()
    expect(calls.map((body) => body.action)).toEqual(['list_items', 'set_flag', 'list_items'])
    expect(calls[1]).toMatchObject({ sheet: 'room', url: 'https://item.rakuten.co.jp/lamp', flagged: false })
    expect(calls[1].row).toBeUndefined()
  })

  it('leaves the screen alone when an add fails', async () => {
    const { calls, tools } = await ownerAdmin((body) =>
      body.action === 'create_item' ? { ok: false, error: 'full' } : rowsFor(body),
    )
    expect((await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error)
      .toBe('Could not add the item: full')
    await flushPromises()
    expect(calls.map((body) => body.action)).toEqual(['list_genres', 'create_item'])
  })

  it('updates, and flags a row by row number outside ROOM', async () => {
    const { calls, tools } = await ownerAdmin()
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', price: 1400 })).ok).toBe(true)
    await tools.set_belonging_flag.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', flagged: true })
    await flushPromises()
    expect(writesIn(calls)).toEqual([
      expect.objectContaining({ action: 'update_item', sheet: 'workman', row: 2, item: expect.objectContaining({ price: 1400 }) }),
      expect.objectContaining({ action: 'set_flag', sheet: 'workman', row: 3, flagged: true }),
    ])
  })

  it('deletes like the screen: row off the list, then a silent re-read', async () => {
    let releaseReread
    let deleted = false
    const { admin, calls, tools } = await ownerAdmin(async (body) => {
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true }
      }
      if (deleted && body.action === 'list_items') {
        await new Promise((resolve) => { releaseReread = resolve })
      }
      return rowsFor(body)
    })
    expect(admin.items.value).toHaveLength(2)
    expect(await tools.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', confirm: true }))
      .toMatchObject({ ok: true })
    expect(admin.items.value.map((item) => item.row)).toEqual([2])
    expect(admin.isReconciling('workman')).toBe(true)
    // Row-keyed writes wait until the fresh row numbers arrive.
    expect((await tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })).error)
      .toMatch(/re-reading/)
    await vi.waitFor(() => expect(releaseReread).toBeTypeOf('function'))
    releaseReread()
    await flushPromises()
    expect(admin.isReconciling('workman')).toBe(false)
    expect(writesIn(calls).map((body) => body.action)).toEqual(['delete_item'])

    // A failed delete keeps the row but still re-reads.
    deleted = false
    const failing = await ownerAdmin((body) =>
      body.action === 'delete_item' ? { ok: false, error: 'gone' } : rowsFor(body),
    )
    expect((await failing.tools.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', confirm: true })).error)
      .toBe('Could not delete the item: gone')
    await flushPromises()
    expect(failing.admin.items.value).toHaveLength(2)
    expect(failing.calls.map((body) => body.action)).toEqual(['list_items', 'delete_item', 'list_items'])
  })

  it('refuses the internal writes outside a matching session or while re-reading', async () => {
    const { admin, calls } = await ownerAdmin()
    const epoch = admin.toolSession()
    expect(await admin.toolCreateItem(epoch + 1, 'workman', {})).toMatchObject({ ok: false, error: /Nothing was written/ })
    expect(await admin.toolUpdateItem(null, 'workman', 2, {})).toMatchObject({ ok: false, sessionEnded: true })
    expect(admin.isToolSession(null)).toBe(false)
    expect(writesIn(calls)).toEqual([])

    let release
    stubApi(async (body) => {
      if (body.action === 'delete_item') return { ok: true }
      await new Promise((resolve) => { release = resolve })
      return rowsFor(body)
    })
    await admin.toolDeleteItem(epoch, 'workman', 2)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(await admin.toolUpdateItem(epoch, 'workman', 2, {})).toMatchObject({ error: /最新の状態/ })
    expect(await admin.toolDeleteItem(epoch, 'workman', 2)).toMatchObject({ error: /最新の状態/ })
    expect(await admin.toolSetFlag(epoch, { sheet: 'workman', row: 2 }, true)).toMatchObject({ error: /最新の状態/ })
    release()
    await flushPromises()
  })

  it('runs one row change per sheet at a time, so two deletes cannot hit the wrong row', async () => {
    const sheetRows = [
      { row: 2, title: 'A' },
      { row: 3, title: 'B' },
      { row: 4, title: 'C' },
    ]
    let releaseRead
    const { admin, tools } = await ownerAdmin()
    const calls = stubApi(async (body) => {
      if (body.action === 'list_items' && body.sheet === 'workman' && !releaseRead) {
        await new Promise((resolve) => { releaseRead = resolve })
      }
      if (body.action === 'delete_item') return { ok: true }
      return body.sheet === 'workman' ? { ok: true, items: sheetRows } : rowsFor(body)
    })
    const first = tools.delete_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'A', confirm: true })
    await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'))
    // While the first delete holds the sheet, nothing else may use row numbers on it.
    expect(admin.isReconciling('workman')).toBe(true)
    expect((await tools.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'B', confirm: true })).error)
      .toMatch(/This sheet is busy/)
    expect(await admin.deleteItem(3, 'workman')).toMatchObject({ ok: false, error: /最新の状態/ })
    expect(await admin.setFlag({ sheet: 'workman', row: 3 }, true)).toMatchObject({ ok: false, error: /最新の状態/ })
    releaseRead()
    expect((await first).ok).toBe(true)
    await flushPromises()
    expect(writesIn(calls).filter((body) => body.action === 'delete_item')).toEqual([
      expect.objectContaining({ sheet: 'workman', row: 2 }),
    ])
    expect(admin.toolRowLocks.value.size).toBe(0)
  })

  it('ignores an unlock that is not the current lock', async () => {
    const { admin } = await ownerAdmin()
    admin.unlockSheetForTool(null)
    const lock = admin.lockSheetForTool('workman')
    expect(admin.lockSheetForTool('workman')).toBeNull()
    admin.unlockSheetForTool({ sheet: 'workman' })
    expect(admin.isReconciling('workman')).toBe(true)
    expect(admin.isReconciling('workman', lock)).toBe(false)
    admin.unlockSheetForTool(lock)
    expect(admin.isReconciling('workman')).toBe(false)
  })

  it('is not signed in after another tab signed out (saved session gone or replaced)', async () => {
    const { admin, calls, tools } = await ownerAdmin()
    localStorage.removeItem('everything-i-own-admin-session-token')
    expect(admin.toolSession()).toBe(null)
    expect((await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error).toMatch(/Not signed in/)
    localStorage.setItem('everything-i-own-admin-session-token', 'someone-else')
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).error)
      .toMatch(/Not signed in/)
    expect(calls).toEqual([])
  })

  it('neither returns nor shows a write whose session ended while it was out', async () => {
    let release
    const { admin, calls, tools } = await ownerAdmin(async (body) => {
      if (body.action === 'update_item') {
        await new Promise((resolve) => { release = resolve })
      }
      return rowsFor(body)
    })
    const pending = tools.update_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', comment: 'x' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    admin.logout()
    release()
    expect((await pending).error).toMatch(/may have been saved/)
    await flushPromises()
    // No re-read for the ended session (only the logout's revoke went out).
    expect(calls.map((body) => body.action)).toEqual(['list_items', 'update_item', 'revoke_session'])
  })

  it('writes nothing after a logout between the read and the request', async () => {
    const { admin, calls, tools } = await ownerAdmin(async (body) => {
      if (body.action === 'list_items') {
        admin.logout()
      }
      return rowsFor(body)
    })
    expect((await tools.delete_belonging.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', confirm: true })).error)
      .toMatch(/Nothing was written|Not signed in/)
    expect(writesIn(calls).map((body) => body.action)).toEqual(['revoke_session'])
  })

  it('acts as the share link only while the page still holds it', async () => {
    const calls = stubApi(rowsFor)
    window.history.replaceState(null, '', '/#share=link-1')
    const admin = useAdmin()
    await admin.initFromHash(window.location.hash)
    const tools = toolsOf(admin)
    calls.length = 0
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).ok).toBe(true)
    expect(writesIn(calls)[0]).toMatchObject({ share_token: 'link-1' })
    expect(writesIn(calls)[0].session_token).toBeUndefined()

    // Another share link opened in this tab: the old one is not used.
    window.history.replaceState(null, '', '/#share=link-2')
    calls.length = 0
    expect((await tools.add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error).toMatch(/Not signed in/)
    expect(calls).toEqual([])
  })

  it('stops when the share link runs out on the clock or the server rejects it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T00:00:00Z'))
    let reject = false
    const calls = stubApi((body) =>
      reject && body.action === 'set_flag'
        ? { ok: false, error: 'share session expired or invalid' }
        : { ...rowsFor(body), _share: { expires_at: '2026-12-19T01:00:00Z' } },
    )
    window.history.replaceState(null, '', '/#share=tok')
    const admin = useAdmin()
    await admin.initFromHash(window.location.hash)
    const tools = toolsOf(admin)

    reject = true
    calls.length = 0
    expect((await tools.set_belonging_flag.execute({ sheet: 'workman', row: 2, expected_title: 'Rain jacket', flagged: true })).error)
      .toMatch(/may have been saved/)
    expect(admin.phase.value).toBe('share-expired')

    const later = useAdmin()
    reject = false
    await later.initFromHash(window.location.hash)
    vi.setSystemTime(new Date('2026-12-19T01:00:01Z'))
    calls.length = 0
    expect((await toolsOf(later).add_belonging.execute({ sheet: 'workman', title: 'x', genre: '衣料' })).error)
      .toMatch(/Not signed in/)
    expect(calls).toEqual([])
  })

  it('drops a list load that finishes after the session ended', async () => {
    const pending = []
    const calls = stubApi(async (body) => {
      if (body.action === 'list_items') {
        await new Promise((resolve) => { pending.push(resolve) })
      }
      return rowsFor(body)
    })
    const releaseAll = () => pending.splice(0).forEach((resolve) => resolve())
    localStorage.setItem('everything-i-own-admin-session-token', 'owner-sess')
    const admin = useAdmin()
    const restoring = admin.restoreSession()
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    admin.logout()
    releaseAll()
    await restoring
    expect(admin.items.value).toEqual([])
    expect(calls.length).toBeGreaterThan(0)

    // The cross-sheet view too.
    localStorage.setItem('everything-i-own-admin-session-token', 'owner-sess')
    const all = useAdmin()
    all.currentSheet.value = 'all'
    const restoringAll = all.restoreSession()
    await vi.waitFor(() => expect(pending).toHaveLength(6))
    all.logout()
    releaseAll()
    await restoringAll
    expect(all.combined.value).toEqual([])
  })

  it('is wired into the app with the edit-form guard', async () => {
    stubApi(rowsFor)
    localStorage.setItem('everything-i-own-admin-session-token', 'owner-sess')
    window.history.replaceState(null, '', '/')
    const registered = {}
    document.modelContext = { registerTool: (tool) => { registered[tool.name] = tool } }
    const wrapper = mount(App)
    await flushPromises()
    // Open the edit form on the first workman row.
    await wrapper.find('button[title="編集"]').trigger('click')
    await flushPromises()
    expect((await registered.delete_belonging.execute({ sheet: 'workman', row: 3, expected_title: 'Gloves', confirm: true })).error)
      .toMatch(/edit form/)
    expect((await registered.update_belonging.execute({ sheet: 'variety', row: 2, expected_title: 'x', comment: 'x' })).error)
      .toMatch(/No item at row 2 of variety/)
    wrapper.unmount()
  })
})
