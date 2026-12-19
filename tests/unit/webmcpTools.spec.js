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

const fakeAdmin = (overrides = {}) => {
  const admin = {
    phase: ref('ready'),
    readSheetItems: vi.fn(async (key) => ({ ok: true, items: ROWS[key] })),
    readGenreNames: vi.fn(async () => ({ ok: true, genres: ['衣料', '住まい'] })),
    ...overrides,
  }
  admin.isSessionActive = () => admin.phase.value === 'ready'
  return admin
}

const toolMap = (admin) =>
  Object.fromEntries(createBelongingsTools(admin).map((tool) => [tool.name, tool]))

afterEach(() => {
  delete document.modelContext
  vi.unstubAllGlobals()
  vi.useRealTimers()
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
    const noGenres = toolMap(fakeAdmin({ readGenreNames: async () => ({ ok: false, error: 'denied' }) }))
    expect((await noGenres.get_belongings_summary.execute()).error).toBe('Could not read the genres: denied')
    const blankGenres = toolMap(fakeAdmin({ readGenreNames: async () => ({ ok: false }) }))
    expect((await blankGenres.get_belongings_summary.execute()).error).toMatch(/unknown error/)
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

  it('reads fresh from the server on every call, without the cache or the list', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      calls.push(body.sheet ? `${body.action}:${body.sheet}` : body.action)
      if (body.action === 'list_items') {
        return body.sheet === 'room'
          ? { json: async () => ({ ok: false, error: 'nope' }) }
          : { json: async () => ({ ok: true, items: [{ row: 2, title: 'A' }, null] }) }
      }
      return { json: async () => ({ ok: true, genres: ['衣料', 3] }) }
    }))
    const admin = useAdmin()
    await admin.initFromHash('#share=tok')
    await admin.selectSheet('variety')
    calls.length = 0
    const shownItems = admin.items.value
    // variety is in the screen's cache, but the tool read goes to the server anyway.
    expect(await admin.readSheetItems('variety')).toEqual({ ok: true, items: [{ row: 2, title: 'A' }] })
    expect(await admin.readSheetItems('apps')).toEqual({ ok: true, items: [{ row: 2, title: 'A' }] })
    expect(await admin.readSheetItems('apps')).toEqual({ ok: true, items: [{ row: 2, title: 'A' }] })
    expect(await admin.readGenreNames()).toEqual({ ok: true, genres: ['衣料'] })
    expect(calls).toEqual(['list_items:variety', 'list_items:apps', 'list_items:apps', 'list_genres'])
    expect(await admin.readSheetItems('room')).toMatchObject({ ok: false, error: 'nope' })
    expect(admin.items.value).toBe(shownItems)

    // The screen's own caching is unchanged: switching tabs re-serves its cache,
    // and the tool reads did not fill it (apps is read once by the screen).
    calls.length = 0
    await admin.selectSheet('workman')
    await admin.selectSheet('variety')
    await admin.selectSheet('apps')
    await admin.selectSheet('apps')
    expect(calls).toEqual(['list_items:apps'])
  })

  it('returns the server refusal after an earlier cached success (revoked share link)', async () => {
    let refusal = null
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      if (refusal && body.action !== 'revoke_session') {
        return { json: async () => ({ ok: false, error: refusal }) }
      }
      return { json: async () => ({ ok: true, items: [{ row: 2, title: 'Shared' }], genres: ['衣料'] }) }
    }))
    const admin = useAdmin()
    const tools = toolMap(admin)
    await admin.initFromHash('#share=tok')
    expect((await tools.list_belongings.execute({ sheet: 'workman' })).items[0].title).toBe('Shared')
    expect((await tools.get_belongings_summary.execute()).genres).toEqual(['衣料'])

    // The owner revoked the link on the server; workman is still in the screen's cache.
    refusal = 'share session revoked'
    expect(await tools.list_belongings.execute({ sheet: 'workman' })).toEqual({
      error: 'Not signed in (or the share link expired). Sign in on the page first.',
    })
    expect(admin.phase.value).toBe('share-expired')
    for (const tool of Object.values(tools)) {
      expect((await tool.execute({ sheet: 'workman', row: 2 })).error).toMatch(/Not signed in/)
    }
  })

  it('returns any other server refusal instead of cached rows', async () => {
    let refusal = null
    const reads = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      if (body.action === 'list_items') reads.push(body.sheet)
      if (refusal) {
        return { json: async () => ({ ok: false, error: refusal }) }
      }
      return { json: async () => ({ ok: true, items: [{ row: 2, title: 'Mine' }], genres: [] }) }
    }))
    localStorage.setItem('everything-i-own-admin-session-token', 'saved')
    const admin = useAdmin()
    const tools = toolMap(admin)
    await admin.restoreSession()
    expect((await tools.get_belonging.execute({ sheet: 'workman', row: 2 })).title).toBe('Mine')

    refusal = 'forbidden'
    expect(await tools.get_belonging.execute({ sheet: 'workman', row: 2 })).toEqual({
      error: 'Could not read the list: forbidden',
    })
    expect((await tools.get_belongings_summary.execute()).error).toMatch(/forbidden/)
    // The screen still serves its own cache for workman, as before.
    reads.length = 0
    await admin.selectSheet('workman')
    expect(reads).toEqual([])
    expect(admin.items.value[0].title).toBe('Mine')
  })

  it('stops answering and drops the cache after logout', async () => {
    const reads = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      if (body.action === 'exchange_session') {
        return { json: async () => ({ ok: true, session_token: 'sess' }) }
      }
      if (body.action === 'list_items') reads.push(body.sheet)
      return { json: async () => ({ ok: true, items: [{ row: 2, title: 'Secret' }], genres: [] }) }
    }))
    const admin = useAdmin()
    const tools = toolMap(admin)
    await admin.onCredential('x.eyJlbWFpbCI6Im9AZXhhbXBsZS5jb20ifQ.s')
    expect((await tools.list_belongings.execute({ sheet: 'workman' })).items[0].title).toBe('Secret')

    admin.logout()
    reads.length = 0
    for (const tool of Object.values(tools)) {
      expect((await tool.execute({ sheet: 'workman', row: 2 })).error).toMatch(/Not signed in/)
    }
    expect(await admin.readSheetItems('workman')).toMatchObject({ ok: false, error: /Signed out/ })
    expect(reads).toEqual([])

    // Signing in again reads fresh rows instead of the old session's cache.
    await admin.onCredential('x.eyJlbWFpbCI6Im9AZXhhbXBsZS5jb20ifQ.s')
    expect(reads).toEqual(['workman'])
  })

  it('does not cache or return rows read across a logout', async () => {
    let release
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      if (body.action === 'list_items' && body.sheet === 'apps') {
        await new Promise((resolve) => { release = resolve })
      }
      return { json: async () => ({ ok: true, items: [{ row: 2, title: 'Late' }], genres: [] }) }
    }))
    const admin = useAdmin()
    await admin.initFromHash('#share=tok')
    const pending = admin.readSheetItems('apps')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    admin.logout()
    release()
    expect(await pending).toMatchObject({ ok: false, error: /Signed out/ })

    // The late rows were not cached for the next session either.
    release = undefined
    await admin.initFromHash('#share=tok2')
    const next = admin.readSheetItems('apps')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release()
    expect(await next).toEqual({ ok: true, items: [{ row: 2, title: 'Late' }] })
  })

  it('stops answering once the share link has expired, even from the cache', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T00:00:00Z'))
    const fetchMock = vi.fn(async () => ({
      json: async () => ({
        ok: true,
        items: [{ row: 2, title: 'Cached' }],
        genres: [],
        _share: { expires_at: '2026-12-19T01:00:00Z' },
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const admin = useAdmin()
    const tools = toolMap(admin)
    await admin.initFromHash('#share=tok')
    expect((await tools.list_belongings.execute({ sheet: 'workman' })).items[0].title).toBe('Cached')

    vi.setSystemTime(new Date('2026-12-19T01:00:01Z'))
    fetchMock.mockClear()
    for (const tool of Object.values(tools)) {
      expect((await tool.execute({ sheet: 'workman', row: 2 })).error).toMatch(/share link expired/)
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(admin.isSessionActive()).toBe(false)
  })

  it('drops the cache when the server rejects the share link or the session', async () => {
    let reject = false
    const reads = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      if (body.action === 'list_items') reads.push(body.sheet)
      if (reject && body.sheet === 'apps') {
        return { json: async () => ({ ok: false, error: reject }) }
      }
      return { json: async () => ({ ok: true, items: [{ row: 2, title: 'A' }], genres: [] }) }
    }))
    const share = useAdmin()
    await share.initFromHash('#share=tok')
    reject = 'share session expired or invalid'
    expect(await share.readSheetItems('apps')).toMatchObject({ ok: false, error: /Signed out/ })
    expect(share.phase.value).toBe('share-expired')

    reject = false
    localStorage.setItem('everything-i-own-admin-session-token', 'saved')
    const owner = useAdmin()
    await owner.restoreSession()
    reads.length = 0
    reject = 'session expired or invalid'
    expect(await owner.readSheetItems('apps')).toMatchObject({ ok: false, error: /Signed out/ })
    expect(owner.phase.value).toBe('gate')
    reject = false
    localStorage.setItem('everything-i-own-admin-session-token', 'saved')
    await owner.restoreSession()
    expect(reads).toEqual(['apps', 'workman'])
  })

  it('drops an answer when the page signs out while a tool reads', async () => {
    const admin = fakeAdmin()
    admin.readSheetItems = vi.fn(async (key) => {
      admin.phase.value = 'gate'
      return { ok: true, items: ROWS[key] }
    })
    expect((await toolMap(admin).list_belongings.execute()).error).toMatch(/Not signed in/)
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
      'add_belonging',
      'update_belonging',
      'delete_belonging',
      'set_belonging_flag',
    ])
    expect((await registered[1].tool.execute({})).error).toMatch(/Not signed in/)
    wrapper.unmount()
    expect(registered.every((entry) => entry.signal.aborted)).toBe(true)
  })
})
