import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SHEET,
  defaultRouteState,
  isFormSheet,
  isListSheet,
  normalizeBase,
  pathFromState,
  stateFromPath,
} from '../../src/utils/route.js'

const BASE = '/everything-i-own-admin/'

describe('normalizeBase', () => {
  it('pads and trims slashes', () => {
    expect(normalizeBase('/')).toBe('/')
    expect(normalizeBase(BASE)).toBe(BASE)
    expect(normalizeBase('/everything-i-own-admin')).toBe(BASE)
    expect(normalizeBase('everything-i-own-admin/')).toBe(BASE)
    expect(normalizeBase('everything-i-own-admin')).toBe(BASE)
    expect(normalizeBase('')).toBe('/')
    expect(normalizeBase(undefined)).toBe('/')
    expect(normalizeBase(null)).toBe('/')
  })
})

describe('sheet key helpers', () => {
  it('lists every sheet plus the cross-sheet tab', () => {
    for (const key of ['all', 'workman', 'variety', 'others', 'room', 'apps', 'subscriptions']) {
      expect(isListSheet(key)).toBe(true)
    }
    expect(isListSheet('new')).toBe(false)
    expect(isListSheet('share')).toBe(false)
    expect(isListSheet('')).toBe(false)
  })

  it('lets the form write to every sheet but room and all', () => {
    for (const key of ['workman', 'variety', 'others', 'apps', 'subscriptions']) {
      expect(isFormSheet(key)).toBe(true)
    }
    expect(isFormSheet('room')).toBe(false)
    expect(isFormSheet('all')).toBe(false)
  })
})

describe('pathFromState', () => {
  it('maps the default list to the bare base', () => {
    expect(pathFromState(defaultRouteState(), BASE)).toBe(BASE)
    expect(pathFromState(null, BASE)).toBe(BASE)
    expect(pathFromState(undefined, BASE)).toBe(BASE)
    expect(pathFromState('list', BASE)).toBe(BASE)
  })

  it('maps sheets and the flagged filter', () => {
    expect(pathFromState({ view: 'list', sheet: 'workman', flagged: false, row: null }, BASE)).toBe(BASE)
    expect(pathFromState({ view: 'list', sheet: 'variety', flagged: false, row: null }, BASE)).toBe(
      `${BASE}variety`,
    )
    expect(pathFromState({ view: 'list', sheet: 'all', flagged: false, row: null }, BASE)).toBe(
      `${BASE}all`,
    )
    expect(pathFromState({ view: 'list', sheet: 'workman', flagged: true, row: null }, BASE)).toBe(
      `${BASE}workman/flagged`,
    )
    expect(pathFromState({ view: 'list', sheet: 'room', flagged: true, row: null }, BASE)).toBe(
      `${BASE}room/flagged`,
    )
    expect(pathFromState({ view: 'list', sheet: 'nope', flagged: false, row: null }, BASE)).toBe(BASE)
  })

  it('maps the create form', () => {
    expect(pathFromState({ view: 'new', sheet: 'workman', flagged: false, row: null }, BASE)).toBe(
      `${BASE}new`,
    )
    expect(pathFromState({ view: 'new', sheet: 'variety', flagged: false, row: null }, BASE)).toBe(
      `${BASE}new/variety`,
    )
    expect(pathFromState({ view: 'new', sheet: 'room', flagged: false, row: null }, BASE)).toBe(
      `${BASE}new`,
    )
  })

  it('maps the edit form', () => {
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 5, title: 'Other C' }, BASE),
    ).toBe(`${BASE}edit/others/5/Other%20C`)
    // 日本語やスラッシュを含む名も1セグメントにエンコードする。
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 5, title: 'ノート/大' }, BASE),
    ).toBe(`${BASE}edit/others/5/${encodeURIComponent('ノート/大')}`)
    // 空の名は `-` で表す。
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 5, title: '' }, BASE),
    ).toBe(`${BASE}edit/others/5/-`)
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 5, title: null }, BASE),
    ).toBe(`${BASE}edit/others/5/-`)
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 5 }, BASE),
    ).toBe(`${BASE}edit/others/5/-`)
    // 書き込めないシートは既定シートの編集へ、不正な行は一覧へ倒す。
    expect(
      pathFromState({ view: 'edit', sheet: 'room', flagged: false, row: 5, title: 'x' }, BASE),
    ).toBe(`${BASE}edit/${DEFAULT_SHEET}/5/x`)
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 1, title: 'x' }, BASE),
    ).toBe(`${BASE}others`)
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: null, title: 'x' }, BASE),
    ).toBe(`${BASE}others`)
    expect(
      pathFromState({ view: 'edit', sheet: 'others', flagged: false, row: 2.5, title: 'x' }, BASE),
    ).toBe(`${BASE}others`)
  })

  it('maps the share tab', () => {
    expect(pathFromState({ view: 'share', sheet: 'variety', flagged: true, row: null }, BASE)).toBe(
      `${BASE}share`,
    )
  })
})

describe('stateFromPath', () => {
  it('reads the list views', () => {
    expect(stateFromPath(BASE, BASE)).toEqual(defaultRouteState())
    expect(stateFromPath('/', '/')).toEqual(defaultRouteState())
    expect(stateFromPath(`${BASE}variety`, BASE)).toEqual({
      view: 'list',
      sheet: 'variety',
      flagged: false,
      row: null,
    })
    expect(stateFromPath(`${BASE}all`, BASE)).toEqual({
      view: 'list',
      sheet: 'all',
      flagged: false,
      row: null,
    })
    expect(stateFromPath(`${BASE}workman/flagged`, BASE)).toEqual({
      view: 'list',
      sheet: 'workman',
      flagged: true,
      row: null,
    })
    expect(stateFromPath(`${BASE}room/flagged`, BASE)).toEqual({
      view: 'list',
      sheet: 'room',
      flagged: true,
      row: null,
    })
  })

  it('reads the form views', () => {
    expect(stateFromPath(`${BASE}new`, BASE)).toEqual({
      view: 'new',
      sheet: DEFAULT_SHEET,
      flagged: false,
      row: null,
    })
    expect(stateFromPath(`${BASE}new/variety`, BASE)).toEqual({
      view: 'new',
      sheet: 'variety',
      flagged: false,
      row: null,
    })
    expect(stateFromPath(`${BASE}edit/others/5/Other%20C`, BASE)).toEqual({
      view: 'edit',
      sheet: 'others',
      flagged: false,
      row: 5,
      title: 'Other C',
    })
    expect(stateFromPath(`${BASE}edit/others/5/-`, BASE)).toEqual({
      view: 'edit',
      sheet: 'others',
      flagged: false,
      row: 5,
      title: '',
    })
    expect(stateFromPath(`${BASE}share`, BASE)).toEqual({
      view: 'share',
      sheet: DEFAULT_SHEET,
      flagged: false,
      row: null,
    })
  })

  it('falls back to the default list for malformed paths', () => {
    for (const path of [
      `${BASE}nope`,
      `${BASE}flagged`,
      `${BASE}workman/flagged/extra`,
      `${BASE}workman/nope`,
      `${BASE}share/extra`,
      `${BASE}new/room`,
      `${BASE}new/all`,
      `${BASE}new/variety/extra`,
      `${BASE}edit`,
      `${BASE}edit/others`,
      `${BASE}edit/others/2`,
      `${BASE}edit/room/2/x`,
      `${BASE}edit/all/2/x`,
      `${BASE}edit/others/1/x`,
      `${BASE}edit/others/abc/x`,
      `${BASE}edit/others/2/x/extra`,
      `${BASE}edit/others/2/%E0%A4%A`,
    ]) {
      expect(stateFromPath(path, BASE)).toEqual(defaultRouteState())
    }
  })

  it('treats paths outside the base as the default', () => {
    expect(stateFromPath('/other-app/variety', BASE)).toEqual(defaultRouteState())
    expect(stateFromPath(undefined, BASE)).toEqual(defaultRouteState())
    expect(stateFromPath(null, BASE)).toEqual(defaultRouteState())
  })
})

describe('route round trip', () => {
  it('canonicalizes every valid path to itself', () => {
    const paths = [
      BASE,
      `${BASE}all`,
      `${BASE}variety`,
      `${BASE}room`,
      `${BASE}subscriptions/flagged`,
      `${BASE}new`,
      `${BASE}new/apps`,
      `${BASE}edit/workman/2/Workman%20A`,
      `${BASE}edit/workman/2/${encodeURIComponent('ノート/大')}`,
      `${BASE}share`,
    ]
    for (const path of paths) {
      expect(pathFromState(stateFromPath(path, BASE), BASE)).toBe(path)
    }
  })

  it('rewrites non-canonical paths', () => {
    // 既定シートの素の一覧は base へそろう。
    expect(pathFromState(stateFromPath(`${BASE}workman`, BASE), BASE)).toBe(BASE)
    // ゼロ詰めの行番号は数字へそろう。
    expect(pathFromState(stateFromPath(`${BASE}edit/others/05/x`, BASE), BASE)).toBe(
      `${BASE}edit/others/5/x`,
    )
  })
})
