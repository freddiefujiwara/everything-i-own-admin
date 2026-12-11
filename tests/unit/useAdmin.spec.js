import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAdmin } from '../../src/composables/useAdmin.js'

const toBase64Url = (obj) =>
  Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const credential = (payload) => `${toBase64Url({ alg: 'RS256' })}.${toBase64Url(payload)}.sig`

const ITEMS = [
  { row: 2, title: 'A', image: '', url: '', price: 100, unit: 1, genre: 'G', comment: '' },
]

const routeFetch = (handler) => {
  const calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      calls.push(body)
      return { json: async () => handler(body) }
    }),
  )
  return calls
}

const okHandler = (body) => {
  if (body.action === 'exchange_session')
    return { ok: true, session_token: 'sess-token', expires_at: '2026-12-11T00:00:00.000Z' }
  if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
  if (body.action === 'issue_share')
    return { ok: true, share_token: 'tok', expires_at: '2026-12-07T00:00:00.000Z' }
  if (body.action === 'revoke_share') return { ok: true, revoked: true }
  return { ok: true, row: body.row || 4 }
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('useAdmin', () => {
  it('boots to the gate without a share hash or a saved session', async () => {
    const admin = useAdmin()
    expect(admin.phase.value).toBe('boot')
    expect(await admin.initFromHash('')).toBe(false)
    expect(admin.phase.value).toBe('boot')
    expect(await admin.restoreSession()).toBe(false)
    expect(admin.phase.value).toBe('gate')
  })

  it('loads items after a Google credential', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.phase.value).toBe('ready')
    expect(admin.email.value).toBe('owner@example.com')
    expect(admin.items.value).toEqual(ITEMS)
    expect(admin.listStatus.value).toBe('1件')
    expect(calls[0]).toMatchObject({ action: 'exchange_session' })
    expect(calls[0].idToken).toContain('.')
    expect(calls[1]).toMatchObject({ action: 'list_items', sheet: 'workman' })
    expect(calls[1].session_token).toBe('sess-token')
    expect(localStorage.getItem('everything-i-own-admin-session-token')).toBe('sess-token')
    expect(localStorage.getItem('everything-i-own-admin-session-email')).toBe('owner@example.com')
  })

  it('returns to the gate when the server rejects the account', async () => {
    routeFetch(() => ({ ok: false, status: 403, error: 'forbidden email' }))
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'stranger@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('このアカウントでは利用できません。')
  })

  it('treats a forbidden error as a rejected account even without a status', async () => {
    routeFetch(() => ({ ok: false, error: 'forbidden email' }))
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'stranger@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('このアカウントでは利用できません。')
  })

  it('shows the generic sign-in failure when verification fails', async () => {
    routeFetch(() => ({ ok: false, status: 401, error: 'token verification failed' }))
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('ログインに失敗しました。もう一度お試しください。')
  })

  it('tolerates an undecodable credential and still asks the server', async () => {
    routeFetch(() => ({ ok: false, status: 401, error: 'token verification failed' }))
    const admin = useAdmin()
    await admin.onCredential('not-a-jwt')
    expect(admin.email.value).toBe('')
    expect(admin.phase.value).toBe('gate')
  })

  it('falls back to a generic message when a load error has no text', async () => {
    routeFetch(() => ({ ok: false }))
    const admin = useAdmin()
    await admin.loadItems()
    expect(admin.listStatus.value).toBe('読み込みに失敗しました')
  })

  it('leaves the email blank when the token payload has none', async () => {
    routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ sub: '123' }))
    expect(admin.email.value).toBe('')
    expect(admin.phase.value).toBe('ready')
  })

  it('reports a network failure while loading', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const admin = useAdmin()
    const res = await admin.loadItems()
    expect(res.ok).toBe(false)
    expect(admin.listStatus.value).toBe('読み込みに失敗しました')
  })

  it('shows a server error while loading', async () => {
    routeFetch(() => ({ ok: false, error: 'sheet is not editable: room' }))
    const admin = useAdmin()
    await admin.loadItems()
    expect(admin.listStatus.value).toBe('sheet is not editable: room')
  })

  it('switches sheets and reloads', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('variety')
    expect(admin.currentSheet.value).toBe('variety')
    expect(calls[calls.length - 1]).toMatchObject({ action: 'list_items', sheet: 'variety' })
  })

  it('creates, updates and deletes items, reloading after each success', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const before = calls.filter((c) => c.action === 'list_items').length

    await admin.createItem({ title: 'N' })
    expect(calls.find((c) => c.action === 'create_item')).toMatchObject({
      sheet: 'workman',
      item: { title: 'N' },
    })
    await admin.updateItem(2, { title: 'U' })
    expect(calls.find((c) => c.action === 'update_item')).toMatchObject({ row: 2 })
    await admin.deleteItem(2)
    expect(calls.find((c) => c.action === 'delete_item')).toMatchObject({ row: 2 })
    expect(calls.filter((c) => c.action === 'list_items').length).toBe(before + 3)
  })

  it('sets a flag by row and reloads the list', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const before = calls.filter((c) => c.action === 'list_items').length
    const res = await admin.setFlag({ row: 2 }, true)
    expect(res.ok).toBe(true)
    const sent = calls.find((c) => c.action === 'set_flag')
    expect(sent).toMatchObject({ sheet: 'workman', row: 2, flagged: true })
    expect(sent.url).toBeUndefined()
    expect(calls.filter((c) => c.action === 'list_items').length).toBe(before + 1)
  })

  it('sets a room flag by URL and reloads the list', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('room')
    const before = calls.filter((c) => c.action === 'list_items').length
    await admin.setFlag({ url: 'https://room.example/1' }, false)
    const sent = calls.find((c) => c.action === 'set_flag')
    expect(sent).toMatchObject({ sheet: 'room', url: 'https://room.example/1', flagged: false })
    expect(sent.row).toBeUndefined()
    expect(calls.filter((c) => c.action === 'list_items').length).toBe(before + 1)
  })

  it('loads the combined view across every sheet, tagging the source', async () => {
    const SUBS = [{ row: 2, title: 'NHK', image: '', url: '', price: 100, unit: 1, genre: 'サブスクリプション', comment: '' }]
    routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return { ok: true, sheet: 'subscriptions', items: SUBS }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('all')
    // workman, variety, others, room and apps return ITEMS each; the
    // subscriptions sheet returns SUBS.
    expect(admin.combined.value).toHaveLength(6)
    expect(admin.combined.value[0]).toMatchObject({ title: 'A', sheet: 'workman', kind: 'items' })
    expect(admin.combined.value[3]).toMatchObject({ title: 'A', sheet: 'room', kind: 'room' })
    expect(admin.combined.value[5]).toMatchObject({ title: 'NHK', sheet: 'subscriptions', kind: 'items' })
    expect(admin.listStatus.value).toBe('6件')
  })

  it('serves a revisited sheet from the cache without another read', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('variety')
    await admin.selectSheet('workman')
    const reads = calls.filter((c) => c.action === 'list_items')
    expect(reads.filter((c) => c.sheet === 'workman')).toHaveLength(1)
    expect(reads.filter((c) => c.sheet === 'variety')).toHaveLength(1)
    expect(admin.items.value).toEqual(ITEMS)
  })

  it('reads the sheets in parallel for the combined view', async () => {
    const pending = []
    const calls = routeFetch((body) => {
      if (body.action === 'exchange_session')
        return { ok: true, session_token: 'sess-token', expires_at: '2026-12-11T00:00:00.000Z' }
      if (body.action === 'list_items' && body.sheet === 'workman')
        return { ok: true, sheet: 'workman', items: ITEMS }
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return new Promise((resolve) => pending.push(() => resolve({ ok: true, sheet: 'subscriptions', items: [] })))
      if (body.action === 'list_items')
        return new Promise((resolve) => pending.push(() => resolve({ ok: true, sheet: body.sheet, items: ITEMS })))
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const before = calls.filter((c) => c.action === 'list_items').length
    const done = admin.selectSheet('all')
    await new Promise((r) => setTimeout(r, 0))
    // workman comes from the cache; the other five sheets' reads
    // were all issued before any of them resolved
    const issued = calls.filter((c) => c.action === 'list_items').slice(before)
    expect(new Set(issued.map((c) => c.sheet))).toEqual(
      new Set(['variety', 'others', 'room', 'apps', 'subscriptions']),
    )
    expect(pending).toHaveLength(5)
    pending.forEach((resolve) => resolve())
    await done
    expect(admin.combined.value).toHaveLength(5)
  })

  it('reload drops the cache for the current sheet only', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('variety')
    await admin.reload()
    await admin.selectSheet('workman')
    const reads = calls.filter((c) => c.action === 'list_items')
    // variety was read twice (initial + reload), workman stayed cached
    expect(reads.filter((c) => c.sheet === 'variety')).toHaveLength(2)
    expect(reads.filter((c) => c.sheet === 'workman')).toHaveLength(1)
  })

  it('reload in the combined view drops every sheet', async () => {
    const calls = routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return { ok: true, sheet: 'subscriptions', items: [] }
      return okHandler(body)
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('all')
    const before = calls.filter((c) => c.action === 'list_items').length
    await admin.reload()
    const reads = calls.filter((c) => c.action === 'list_items').slice(before)
    expect(new Set(reads.map((c) => c.sheet)).size).toBe(6)
  })

  it('refetches a sheet after a mutation despite the cache', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.createItem({ title: 'B' })
    const reads = calls.filter((c) => c.action === 'list_items' && c.sheet === 'workman')
    expect(reads).toHaveLength(2)
  })

  it('reports the failing sheet error in the combined view', async () => {
    routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'variety') return { ok: false, error: 'variety boom' }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('all')
    expect(admin.listStatus.value).toBe('variety boom')
    expect(admin.combined.value).toEqual([])
  })

  it('falls back to a generic message when a combined sheet fails without a reason', async () => {
    routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'room') return { ok: false }
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return { ok: true, sheet: 'subscriptions', items: [] }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('all')
    expect(admin.listStatus.value).toBe('読み込みに失敗しました')
  })

  it('reports a generic failure when the combined load throws', async () => {
    routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'others') throw new Error('down')
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.selectSheet('all')
    expect(res).toBeUndefined()
    expect(admin.listStatus.value).toBe('読み込みに失敗しました')
  })

  it('flags an entry from the combined view through its own sheet', async () => {
    const calls = routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return { ok: true, sheet: 'subscriptions', items: [] }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true, row: body.row || 4 }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('all')
    await admin.setFlag({ sheet: 'room', url: 'https://room.example/9' }, true)
    expect(calls.filter((c) => c.action === 'set_flag')[0]).toMatchObject({
      sheet: 'room',
      url: 'https://room.example/9',
      flagged: true,
    })
    await admin.setFlag({ sheet: 'subscriptions', row: 3 }, false)
    expect(calls.filter((c) => c.action === 'set_flag')[1]).toMatchObject({
      sheet: 'subscriptions',
      row: 3,
      flagged: false,
    })
  })

  it('surfaces a failed update without reloading', async () => {
    routeFetch((body) =>
      body.action === 'list_items'
        ? { ok: true, sheet: body.sheet, items: ITEMS }
        : { ok: false, error: 'boom' },
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.updateItem(2, { title: 'X' })
    expect(res.ok).toBe(false)
  })

  it('surfaces a failed create without reloading', async () => {
    routeFetch((body) =>
      body.action === 'list_items'
        ? { ok: true, sheet: body.sheet, items: ITEMS }
        : { ok: false, error: 'boom' },
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.createItem({ title: 'X' })
    expect(res.ok).toBe(false)
  })

  it('reloads the list after a delete even when the delete fails', async () => {
    const calls = routeFetch((body) =>
      body.action === 'exchange_session'
        ? { ok: true, session_token: 'sess-token' }
        : body.action === 'list_items'
          ? { ok: true, sheet: body.sheet, items: ITEMS }
          : { ok: false, error: 'row out of range: 9' },
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.deleteItem(9)
    expect(res.ok).toBe(false)
    expect(calls.filter((c) => c.action === 'list_items')).toHaveLength(2)
  })

  it('deletes from an explicitly named sheet', async () => {
    const calls = routeFetch((body) =>
      body.action === 'exchange_session'
        ? { ok: true, session_token: 'sess-token' }
        : body.action === 'list_items'
          ? { ok: true, sheet: body.sheet, items: ITEMS }
          : { ok: true },
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.deleteItem(4, 'others')
    expect(res.ok).toBe(true)
    expect(calls.filter((c) => c.action === 'delete_item')[0]).toMatchObject({
      sheet: 'others',
      row: 4,
    })
  })

  it('does not reload after a failed create', async () => {
    const calls = routeFetch((body) =>
      body.action === 'exchange_session'
        ? { ok: true, session_token: 'sess-token' }
        : body.action === 'list_items'
          ? { ok: true, sheet: body.sheet, items: ITEMS }
          : { ok: false, error: 'nope' },
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const res = await admin.createItem({ title: 'x' })
    expect(res.ok).toBe(false)
    expect(calls.filter((c) => c.action === 'list_items')).toHaveLength(1)
  })

  it('exposes a loading flag while a list load is in flight', async () => {
    let resolveList
    routeFetch((body) => {
      if (body.action === 'list_items')
        return new Promise((resolve) => {
          resolveList = () => resolve({ ok: true, sheet: body.sheet, items: ITEMS })
        })
      return { ok: true, genres: [] }
    })
    const admin = useAdmin()
    const pending = admin.loadItems()
    expect(admin.loading.value).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    resolveList()
    await pending
    expect(admin.loading.value).toBe(false)
    expect(admin.items.value).toEqual(ITEMS)
  })

  it('clears the loading flag when the load fails', async () => {
    routeFetch(() => ({ ok: false, status: 403, error: 'forbidden email' }))
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'stranger@example.com' }))
    expect(admin.loading.value).toBe(false)
  })

  it('loads the genre options after sign-in', async () => {
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      if (body.action === 'list_genres') return { ok: true, genres: ['【衣】服にまつわる物', '【住】暮らしにまつわる物'] }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.genres.value).toEqual(['【衣】服にまつわる物', '【住】暮らしにまつわる物'])
  })

  it('keeps genres empty when the genre call fails or throws', async () => {
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      if (body.action === 'list_genres') throw new Error('down')
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.genres.value).toEqual([])
  })

  it('loads subscriptions on the subscriptions sheet', async () => {
    const SUBS = [{ row: 2, title: 'NHK', image: '', url: '', price: 21765, unit: 1, genre: 'サブスクリプション', comment: 'tv' }]
    routeFetch((body) => {
      if (body.action === 'list_items' && body.sheet === 'subscriptions')
        return { ok: true, sheet: 'subscriptions', items: SUBS }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      return { ok: true, genres: [] }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    await admin.selectSheet('subscriptions')
    expect(admin.items.value).toEqual(SUBS)
    expect(admin.listStatus.value).toBe('1件')
  })

  it('authenticates with a share token from the hash', async () => {
    const calls = routeFetch((body) => ({
      ok: true,
      sheet: body.sheet,
      items: ITEMS,
      _share: { expires_at: '2026-12-07T00:00:00.000Z' },
    }))
    const admin = useAdmin()
    expect(await admin.initFromHash('#share=tok123')).toBe(true)
    expect(admin.isShareSession.value).toBe(true)
    expect(admin.phase.value).toBe('ready')
    expect(admin.shareExpiresAt.value).toBe('2026-12-07T00:00:00.000Z')
    expect(calls[0]).toMatchObject({ share_token: 'tok123' })
  })

  it('moves to the expired state when the share session is rejected', async () => {
    routeFetch(() => ({ ok: false, status: 401, error: 'share session expired or invalid' }))
    const admin = useAdmin()
    await admin.initFromHash('#share=dead')
    expect(admin.phase.value).toBe('share-expired')
  })

  it('issues and revokes share links with the owner token', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    const issued = await admin.issueShare()
    expect(issued.share_token).toBe('tok')
    expect(calls.find((c) => c.action === 'issue_share').session_token).toBe('sess-token')
    const revoked = await admin.revokeShare()
    expect(revoked.revoked).toBe(true)
  })

  it('logs out back to the gate', async () => {
    routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    admin.logout()
    expect(admin.phase.value).toBe('gate')
    expect(admin.email.value).toBe('')
  })

  it('stays on the gate when the exchange returns no session token', async () => {
    routeFetch((body) =>
      body.action === 'exchange_session' ? { ok: true } : okHandler(body),
    )
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('ログインに失敗しました。もう一度お試しください。')
  })

  it('stays on the gate when the exchange request itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('ログインに失敗しました。もう一度お試しください。')
  })

  it('returns to the gate with an expiry notice when the session dies after sign-in', async () => {
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      return { ok: false, status: 401, error: 'session expired or invalid' }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('ログインの有効期限が切れました。再度ログインしてください。')
    expect(localStorage.getItem('everything-i-own-admin-session-token')).toBeNull()
  })

  it('restores a saved session without a Google sign-in', async () => {
    const calls = routeFetch(okHandler)
    localStorage.setItem('everything-i-own-admin-session-token', 'saved-token')
    localStorage.setItem('everything-i-own-admin-session-email', 'owner@example.com')
    const admin = useAdmin()
    expect(await admin.restoreSession()).toBe(true)
    expect(admin.phase.value).toBe('ready')
    expect(admin.email.value).toBe('owner@example.com')
    expect(admin.items.value).toEqual(ITEMS)
    expect(calls[0]).toMatchObject({ action: 'list_items', session_token: 'saved-token' })
  })

  it('reports no session when nothing was saved', async () => {
    routeFetch(okHandler)
    const admin = useAdmin()
    expect(await admin.restoreSession()).toBe(false)
    expect(admin.phase.value).toBe('gate')
  })

  it('drops a saved session that the server no longer accepts', async () => {
    routeFetch(() => ({ ok: false, status: 401, error: 'session expired or invalid' }))
    localStorage.setItem('everything-i-own-admin-session-token', 'dead-token')
    const admin = useAdmin()
    expect(await admin.restoreSession()).toBe(false)
    expect(admin.phase.value).toBe('gate')
    expect(admin.gateError.value).toBe('ログインの有効期限が切れました。再度ログインしてください。')
    expect(localStorage.getItem('everything-i-own-admin-session-token')).toBeNull()
  })

  it('revokes the session on logout and clears the saved copy', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    admin.logout()
    expect(calls.find((c) => c.action === 'revoke_session')).toMatchObject({
      session_token: 'sess-token',
    })
    expect(localStorage.getItem('everything-i-own-admin-session-token')).toBeNull()
  })

  it('logs out without a revoke call when there is no session', async () => {
    const calls = routeFetch(okHandler)
    const admin = useAdmin()
    admin.logout()
    expect(admin.phase.value).toBe('gate')
    expect(calls).toHaveLength(0)
  })

  it('still logs out when the revoke request fails', async () => {
    routeFetch(okHandler)
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    admin.logout()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(admin.phase.value).toBe('gate')
  })
})

describe('useAdmin read retries', () => {
  it('retries a read that fails at the transport level, then succeeds', async () => {
    let listCalls = 0
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') {
        listCalls++
        if (listCalls <= 2) throw new Error('Failed to fetch')
        return { ok: true, sheet: body.sheet, items: ITEMS }
      }
      return { ok: true, genres: [] }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.items.value).toEqual(ITEMS)
    expect(listCalls).toBe(3)
    expect(admin.listStatus.value).toBe('1件')
  })

  it('gives up after three attempts and reports the failure', async () => {
    let listCalls = 0
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') {
        listCalls++
        throw new Error('Failed to fetch')
      }
      return { ok: true, genres: [] }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(listCalls).toBe(3)
    expect(admin.listStatus.value).toBe('読み込みに失敗しました')
    expect(admin.loading.value).toBe(false)
  })

  it('does not retry a business error', async () => {
    let listCalls = 0
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') {
        listCalls++
        return { ok: false, error: 'sheet is not editable: room' }
      }
      return { ok: true, genres: [] }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(listCalls).toBe(1)
    expect(admin.listStatus.value).toBe('sheet is not editable: room')
  })

  it('retries the genre read once and still fills the options', async () => {
    let genreCalls = 0
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'list_items') return { ok: true, sheet: body.sheet, items: ITEMS }
      if (body.action === 'list_genres') {
        genreCalls++
        if (genreCalls === 1) throw new Error('Failed to fetch')
        return { ok: true, genres: ['G1'] }
      }
      return { ok: true }
    })
    const admin = useAdmin()
    await admin.onCredential(credential({ email: 'owner@example.com' }))
    expect(admin.genres.value).toEqual(['G1'])
    expect(genreCalls).toBe(2)
  })
})

describe('useAdmin delete without full reload', () => {
  const ROW_A = { row: 2, title: 'A', image: '', url: '', price: 100, unit: 1, genre: 'G', comment: '' }
  const ROW_B = { row: 3, title: 'B', image: '', url: '', price: 200, unit: 1, genre: 'G', comment: '' }
  const signInOwner = (admin) => admin.onCredential(credential({ email: 'owner@example.com' }))

  // A handler whose post-delete re-read of the deleted sheet stays
  // pending until the test resolves it, so the "reconciling" state
  // can be observed deterministically.
  const deferredReconcile = (freshItems) => {
    let deleted = false
    let deferredUsed = false
    let resolveReconcile
    const calls = routeFetch((body) => {
      if (body.action === 'exchange_session')
        return { ok: true, session_token: 'sess-token', expires_at: '2026-12-11T00:00:00.000Z' }
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true, row: body.row }
      }
      if (body.action === 'list_items') {
        if (deleted && body.sheet === 'workman') {
          if (!deferredUsed) {
            deferredUsed = true
            return new Promise((resolve) => {
              resolveReconcile = () => resolve({ ok: true, sheet: body.sheet, items: freshItems })
            })
          }
          return { ok: true, sheet: body.sheet, items: freshItems }
        }
        return { ok: true, sheet: body.sheet, items: [ROW_A, ROW_B] }
      }
      return { ok: true }
    })
    return {
      calls,
      resolve: async () => {
        await vi.waitFor(() => expect(resolveReconcile).toBeDefined())
        resolveReconcile()
      },
    }
  }

  it('removes only the deleted row on screen and re-reads the sheet in the background', async () => {
    const { calls, resolve } = deferredReconcile([{ ...ROW_B, row: 2 }])
    const admin = useAdmin()
    await signInOwner(admin)
    expect(admin.items.value).toEqual([ROW_A, ROW_B])

    const res = await admin.deleteItem(2)
    expect(res.ok).toBe(true)
    // The deleted row is gone at once; the other rows stay put and
    // the list is never hidden behind a loading state.
    expect(admin.items.value).toEqual([ROW_B])
    expect(admin.listStatus.value).toBe('1件')
    expect(admin.loading.value).toBe(false)
    expect(admin.isReconciling('workman')).toBe(true)
    expect(calls.filter((c) => c.action === 'list_items')).toHaveLength(2)

    await resolve()
    await vi.waitFor(() => expect(admin.isReconciling('workman')).toBe(false))
    // The re-read swaps in the fresh rows with their shifted numbers.
    expect(admin.items.value).toEqual([{ ...ROW_B, row: 2 }])
    expect(admin.listStatus.value).toBe('1件')
  })

  it('refuses row-keyed mutations against the sheet until the re-read returns', async () => {
    const { calls, resolve } = deferredReconcile([{ ...ROW_B, row: 2 }])
    const admin = useAdmin()
    await signInOwner(admin)
    await admin.deleteItem(2)
    expect(admin.isReconciling('workman')).toBe(true)

    for (const attempt of [
      () => admin.deleteItem(3),
      () => admin.updateItem(3, { title: 'X' }),
      () => admin.setFlag({ row: 3 }, true),
    ]) {
      const res = await attempt()
      expect(res.ok).toBe(false)
      expect(res.error).toBe('最新の状態を確認しています。少し待ってからもう一度お試しください。')
    }
    const mutations = calls.filter((c) =>
      ['delete_item', 'update_item', 'set_flag'].includes(c.action),
    )
    expect(mutations).toHaveLength(1)

    await resolve()
    await vi.waitFor(() => expect(admin.isReconciling('workman')).toBe(false))
    const retry = await admin.setFlag({ row: 2 }, true)
    expect(retry.ok).toBe(true)
  })

  it('keeps the cross-sheet list in sheet order when the deleted sheet is reconciled', async () => {
    const { resolve } = deferredReconcile([{ ...ROW_B, row: 2 }])
    const admin = useAdmin()
    await signInOwner(admin)
    await admin.selectSheet('all')
    const before = admin.combined.value.map((entry) => `${entry.sheet}:${entry.title}`)
    expect(before).toContain('workman:A')

    await admin.deleteItem(2, 'workman')
    // The deleted entry leaves the cross-sheet list at once; the
    // other sheets' rows, including their own row-2 entries, stay.
    expect(
      admin.combined.value.some((entry) => entry.sheet === 'workman' && entry.title === 'A'),
    ).toBe(false)
    expect(admin.isReconciling('workman')).toBe(true)

    await resolve()
    await vi.waitFor(() => expect(admin.isReconciling('workman')).toBe(false))
    const sheets = admin.combined.value.map((entry) => entry.sheet)
    expect(sheets).toEqual([
      'workman',
      'variety',
      'variety',
      'others',
      'others',
      'room',
      'room',
      'apps',
      'apps',
      'subscriptions',
      'subscriptions',
    ])
    const workman = admin.combined.value.find((entry) => entry.sheet === 'workman')
    expect(workman).toMatchObject({ row: 2, title: 'B', kind: 'items' })
  })

  it('reports the server reason when the post-delete re-read fails, and stays blocked', async () => {
    let deleted = false
    let failedOnce = false
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true, row: body.row }
      }
      if (body.action === 'list_items') {
        if (deleted && !failedOnce) {
          failedOnce = true
          return { ok: false, error: 'read failed' }
        }
        return deleted
          ? { ok: true, sheet: body.sheet, items: [{ ...ROW_B, row: 2 }] }
          : { ok: true, sheet: body.sheet, items: [ROW_A, ROW_B] }
      }
      return { ok: true }
    })
    const admin = useAdmin()
    await signInOwner(admin)
    const res = await admin.deleteItem(2)
    expect(res.ok).toBe(true)
    await vi.waitFor(() => expect(admin.listStatus.value).toBe('read failed'))
    // The re-read failed, so the rows on screen may carry stale row
    // numbers: mutations against the sheet stay refused.
    expect(admin.isReconciling('workman')).toBe(true)
    const blocked = await admin.deleteItem(3)
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toBe('最新の状態を確認しています。少し待ってからもう一度お試しください。')
    // A successful fresh read (here, the 再読み込み button's path)
    // reconciles the rows and lifts the block.
    await admin.reload()
    expect(admin.isReconciling('workman')).toBe(false)
    expect(admin.items.value).toEqual([{ ...ROW_B, row: 2 }])
  })

  it('uses the generic message when the post-delete re-read fails without a reason', async () => {
    let deleted = false
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true, row: body.row }
      }
      if (body.action === 'list_items') {
        return deleted ? { ok: false } : { ok: true, sheet: body.sheet, items: [ROW_A] }
      }
      return { ok: true }
    })
    const admin = useAdmin()
    await signInOwner(admin)
    await admin.deleteItem(2)
    await vi.waitFor(() => expect(admin.listStatus.value).toBe('読み込みに失敗しました'))
    expect(admin.isReconciling('workman')).toBe(true)
  })

  it('uses the generic message when the post-delete re-read cannot complete', async () => {
    let deleted = false
    routeFetch((body) => {
      if (body.action === 'exchange_session') return { ok: true, session_token: 'sess-token' }
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true, row: body.row }
      }
      if (body.action === 'list_items') {
        if (deleted) throw new Error('Failed to fetch')
        return { ok: true, sheet: body.sheet, items: [ROW_A] }
      }
      return { ok: true }
    })
    const admin = useAdmin()
    await signInOwner(admin)
    await admin.deleteItem(2)
    // The read retries (500ms, 1500ms) run before the failure lands.
    await vi.waitFor(() => expect(admin.listStatus.value).toBe('読み込みに失敗しました'), {
      timeout: 10000,
    })
    expect(admin.isReconciling('workman')).toBe(true)
  }, 15000)
})
