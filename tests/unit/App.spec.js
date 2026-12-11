import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App.vue'

// Dates are relative to now so the share-expiry assertions do not rot.
const FUTURE_ISO = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString()
const PAST_ISO = new Date(Date.now() - 24 * 3600 * 1000).toISOString()

const toBase64Url = (obj) =>
  Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const credential = (payload) => `${toBase64Url({ alg: 'RS256' })}.${toBase64Url(payload)}.sig`

const SUBSCRIPTIONS = [
  { row: 2, title: 'NHK', image: '', url: 'https://www.nhk.or.jp/', price: 21765, unit: 1, genre: 'サブスクリプション', comment: 'テレビ', flag: '整理対象' },
  { row: 3, title: 'DAZN', image: '', url: '', price: 27600, unit: 1, genre: 'サブスクリプション', comment: '野球' },
  { row: 4, title: 'PurposeLess', image: '', url: '', price: 3000, unit: 1, genre: 'サブスクリプション', comment: '' },
]

const ITEMS_BY_SHEET = {
  workman: [
    { row: 2, title: 'Workman A', image: 'https://img.example/a.jpg', url: 'https://example.com/a', price: 1500, unit: 2, genre: '衣料', comment: 'メモ' },
  ],
  variety: [],
  others: [
    { row: 2, title: 'Other C', image: '', url: '', price: '', unit: '', genre: '旧ジャンル', comment: '' },
  ],
  apps: [],
  subscriptions: SUBSCRIPTIONS,
  room: [
    { row: 2, title: 'Room Lamp', image: '', url: 'https://room.rakuten.co.jp/freddiefujiwara/111', price: 3000, unit: 1, genre: '家電にまつわる物', comment: '', flag: '整理対象' },
    { row: 3, title: 'Room Bag', image: '', url: 'https://room.rakuten.co.jp/freddiefujiwara/222', price: 500, unit: 1, genre: '暮らしにまつわる物', comment: '' },
  ],
}

let calls
let handler
let gisCallback
let wrapper

const defaultHandler = (body) => {
  if (body.action === 'exchange_session') {
    return { ok: true, session_token: 'sess-token', expires_at: FUTURE_ISO }
  }
  if (body.action === 'list_genres') {
    return { ok: true, genres: ['衣料', '住まい'] }
  }
  if (body.action === 'list_items') {
    return {
      ok: true,
      sheet: body.sheet,
      items: ITEMS_BY_SHEET[body.sheet] || [],
      ...(body.share_token ? { _share: { expires_at: FUTURE_ISO } } : {}),
    }
  }
  if (body.action === 'issue_share')
    return { ok: true, share_token: 'sharetoken123', issued_at: PAST_ISO, expires_at: FUTURE_ISO, ttl_seconds: 2592000 }
  if (body.action === 'revoke_share') return { ok: true, revoked: true }
  return { ok: true, row: body.row || 4 }
}

const mountApp = async (hash = '') => {
  window.location.hash = hash
  wrapper = mount(App, { attachTo: document.body })
  await flushPromises()
  window.dispatchEvent(new Event('load'))
  await flushPromises()
  return wrapper
}

const signIn = async () => {
  gisCallback({ credential: credential({ email: 'owner@example.com' }) })
  await flushPromises()
}

beforeEach(() => {
  calls = []
  handler = defaultHandler
  gisCallback = null
  // The app writes its view state to the URL; start every test from
  // the bare root so a previous test's navigation does not leak in.
  window.history.pushState(null, '', '/')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, opts) => {
      const body = JSON.parse(opts.body)
      calls.push(body)
      return { json: async () => handler(body) }
    }),
  )
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn((opts) => {
          gisCallback = opts.callback
        }),
        renderButton: vi.fn(),
        disableAutoSelect: vi.fn(),
      },
    },
  }
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  window.location.hash = ''
  vi.unstubAllGlobals()
  delete window.google
})

describe('App gate and sign-in', () => {
  it('shows the Google gate and initializes GIS', async () => {
    const w = await mountApp()
    expect(w.text()).toContain('Googleログインが必要です')
    expect(window.google.accounts.id.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ client_id: expect.stringContaining('apps.googleusercontent.com') }),
    )
    expect(window.google.accounts.id.renderButton).toHaveBeenCalledWith(
      expect.anything(),
      { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' },
    )
  })

  it('shows the boot spinner while the session check runs', async () => {
    window.location.hash = ''
    wrapper = mount(App, { attachTo: document.body })
    expect(wrapper.find('.spinner').exists()).toBe(true)
    expect(wrapper.text()).toContain('読み込んでいます…')
    expect(wrapper.text()).not.toContain('Googleログインが必要です')
    await flushPromises()
    expect(wrapper.find('.spinner').exists()).toBe(false)
    expect(wrapper.text()).toContain('Googleログインが必要です')
  })

  it('does not crash when the GIS script is unavailable', async () => {
    delete window.google
    const w = await mountApp()
    expect(w.text()).toContain('Googleログインが必要です')
  })

  it('reports when the GIS script never loads', async () => {
    vi.useFakeTimers()
    try {
      delete window.google
      window.location.hash = ''
      wrapper = mount(App, { attachTo: document.body })
      await vi.advanceTimersByTimeAsync(0)
      expect(wrapper.text()).toContain('Googleログインが必要です')
      await vi.advanceTimersByTimeAsync(300 * 10)
      expect(wrapper.text()).toContain(
        'Googleログインスクリプトの読み込みに失敗しました。広告ブロック等を解除して再読み込みしてください。',
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders the button when the GIS script arrives late', async () => {
    vi.useFakeTimers()
    try {
      delete window.google
      window.location.hash = ''
      wrapper = mount(App, { attachTo: document.body })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(600)
      const initialize = vi.fn()
      const renderButton = vi.fn()
      window.google = {
        accounts: { id: { initialize, renderButton, disableAutoSelect: vi.fn() } },
      }
      await vi.advanceTimersByTimeAsync(300)
      expect(initialize).toHaveBeenCalled()
      expect(renderButton).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ shape: 'pill' }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores a saved session without showing the Google gate', async () => {
    localStorage.setItem('everything-i-own-admin-session-token', 'saved-token')
    localStorage.setItem('everything-i-own-admin-session-email', 'owner@example.com')
    const w = await mountApp()
    expect(w.text()).not.toContain('Googleログインが必要です')
    expect(w.text()).toContain('owner@example.com でログイン中')
    expect(w.text()).toContain('Workman A')
    expect(calls[0]).toMatchObject({ action: 'list_items', session_token: 'saved-token' })
    expect(window.google.accounts.id.initialize).not.toHaveBeenCalled()
  })

  it('signs in and lists the items of the first sheet', async () => {
    const w = await mountApp()
    await signIn()
    expect(w.text()).toContain('owner@example.com')
    expect(w.text()).toContain('Workman A')
    expect(w.text()).toContain('¥1,500 ×2 / 衣料 / メモ')
    expect(w.text()).toContain('1件')
    expect(w.text()).toContain('共有')
  })
})

describe('App list interactions', () => {
  it('shows the cross-sheet tab and the six sheet tabs with their short labels', async () => {
    const w = await mountApp()
    await signIn()
    const tabs = w.findAll('.sheet-tabs .builder-tab')
    expect(tabs.map((t) => t.text())).toEqual(['すべて', 'ワークマン', 'ダイソー', 'その他', 'ROOM', 'アプリ', 'サブスク'])
  })

  it('switches sheets and reloads', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'その他').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Other C')
    expect(calls[calls.length - 1]).toMatchObject({ action: 'list_items', sheet: 'others' })
    await w.findAll('button').find((b) => b.text() === '再読み込み').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'list_items' && c.sheet === 'others')).toHaveLength(2)
  })

  it('swaps a broken thumbnail to the fallback image', async () => {
    const w = await mountApp()
    await signIn()
    const img = w.find('img.item-thumb')
    await img.trigger('error')
    expect(img.element.src).toContain('junbi.jpg')
    await img.trigger('error')
    expect(img.element.src).toContain('junbi.jpg')
  })

  it('deletes an item after confirmation', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const w = await mountApp()
    await signIn()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '削除').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'delete_item')).toMatchObject({ sheet: 'workman', row: 2 })
  })

  it('keeps the item when deletion is cancelled', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    const w = await mountApp()
    await signIn()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '削除').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'delete_item')).toBeUndefined()
  })

  it('keeps the list on screen and pauses row actions while the deleted sheet is re-read', async () => {
    let deleted = false
    let resolveReconcile
    handler = (body) => {
      if (body.action === 'delete_item') {
        deleted = true
        return { ok: true, row: body.row }
      }
      if (body.action === 'list_items' && body.sheet === 'subscriptions' && deleted) {
        return new Promise((resolve) => {
          resolveReconcile = () =>
            resolve({
              ok: true,
              sheet: 'subscriptions',
              items: [
                { row: 2, title: 'DAZN', image: '', url: '', price: 27600, unit: 1, genre: 'サブスクリプション', comment: '野球' },
                { row: 3, title: 'PurposeLess', image: '', url: '', price: 3000, unit: 1, genre: 'サブスクリプション', comment: '' },
              ],
            })
        })
      }
      return defaultHandler(body)
    }
    const w = await mountApp()
    await signIn()
    await w
      .findAll('.sheet-tabs .builder-tab')
      .find((t) => t.text() === 'サブスク')
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('NHK')
    vi.stubGlobal('confirm', vi.fn(() => true))
    const deleteNHK = w
      .findAll('.alarm-row')
      .find((r) => r.text().includes('NHK'))
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '削除')
    await deleteNHK.trigger('click')
    await flushPromises()

    // The deleted row leaves at once; the rest of the list stays on
    // screen instead of being replaced by the loading row.
    expect(w.text()).toContain('削除しました')
    expect(w.text()).not.toContain('NHK')
    expect(w.text()).toContain('DAZN')
    expect(w.text()).toContain('PurposeLess')
    expect(w.text()).not.toContain('読み込み中…')
    expect(w.text()).toContain('最新の状態を確認しています…')
    const daznButtons = w
      .findAll('.alarm-row')
      .find((r) => r.text().includes('DAZN'))
      .findAll('button')
    expect(daznButtons.length).toBeGreaterThan(0)
    for (const button of daznButtons) {
      expect(button.attributes('disabled')).toBeDefined()
    }

    // Once the re-read returns, the fresh rows are on screen and the
    // row actions work again.
    await vi.waitFor(() => expect(resolveReconcile).toBeDefined())
    resolveReconcile()
    await flushPromises()
    expect(w.text()).not.toContain('最新の状態を確認しています…')
    const daznButtonsAfter = w
      .findAll('.alarm-row')
      .find((r) => r.text().includes('DAZN'))
      .findAll('button')
    for (const button of daznButtonsAfter) {
      expect(button.attributes('disabled')).toBeUndefined()
    }
  })
})

describe('App form', () => {
  it('creates an item from the 登録 tab', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    await w.find('#f-title').setValue('新しい商品')
    await w.find('#f-image').setValue('https://img.example/new.jpg')
    await w.find('#f-url').setValue('https://example.com/new')
    await w.findAll('input[type="number"]')[0].setValue(2980)
    await w.findAll('input[type="number"]')[1].setValue(2)
    await w.find('#f-genre').setValue('衣料')
    await w.find('#f-comment').setValue('買い替え')
    await w.findAll('button').find((b) => b.text() === '登録する').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'create_item')).toMatchObject({
      sheet: 'workman',
      item: {
        title: '新しい商品',
        image: 'https://img.example/new.jpg',
        url: 'https://example.com/new',
        price: 2980,
        unit: 2,
        genre: '衣料',
        comment: '買い替え',
      },
    })
    expect(w.text()).toContain('登録中のアイテム')
  })

  it('creates into the sheet chosen on the form pills', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    const formPills = w.findAll('section .builder-tab')
    await formPills[2].trigger('click')
    await flushPromises()
    await w.find('#f-title').setValue('その他の商品')
    await w.findAll('button').find((b) => b.text() === '登録する').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'create_item')).toMatchObject({ sheet: 'others' })
    await w.findAll('.main-tab')[0].trigger('click')
    expect(w.text()).toContain('登録中のアイテム')
  })

  it('edits an item and returns to the list', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    expect(w.find('#f-title').element.value).toBe('Workman A')
    expect(w.text()).toContain('ワークマンのアイテムを編集中')
    await w.find('#f-title').setValue('Workman A2')
    await w.findAll('button').find((b) => b.text() === '更新する').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'update_item')).toMatchObject({
      sheet: 'workman',
      row: 2,
      item: { title: 'Workman A2' },
    })
    expect(w.text()).toContain('登録中のアイテム')
  })

  it('cancels an edit without saving', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    await w.findAll('button').find((b) => b.text() === '編集をやめる').trigger('click')
    expect(w.text()).toContain('登録中のアイテム')
    expect(calls.find((c) => c.action === 'update_item')).toBeUndefined()
  })

  it('shows the server error when saving fails', async () => {
    handler = (body) =>
      body.action === 'create_item' ? { ok: false, error: 'sheet is not editable: room' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    await w.find('#f-title').setValue('X')
    await w.findAll('button').find((b) => b.text() === '登録する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('sheet is not editable: room')
  })

  it('shows the generic save error when the server gives no reason', async () => {
    handler = (body) =>
      body.action === 'create_item' ? { ok: false } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    await w.find('#f-title').setValue('X')
    await w.findAll('button').find((b) => b.text() === '登録する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('保存に失敗しました')
  })

  it('shows a generic error when saving throws', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await w.findAll('button').find((b) => b.text() === '登録する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('保存に失敗しました')
  })
})

describe('App share tab', () => {
  it('issues, copies, reissues and revokes a share link', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    const input = w.find('.share-url-input')
    expect(input.element.value).toContain('#share=sharetoken123')
    expect(w.text()).toContain('残り約')
    await w.findAll('button').find((b) => b.text() === 'URLをコピー').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#share=sharetoken123'))
    await w.findAll('button').find((b) => b.text() === '新しいURLを発行し直す').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'issue_share')).toHaveLength(2)
    await w.findAll('button').find((b) => b.text() === '今すぐ無効化する').trigger('click')
    await flushPromises()
    expect(w.find('.share-url-input').exists()).toBe(false)
  })

  it('shows an error when issuing fails and when copying fails', async () => {
    handler = (body) =>
      body.action === 'issue_share' ? { ok: false, error: 'forbidden' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('forbidden')

    handler = defaultHandler
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied') }) },
      configurable: true,
    })
    await w.findAll('button').find((b) => b.text() === 'URLをコピー').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('URLを長押ししてコピー')
  })

  it('does not copy before issuing a link or show stale copy feedback after revocation', async () => {
    let finishCopy
    const writeText = vi.fn(() => new Promise((resolve) => { finishCopy = resolve }))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    const button = (text) => w.findAll('button').find((b) => b.text() === text)
    expect(button('URLをコピー')).toBeUndefined()
    await w.vm.$.setupState.copyShareUrl()
    expect(writeText).not.toHaveBeenCalled()
    await button('1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    await button('URLをコピー').trigger('click')
    expect(writeText).toHaveBeenCalledTimes(1)
    await button('今すぐ無効化する').trigger('click')
    await flushPromises()
    expect(w.find('.share-url-input').exists()).toBe(false)
    finishCopy()
    await flushPromises()
    expect(w.text()).not.toContain('コピーしました')
    expect(w.text()).not.toContain('コピーできませんでした')
    expect(calls.filter((c) => c.action === 'issue_share')).toHaveLength(1)
  })

  it('shows generic errors when issue and revoke give no reason', async () => {
    handler = (body) =>
      body.action === 'issue_share' || body.action === 'revoke_share'
        ? { ok: false }
        : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('発行に失敗しました')
    handler = (body) =>
      body.action === 'revoke_share' ? { ok: false } : defaultHandler(body)
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '今すぐ無効化する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('無効化に失敗しました')
  })

  it('shows generic errors when issue and revoke throw', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('発行に失敗しました')
  })

  it('shows a throw error when revoking throws', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await w.findAll('button').find((b) => b.text() === '今すぐ無効化する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('無効化に失敗しました')
  })

  it('shows an error when revoking fails', async () => {
    handler = (body) =>
      body.action === 'revoke_share' ? { ok: false, error: 'nope' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[2].trigger('click')
    await w.findAll('button').find((b) => b.text() === '1か月間有効なURLを発行').trigger('click')
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '今すぐ無効化する').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('nope')
    expect(w.find('.share-url-input').exists()).toBe(true)
  })
})

describe('App share sessions and chrome', () => {
  it('opens directly from a share link without the share tab or logout', async () => {
    const w = await mountApp('#share=tok123')
    expect(w.text()).toContain('Workman A')
    expect(w.text()).toContain('一時アクセスリンクで利用中')
    expect(w.text()).not.toContain('共有')
    expect(w.text()).not.toContain('ログアウト')
    expect(calls[0]).toMatchObject({ share_token: 'tok123' })
  })

  it('shows the expired screen for a dead share link', async () => {
    handler = () => ({ ok: false, status: 401, error: 'share session expired or invalid' })
    const w = await mountApp('#share=dead')
    expect(w.text()).toContain('リンクの有効期限が切れています')
    expect(w.text()).toContain(
      'この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。',
    )
  })

  it('shows the expiry notice at the gate when the session dies mid-use', async () => {
    const w = await mountApp()
    await signIn()
    expect(w.text()).toContain('Workman A')
    handler = (body) =>
      body.action === 'list_items'
        ? { ok: false, status: 401, error: 'session expired or invalid' }
        : defaultHandler(body)
    await w.findAll('button').find((b) => b.text() === '再読み込み').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Googleログインが必要です')
    expect(w.text()).toContain('ログインの有効期限が切れました。再度ログインしてください。')
    // The button is rendered again for the fresh gate element.
    expect(window.google.accounts.id.renderButton.mock.calls.length).toBeGreaterThan(1)
  })

  it('toggles the theme and persists it', async () => {
    const w = await mountApp()
    const toggle = w.findAll('button').find((b) => b.attributes('title') === 'テーマ切り替え')
    await toggle.trigger('click')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('everything-i-own-admin-theme')).toBe('light')
    expect(w.findAll('button').find((b) => b.text() === '◐')).toBeTruthy()
  })

  it('logs out back to the gate', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('button').find((b) => b.attributes('title') === 'サインアウト').trigger('click')
    expect(w.text()).toContain('Googleログインが必要です')
    expect(window.google.accounts.id.disableAutoSelect).toHaveBeenCalled()
  })

  it('logs out even when the GIS script is gone', async () => {
    const w = await mountApp()
    await signIn()
    delete window.google
    await w.findAll('button').find((b) => b.attributes('title') === 'サインアウト').trigger('click')
    expect(w.text()).toContain('Googleログインが必要です')
  })
})


describe('App v2: genre dropdown, form delete, subscriptions as items', () => {
  it('offers the genres as a dropdown and submits the chosen one', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    const select = w.find('#f-genre')
    expect(select.exists()).toBe(true)
    expect(select.findAll('option').map((o) => o.text())).toEqual(['衣料', '住まい'])
    await select.setValue('住まい')
    await w.find('#f-title').setValue('プルダウン商品')
    await w.find('.post-button').trigger('click')
    await flushPromises()
    const create = calls.find((c) => c.action === 'create_item')
    expect(create.item.genre).toBe('住まい')
  })

  it('deletes from the edit form and returns to the list with a notice', async () => {
    const w = await mountApp()
    await signIn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    const deleteButton = w.findAll('button').find((b) => b.text() === '削除する')
    expect(deleteButton).toBeTruthy()
    await deleteButton.trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.action === 'delete_item' && c.sheet === 'workman' && c.row === 2)).toBe(true)
    expect(w.text()).toContain('削除しました')
    expect(w.text()).toContain('登録中のアイテム')
  })

  it('keeps the form open when the form delete fails', async () => {
    handler = (body) =>
      body.action === 'delete_item' ? { ok: false, error: 'row out of range: 2' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    const deleteButton = w.findAll('button').find((b) => b.text() === '削除する')
    await deleteButton.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('row out of range: 2')
    expect(w.find('#f-title').exists()).toBe(true)
  })

  it('lists subscriptions on their pill like items', async () => {
    const w = await mountApp()
    await signIn()
    const subPill = w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'サブスク')
    await subPill.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('登録中のアイテム')
    expect(w.text()).toContain('NHK')
    expect(w.text()).toContain('¥21,765 / サブスクリプション / テレビ')
    expect(w.text()).toContain('DAZN')
  })

  it('creates a subscription through the item form', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    const pills = w.findAll('.builder-tab')
    await pills[pills.length - 1].trigger('click')
    await flushPromises()
    await w.find('#f-title').setValue('NewSub')
    await w.find('#f-comment').setValue('学習')
    await w.find('#f-url').setValue('https://newsub.example/')
    await w.find('.post-button').trigger('click')
    await flushPromises()
    const create = calls.find((c) => c.action === 'create_item' && c.sheet === 'subscriptions')
    expect(create).toBeTruthy()
    expect(create.item).toMatchObject({ title: 'NewSub', comment: '学習', url: 'https://newsub.example/' })
  })

  it('edits a subscription with its price prefilled', async () => {
    const w = await mountApp()
    await signIn()
    const subPill = w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'サブスク')
    await subPill.trigger('click')
    await flushPromises()
    const editButtons = w.findAll('button').filter((b) => b.attributes('aria-label') === '編集')
    await editButtons[1].trigger('click')
    expect(w.find('#f-title').element.value).toBe('DAZN')
    const priceInput = w.findAll('input[type="number"]')[0]
    expect(priceInput.element.value).toBe('27600')
    await priceInput.setValue('24000')
    await w.find('.post-button').trigger('click')
    await flushPromises()
    const update = calls.find((c) => c.action === 'update_item' && c.sheet === 'subscriptions')
    expect(update).toMatchObject({ row: 3, item: { title: 'DAZN', price: 24000 } })
  })
})


describe('App v2 coverage: fallbacks and remaining branches', () => {
  it('keeps a legacy genre selectable when editing', async () => {
    const w = await mountApp()
    await signIn()
    await w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'その他').trigger('click')
    await flushPromises()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    const select = w.find('#f-genre')
    expect(select.element.value).toBe('旧ジャンル')
    expect(select.findAll('option').map((o) => o.text())).toEqual(['衣料', '住まい', '旧ジャンル'])
  })

  it('creates with a blank genre when the genre list could not load', async () => {
    handler = (body) =>
      body.action === 'list_genres' ? { ok: false, error: 'down' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    expect(w.find('#f-genre').findAll('option')).toHaveLength(0)
    await w.find('#f-title').setValue('ジャンルなし商品')
    await w.find('.post-button').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'create_item').item.genre).toBe('')
  })

  it('keeps a blank genre when switching sheets on the form without genres', async () => {
    handler = (body) =>
      body.action === 'list_genres' ? { ok: false, error: 'down' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w.findAll('.main-tab')[1].trigger('click')
    const formPills = w.findAll('section .builder-tab')
    await formPills[2].trigger('click')
    await flushPromises()
    expect(w.find('#f-genre').findAll('option')).toHaveLength(0)
    await w.find('#f-title').setValue('切替後ジャンルなし商品')
    await w.find('.post-button').trigger('click')
    await flushPromises()
    const create = calls.find((c) => c.action === 'create_item')
    expect(create.sheet).toBe('others')
    expect(create.item.genre).toBe('')
  })

  it('shows the generic notice when a list delete fails without a reason', async () => {
    handler = (body) => (body.action === 'delete_item' ? { ok: false } : defaultHandler(body))
    const w = await mountApp()
    await signIn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '削除').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('削除に失敗しました')
  })

  it('deletes a subscription from the list', async () => {
    const w = await mountApp()
    await signIn()
    const subPill = w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'サブスク')
    await subPill.trigger('click')
    await flushPromises()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '削除').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'delete_item')).toMatchObject({ sheet: 'subscriptions', row: 2 })
    expect(w.text()).toContain('削除しました')
  })

  it('stays on the form when the form delete is cancelled', async () => {
    const w = await mountApp()
    await signIn()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    const deleteButton = w.findAll('button').find((b) => b.text() === '削除する')
    await deleteButton.trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'delete_item')).toBeUndefined()
    expect(w.find('#f-title').exists()).toBe(true)
  })

  it('deletes a subscription from its edit form', async () => {
    const w = await mountApp()
    await signIn()
    const subPill = w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'サブスク')
    await subPill.trigger('click')
    await flushPromises()
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    expect(w.text()).toContain('アイテムを編集')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const deleteButton = w.findAll('button').find((b) => b.text() === '削除する')
    await deleteButton.trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'delete_item')).toMatchObject({ sheet: 'subscriptions', row: 2 })
    expect(w.text()).toContain('削除しました')
  })

  it('shows the generic form error when the form delete fails without a reason', async () => {
    handler = (body) => (body.action === 'delete_item' ? { ok: false } : defaultHandler(body))
    const w = await mountApp()
    await signIn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await w.findAll('button').find((b) => b.attributes('aria-label') === '編集').trigger('click')
    const deleteButton = w.findAll('button').find((b) => b.text() === '削除する')
    await deleteButton.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('削除に失敗しました')
    expect(w.find('#f-title').exists()).toBe(true)
  })
})


describe('App loading state', () => {
  it('hides the previous rows and shows a loading row while the next sheet loads', async () => {
    let resolveOthers
    handler = (body) => {
      if (body.action === 'list_items' && body.sheet === 'others')
        return new Promise((resolve) => {
          resolveOthers = () =>
            resolve({ ok: true, sheet: 'others', items: ITEMS_BY_SHEET.others })
        })
      return defaultHandler(body)
    }
    const w = await mountApp()
    await signIn()
    expect(w.text()).toContain('Workman A')
    await w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === 'その他').trigger('click')
    expect(w.text().split('読み込み中…')).toHaveLength(2)
    expect(w.text()).not.toContain('Workman A')
    resolveOthers()
    await flushPromises()
    expect(w.text()).toContain('Other C')
    expect(w.text()).not.toContain('読み込み中…')
  })
})

describe('App tidy-up flags', () => {
  const sheetPill = (w, label) =>
    w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === label)
  const flagButtonOf = (w, rowText) =>
    w
      .findAll('.alarm-row')
      .find((r) => r.text().includes(rowText))
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '整理対象フラグ')

  it('flags an item by row from the list', async () => {
    const w = await mountApp()
    await signIn()
    await flagButtonOf(w, 'Workman A').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'set_flag')).toMatchObject({
      sheet: 'workman',
      row: 2,
      flagged: true,
    })
  })

  it('lists ROOM items read-only, with the badge on the flagged one', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'ROOM').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Room Lamp')
    expect(w.text()).toContain('Room Bag')
    expect(w.findAll('.flag-badge')).toHaveLength(1)
    const lampRow = w.findAll('.alarm-row').find((r) => r.text().includes('Room Lamp'))
    const labels = lampRow.findAll('button').map((b) => b.attributes('aria-label'))
    expect(labels).toEqual(['整理対象フラグ'])
    expect(lampRow.classes()).toContain('flagged')
    const bagRow = w.findAll('.alarm-row').find((r) => r.text().includes('Room Bag'))
    expect(bagRow.classes()).not.toContain('flagged')
  })

  it('flags a room item by URL, never by row', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'ROOM').trigger('click')
    await flushPromises()
    await flagButtonOf(w, 'Room Bag').trigger('click')
    await flushPromises()
    const sent = calls.find((c) => c.action === 'set_flag')
    expect(sent).toMatchObject({
      sheet: 'room',
      url: 'https://room.rakuten.co.jp/freddiefujiwara/222',
      flagged: true,
    })
    expect(sent.row).toBeUndefined()
  })

  it('unflags an already flagged room item', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'ROOM').trigger('click')
    await flushPromises()
    await flagButtonOf(w, 'Room Lamp').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'set_flag')).toMatchObject({
      sheet: 'room',
      url: 'https://room.rakuten.co.jp/freddiefujiwara/111',
      flagged: false,
    })
  })

  it('narrows the list to flagged entries with the 整理対象のみ filter', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'ROOM').trigger('click')
    await flushPromises()
    const filter = w
      .findAll('.builder-tab')
      .find((t) => t.text() === '整理対象のみ')
    await filter.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Room Lamp')
    expect(w.text()).not.toContain('Room Bag')
    const allTabs = w.findAll('.builder-tab').filter((t) => t.text() === 'すべて')
    await allTabs[allTabs.length - 1].trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Room Bag')
  })

  it('flags a subscription by row and shows its badge', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'サブスク').trigger('click')
    await flushPromises()
    expect(w.findAll('.flag-badge')).toHaveLength(1)
    await flagButtonOf(w, 'DAZN').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.action === 'set_flag')).toMatchObject({
      sheet: 'subscriptions',
      row: 3,
      flagged: true,
    })
  })

  it('shows the server error when flagging fails', async () => {
    handler = (body) =>
      body.action === 'set_flag' ? { ok: false, error: 'flag boom' } : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await flagButtonOf(w, 'Workman A').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('flag boom')
  })

  it('shows a generic notice when flagging fails without a reason', async () => {
    handler = (body) => (body.action === 'set_flag' ? { ok: false } : defaultHandler(body))
    const w = await mountApp()
    await signIn()
    await flagButtonOf(w, 'Workman A').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('フラグの更新に失敗しました')
  })

  it('opens the create form on a writable sheet from the ROOM tab', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'ROOM').trigger('click')
    await flushPromises()
    await w.findAll('.main-tab')[1].trigger('click')
    await flushPromises()
    expect(w.text()).toContain('新しいアイテム')
    const formPills = w.findAll('.sheet-tabs .builder-tab')
    expect(formPills.map((t) => t.text())).toEqual(['ワークマン', 'ダイソー', 'その他', 'アプリ', 'サブスク'])
    // the form opens on the workman sheet (served from the cache,
    // so no fresh read is issued for the switch)
    expect(formPills.find((t) => t.text() === 'ワークマン').classes()).toContain('active')
  })
})

describe('App cross-sheet view', () => {
  const sheetPill = (w, label) =>
    w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === label)
  const flagButtonOf = (w, rowText) =>
    w
      .findAll('.alarm-row')
      .find((r) => r.text().includes(rowText))
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '整理対象フラグ')
  const rowButtonLabels = (w, rowText) =>
    w
      .findAll('.alarm-row')
      .find((r) => r.text().includes(rowText))
      .findAll('button')
      .map((b) => b.attributes('aria-label'))
  const actionButtonOf = (w, rowText, label) =>
    w
      .findAll('.alarm-row')
      .find((r) => r.text().includes(rowText))
      .findAll('button')
      .find((b) => b.attributes('aria-label') === label)

  it('lists every sheet in one list with source badges', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('すべての持ち物・サブスクリプション')
    for (const text of ['Workman A', 'Other C', 'Room Lamp', 'Room Bag', 'NHK', 'DAZN']) {
      expect(w.text()).toContain(text)
    }
    expect(w.findAll('.sheet-badge')).toHaveLength(7)
    expect(w.findAll('.flag-badge')).toHaveLength(2)
    expect(w.findAll('.alarm-row.flagged')).toHaveLength(2)
    expect(w.text()).toContain('7件')
    // ROOM rows stay flag-only (the ROOM sync owns that sheet);
    // every other entry also offers edit and delete
    expect(rowButtonLabels(w, 'Room Lamp')).toEqual(['整理対象フラグ'])
    expect(rowButtonLabels(w, 'Workman A')).toEqual(['整理対象フラグ', '編集', '削除'])
    expect(rowButtonLabels(w, 'NHK')).toEqual(['整理対象フラグ', '編集', '削除'])
  })

  it('flags entries through their own sheet from the combined view', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    await flagButtonOf(w, 'Room Bag').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'set_flag')[0]).toMatchObject({
      sheet: 'room',
      url: 'https://room.rakuten.co.jp/freddiefujiwara/222',
      flagged: true,
    })
    await flagButtonOf(w, 'DAZN').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'set_flag')[1]).toMatchObject({
      sheet: 'subscriptions',
      row: 3,
      flagged: true,
    })
    await flagButtonOf(w, 'Workman A').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'set_flag')[2]).toMatchObject({
      sheet: 'workman',
      row: 2,
      flagged: true,
    })
  })

  it('edits an entry through its own sheet from the combined view', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    await actionButtonOf(w, 'Other C', '編集').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    await w.findAll('button').find((b) => b.text() === '更新する').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'update_item')[0]).toMatchObject({
      sheet: 'others',
      row: 2,
    })
    // saving returns to the cross-sheet view
    expect(w.text()).toContain('すべての持ち物・サブスクリプション')
  })

  it('deletes an entry through its own sheet from the combined view', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    await actionButtonOf(w, 'Workman A', '削除').trigger('click')
    await flushPromises()
    expect(calls.filter((c) => c.action === 'delete_item')[0]).toMatchObject({
      sheet: 'workman',
      row: 2,
    })
    expect(w.text()).toContain('すべての持ち物・サブスクリプション')
  })

  it('narrows the combined list to flagged entries across all sheets', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    const filter = w.findAll('.builder-tab').find((t) => t.text() === '整理対象のみ')
    await filter.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Room Lamp')
    expect(w.text()).toContain('NHK')
    expect(w.text()).not.toContain('Workman A')
    expect(w.text()).not.toContain('Room Bag')
    expect(w.text()).not.toContain('DAZN')
  })

  it('opens the create form on a writable sheet from the combined view', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    await w.findAll('.main-tab')[1].trigger('click')
    await flushPromises()
    expect(w.text()).toContain('新しいアイテム')
    const formPills = w.findAll('.sheet-tabs .builder-tab')
    expect(formPills.find((t) => t.text() === 'ワークマン').classes()).toContain('active')
  })
})

describe('App product links', () => {
  const sheetPill = (w, label) =>
    w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === label)
  const titleLinkOf = (w, rowText) =>
    w
      .findAll('.alarm-row')
      .find((r) => r.text().includes(rowText))
      .find('.item-title a')

  it('links an item title to its product URL in a new tab', async () => {
    const w = await mountApp()
    await signIn()
    const link = titleLinkOf(w, 'Workman A')
    expect(link.text()).toBe('Workman A')
    expect(link.attributes('href')).toBe('https://example.com/a')
    expect(link.attributes('target')).toBe('_blank')
  })

  it('leaves the title plain when the item has no URL', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'その他').trigger('click')
    await flushPromises()
    const row = w.findAll('.alarm-row').find((r) => r.text().includes('Other C'))
    expect(row.find('.item-title a').exists()).toBe(false)
  })

  it('links subscription names, and only when a URL is present', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'サブスク').trigger('click')
    await flushPromises()
    expect(titleLinkOf(w, 'NHK').attributes('href')).toBe('https://www.nhk.or.jp/')
    const dazn = w.findAll('.alarm-row').find((r) => r.text().includes('DAZN'))
    expect(dazn.find('.item-title a').exists()).toBe(false)
  })

  it('links titles in the combined view too', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'すべて').trigger('click')
    await flushPromises()
    expect(titleLinkOf(w, 'Room Lamp').attributes('href')).toBe(
      'https://room.rakuten.co.jp/freddiefujiwara/111'
    )
    expect(titleLinkOf(w, 'NHK').attributes('href')).toBe('https://www.nhk.or.jp/')
    const other = w.findAll('.alarm-row').find((r) => r.text().includes('Other C'))
    expect(other.find('.item-title a').exists()).toBe(false)
  })
})

describe('App URL routes', () => {
  const savedSession = () => {
    localStorage.setItem('everything-i-own-admin-session-token', 'saved-token')
    localStorage.setItem('everything-i-own-admin-session-email', 'owner@example.com')
  }
  const mountAt = async (path, hash = '') => {
    window.history.pushState(null, '', path)
    return mountApp(hash)
  }
  const mainTab = (w, label) =>
    w.findAll('.main-tabs .main-tab').find((t) => t.text() === label)
  const sheetPill = (w, label) =>
    w.findAll('.sheet-tabs .builder-tab').find((t) => t.text() === label)
  const filterTab = (w, label) =>
    w
      .findAll('.builder-tabs:not(.sheet-tabs) .builder-tab')
      .find((t) => t.text() === label)

  beforeEach(() => {
    window.history.pushState(null, '', '/')
  })

  afterEach(() => {
    window.history.pushState(null, '', '/')
  })

  it('restores the sheet from a deep link', async () => {
    savedSession()
    const w = await mountAt('/variety')
    expect(w.text()).toContain('owner@example.com でログイン中')
    expect(calls.some((c) => c.action === 'list_items' && c.sheet === 'variety')).toBe(true)
    expect(window.location.pathname).toBe('/variety')
  })

  it('canonicalizes a non-canonical path on boot', async () => {
    savedSession()
    const w = await mountAt('/workman')
    expect(w.text()).toContain('Workman A')
    expect(window.location.pathname).toBe('/')
  })

  it('restores the flagged filter from a deep link', async () => {
    savedSession()
    const w = await mountAt('/room/flagged')
    expect(w.text()).toContain('Room Lamp')
    expect(w.text()).not.toContain('Room Bag')
    expect(filterTab(w, '整理対象のみ').classes()).toContain('active')
    expect(window.location.pathname).toBe('/room/flagged')
  })

  it('opens the create form from a deep link', async () => {
    savedSession()
    const w = await mountAt('/new/variety')
    expect(w.text()).toContain('新しいアイテム')
    expect(calls.some((c) => c.action === 'list_items' && c.sheet === 'variety')).toBe(true)
    expect(window.location.pathname).toBe('/new/variety')
  })

  it('opens the create form with a blank genre when the genre list is empty', async () => {
    savedSession()
    handler = (body) =>
      body.action === 'list_genres' ? { ok: true, genres: [] } : defaultHandler(body)
    const w = await mountAt('/new')
    expect(w.text()).toContain('新しいアイテム')
    expect(w.find('#f-genre').element.value).toBe('')
    expect(window.location.pathname).toBe('/new')
  })

  it('does not open the edit form from a saved edit link', async () => {
    // 旧形式の編集リンク (/edit/<sheet>/<row>/<title>) は復元しない:
    // 行番号はずれうるため、別のアイテムを誤って開くのを防ぐ。
    savedSession()
    const w = await mountAt('/edit/others/2/Other%20C')
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.text()).toContain('編集画面はリンクからは開けません')
    expect(w.find('#f-title').exists()).toBe(false)
    expect(w.text()).toContain('Other C')
    expect(window.location.pathname).toBe('/others')
  })

  it('folds every old edit link shape into the sheet list', async () => {
    savedSession()
    const w = await mountAt('/edit/others/99/Other%20C')
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.text()).toContain('Other C')
    expect(window.location.pathname).toBe('/others')
  })

  it('folds an edit link for the default sheet into the bare list', async () => {
    savedSession()
    const w = await mountAt('/edit/workman/2/-')
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.text()).toContain('編集画面はリンクからは開けません')
    expect(w.text()).toContain('Workman A')
    expect(window.location.pathname).toBe('/')
  })

  it('keeps the list path while editing an item', async () => {
    const w = await mountApp()
    await signIn()
    await w
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '編集')
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    expect(w.find('#f-title').element.value).toBe('Workman A')
    // 個別アイテムを指す永続リンクは作らない。
    expect(window.location.pathname).toBe('/')
  })

  it('opens the share tab from a deep link for the owner', async () => {
    savedSession()
    const w = await mountAt('/share')
    expect(w.text()).toContain('一時アクセスリンク')
    expect(window.location.pathname).toBe('/share')
  })

  it('drops the share deep link in a share session', async () => {
    const w = await mountAt('/share', '#share=sharetoken123')
    expect(w.text()).toContain('Workman A')
    expect(w.text()).not.toContain('一時アクセスリンクを発行')
    expect(window.location.pathname).toBe('/')
    expect(window.location.hash).toBe('#share=sharetoken123')
  })

  it('shows the gate for a deep link and applies it after sign-in', async () => {
    const w = await mountAt('/variety')
    expect(w.text()).toContain('Googleログインが必要です')
    await signIn()
    expect(w.text()).toContain('owner@example.com でログイン中')
    expect(calls.some((c) => c.action === 'list_items' && c.sheet === 'variety')).toBe(true)
    expect(window.location.pathname).toBe('/variety')
  })

  it('stays at the gate on a failed sign-in without applying the route', async () => {
    handler = (body) =>
      body.action === 'exchange_session'
        ? { ok: false, error: 'invalid' }
        : defaultHandler(body)
    const w = await mountAt('/variety')
    await signIn()
    expect(w.text()).toContain('ログインに失敗しました')
    expect(calls.some((c) => c.action === 'list_items' && c.sheet === 'variety')).toBe(false)
    expect(window.location.pathname).toBe('/variety')
  })

  it('writes navigation to the URL history', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'その他').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/others')
    await filterTab(w, '整理対象のみ').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/others/flagged')
    await filterTab(w, 'すべて').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/others')
    await mainTab(w, '登録').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/new/others')
    await sheetPill(w, 'ダイソー').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/new/variety')
    await mainTab(w, '一覧').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/variety')
    await mainTab(w, '共有').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/share')
    await mainTab(w, '一覧').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/variety')
  })

  it('keeps the list URL while editing and after saving', async () => {
    const w = await mountApp()
    await signIn()
    await w
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '編集')
      .trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/')
    await w.find('#f-title').setValue('Workman A2')
    await w
      .findAll('button')
      .find((b) => b.text() === '更新する')
      .trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/')
  })

  it('closes the edit form on back and clears the history state', async () => {
    const w = await mountApp()
    await signIn()
    await w
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '編集')
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    await flushPromises()
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.text()).toContain('Workman A')
  })

  it('reopens the edit form on popstate when the history state matches', async () => {
    const w = await mountApp()
    await signIn()
    window.history.pushState(
      { edit: { sheet: 'workman', row: 2, title: 'Workman A' } },
      '',
      '/',
    )
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { edit: { sheet: 'workman', row: 2, title: 'Workman A' } },
      }),
    )
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    expect(w.find('#f-title').element.value).toBe('Workman A')
  })

  it('does not reopen the form when the row now holds another item', async () => {
    const w = await mountApp()
    await signIn()
    window.history.pushState(
      { edit: { sheet: 'workman', row: 2, title: 'Renamed Item' } },
      '',
      '/',
    )
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { edit: { sheet: 'workman', row: 2, title: 'Renamed Item' } },
      }),
    )
    await flushPromises()
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.find('#f-title').exists()).toBe(false)
  })

  it('reopens the form on popstate for an item without a title', async () => {
    handler = (body) =>
      body.action === 'list_items' && body.sheet === 'workman'
        ? { ok: true, sheet: 'workman', items: [{ row: 2, image: '', url: '', price: '', unit: 1, genre: '', comment: '' }] }
        : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    window.history.pushState(
      { edit: { sheet: 'workman', row: 2, title: '' } },
      '',
      '/',
    )
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { edit: { sheet: 'workman', row: 2, title: '' } },
      }),
    )
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    expect(w.find('#f-title').element.value).toBe('')
  })

  it('opens the edit form for an item without a title from the list', async () => {
    handler = (body) =>
      body.action === 'list_items' && body.sheet === 'workman'
        ? { ok: true, sheet: 'workman', items: [{ row: 2, image: '', url: '', price: '', unit: 1, genre: '', comment: '' }] }
        : defaultHandler(body)
    const w = await mountApp()
    await signIn()
    await w
      .findAll('button')
      .find((b) => b.attributes('aria-label') === '編集')
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('アイテムを編集')
    expect(w.find('#f-title').element.value).toBe('')
    expect(window.location.pathname).toBe('/')
  })

  it('does not reopen the form for a history state from another sheet or a bad row', async () => {
    const w = await mountApp()
    await signIn()
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { edit: { sheet: 'variety', row: 2, title: 'Workman A' } },
      }),
    )
    await flushPromises()
    expect(w.text()).not.toContain('アイテムを編集')
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { edit: { sheet: 'workman', row: 'two', title: 'Workman A' } },
      }),
    )
    await flushPromises()
    expect(w.text()).not.toContain('アイテムを編集')
  })

  it('restores state on popstate', async () => {
    const w = await mountApp()
    await signIn()
    await sheetPill(w, 'その他').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Other C')
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new Event('popstate'))
    await flushPromises()
    expect(w.text()).toContain('Workman A')
    expect(window.location.pathname).toBe('/')
  })

  it('canonicalizes the path after popstate without adding history', async () => {
    const w = await mountApp()
    await signIn()
    window.history.pushState(null, '', '/workman')
    window.dispatchEvent(new Event('popstate'))
    await flushPromises()
    expect(w.text()).toContain('Workman A')
    expect(window.location.pathname).toBe('/')
  })

  it('ignores an edit deep link arriving through popstate', async () => {
    const w = await mountApp()
    await signIn()
    window.history.pushState(null, '', '/edit/others/2/Other%20C')
    window.dispatchEvent(new Event('popstate'))
    await flushPromises()
    expect(w.text()).not.toContain('アイテムを編集')
    expect(w.text()).toContain('Other C')
    expect(window.location.pathname).toBe('/others')
  })

  it('ignores popstate at the gate', async () => {
    const w = await mountApp()
    window.dispatchEvent(new Event('popstate'))
    await flushPromises()
    expect(w.text()).toContain('Googleログインが必要です')
  })
})
