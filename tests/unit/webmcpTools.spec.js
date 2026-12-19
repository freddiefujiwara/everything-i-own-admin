import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import App from '../../src/App.vue'
import { useAdmin } from '../../src/composables/useAdmin.js'
import { createBelongingsTools } from '../../src/webmcpTools.js'

const ROWS = {
  workman: [
    { row: 2, title: 'Rain jacket', image: 'https://img.example/a.jpg', url: 'https://example.com/a', price: '¥1,500', unit: 2, genre: '衣料', comment: 'Blue', flag: '整理対象' },
    { row: 3, title: 'Gloves', image: 'data:image/png;base64,AAAA', url: '', price: '', unit: '', genre: '衣料', comment: 'x'.repeat(800) },
  ],
  variety: [{ row: 2, title: 'Hook', price: 110, unit: 3, genre: '住まい' }],
  others: [],
  room: [{ row: 2, title: 'Lamp', price: 3000, unit: 1, genre: null, room_url: 'https://room.rakuten.co.jp/x/1', flag: '整理対象' }],
  apps: [],
  subscriptions: [{ row: 2, title: 'Music', price: 'abc', unit: 0, genre: 'サブスクリプション', comment: 'family plan' }],
}

const fakeAdmin = (overrides = {}) => ({
  phase: ref('ready'),
  genres: ref(['衣料', '住まい']),
  readSheetItems: vi.fn(async (key) => ({ ok: true, items: ROWS[key] })),
  ...overrides,
})

const toolMap = (admin) =>
  Object.fromEntries(createBelongingsTools(admin).map((tool) => [tool.name, tool]))

afterEach(() => {
  delete document.modelContext
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('belongings WebMCP tools', () => {
  it('defines read-only tools with schemas', () => {
    const tools = createBelongingsTools(fakeAdmin())
    expect(tools.map((tool) => tool.name)).toEqual([
      'get_belongings_summary',
      'list_belongings',
      'get_belonging',
    ])
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true)
      expect(tool.inputSchema.type).toBe('object')
    }
  })

  it('returns an error when the page is not signed in', async () => {
    const admin = fakeAdmin({ phase: ref('gate') })
    for (const tool of Object.values(toolMap(admin))) {
      expect((await tool.execute({ sheet: 'workman', row: 2 })).error).toMatch(/Not signed in/)
    }
    expect(admin.readSheetItems).not.toHaveBeenCalled()
  })

  it('returns an error when a sheet read fails or throws', async () => {
    const failing = toolMap(fakeAdmin({ readSheetItems: async () => ({ ok: false, error: 'boom' }) }))
    expect((await failing.get_belongings_summary.execute()).error).toMatch(/boom/)
    expect((await failing.list_belongings.execute()).error).toMatch(/boom/)
    expect((await failing.get_belonging.execute({ sheet: 'room', row: 2 })).error).toMatch(/boom/)
    const blank = toolMap(fakeAdmin({ readSheetItems: async () => ({ ok: false }) }))
    expect((await blank.list_belongings.execute()).error).toMatch(/unknown error/)
    const throwing = toolMap(fakeAdmin({ readSheetItems: async () => { throw new Error('offline') } }))
    expect((await throwing.list_belongings.execute()).error).toMatch(/offline/)
  })

  it('summarizes every sheet', async () => {
    const result = await toolMap(fakeAdmin()).get_belongings_summary.execute()
    expect(result.total_items).toBe(5)
    expect(result.genres).toEqual(['衣料', '住まい'])
    expect(result.sheets).toHaveLength(6)
    expect(result.sheets[0]).toEqual({ key: 'workman', label: 'ワークマン', items: 2, flagged: 1, total_price: 3000 })
    expect(result.sheets.find((sheet) => sheet.key === 'variety').total_price).toBe(330)
    expect(result.sheets.find((sheet) => sheet.key === 'subscriptions').total_price).toBe(0)
  })

  it('lists items with filters and paging', async () => {
    const admin = fakeAdmin()
    const { list_belongings: list } = toolMap(admin)
    const all = await list.execute()
    expect(all.total_matches).toBe(5)
    expect(all.items[0]).toEqual({
      sheet: 'workman', row: 2, title: 'Rain jacket', price: 1500, unit: 2, genre: '衣料', flagged: true,
    })
    expect(all.items.find((item) => item.sheet === 'room').genre).toBe('')

    admin.readSheetItems.mockClear()
    expect((await list.execute({ sheet: 'workman' })).total_matches).toBe(2)
    expect(admin.readSheetItems).toHaveBeenCalledTimes(1)
    expect((await list.execute({ sheet: 'nope' })).total_matches).toBe(5)
    expect((await list.execute({ flagged_only: true })).items.map((item) => item.title)).toEqual(['Rain jacket', 'Lamp'])
    expect((await list.execute({ genre: '衣料' })).total_matches).toBe(2)
    expect((await list.execute({ query: ' FAMILY ' })).items.map((item) => item.title)).toEqual(['Music'])
    expect((await list.execute({ query: 'hook' })).items[0].unit).toBe(3)
    expect((await list.execute({ query: 7 })).total_matches).toBe(5)

    const page = await list.execute({ limit: 2, offset: 2 })
    expect(page).toMatchObject({ total_matches: 5, offset: 2, returned: 2 })
    expect((await list.execute({ limit: 1000 })).returned).toBe(5)
    expect((await list.execute({ limit: 'x', offset: -1 })).offset).toBe(0)
    expect((await list.execute(null)).total_matches).toBe(5)
  })

  it('gets one item with trimmed text and only http links', async () => {
    const { get_belonging: get } = toolMap(fakeAdmin())
    expect(await get.execute({ sheet: 'workman', row: 2 })).toMatchObject({
      title: 'Rain jacket',
      comment: 'Blue',
      url: 'https://example.com/a',
      room_url: null,
      image_url: 'https://img.example/a.jpg',
    })
    const gloves = await get.execute({ sheet: 'workman', row: '3' })
    expect(gloves.comment).toHaveLength(501)
    expect(gloves).toMatchObject({ price: null, unit: 1, url: null, image_url: null })
    expect((await get.execute({ sheet: 'room', row: 2 })).room_url).toBe('https://room.rakuten.co.jp/x/1')
    expect((await get.execute({ sheet: 'room', row: 9 })).error).toMatch(/No item at row 9/)
    expect((await get.execute({ sheet: 'bad', row: 2 })).error).toMatch(/Unknown sheet/)
  })

  it('treats a missing price as no price', async () => {
    const admin = fakeAdmin({ readSheetItems: async () => ({ ok: true, items: [{ row: 5, title: 'Box' }] }) })
    expect(await toolMap(admin).get_belonging.execute({ sheet: 'others', row: 5 })).toMatchObject({
      title: 'Box', price: null, unit: 1, genre: '', comment: '', flagged: false,
    })
  })

  it('reads sheets through the admin cache without touching the list', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      calls.push(body.action)
      if (body.action === 'list_items') {
        return body.sheet === 'room'
          ? { json: async () => ({ ok: false, error: 'nope' }) }
          : { json: async () => ({ ok: true, items: [{ row: 2, title: 'A' }, null] }) }
      }
      return { json: async () => ({ ok: true, genres: [] }) }
    }))
    const admin = useAdmin()
    expect(await admin.readSheetItems('workman')).toEqual({ ok: true, items: [{ row: 2, title: 'A' }] })
    expect(await admin.readSheetItems('workman')).toEqual({ ok: true, items: [{ row: 2, title: 'A' }] })
    expect(calls).toEqual(['list_items'])
    expect(await admin.readSheetItems('room')).toMatchObject({ ok: false, error: 'nope' })
    expect(admin.items.value).toEqual([])
  })

  it('is registered by the app on mount and removed on unmount', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ ok: true, items: [] }) })))
    const registered = []
    document.modelContext = {
      registerTool: (tool, { signal }) => registered.push({ tool, signal }),
    }
    const wrapper = mount(App)
    await flushPromises()
    expect(registered.map((entry) => entry.tool.name)).toEqual([
      'get_belongings_summary',
      'list_belongings',
      'get_belonging',
    ])
    expect((await registered[1].tool.execute({})).error).toMatch(/Not signed in/)
    wrapper.unmount()
    expect(registered.every((entry) => entry.signal.aborted)).toBe(true)
  })
})
