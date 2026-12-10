export const API_URL = import.meta.env.VITE_ITEMS_API || '<API>'
export const GOOGLE_CLIENT_ID =
  '728154182351-5ribj1diqcp8jpfo3rnqk9rei1aka98t.apps.googleusercontent.com'
export const FALLBACK_IMAGE_URL = 'https://tshop.r10s.jp/rukusu/cabinet/images/junbi.jpg'

// The sheets the admin manages. The room sheet is rewritten by the
// Rakuten ROOM sync, so its tab is read-only (kind 'room'): entries
// there can only be flagged as tidy-up targets, never edited. Every
// other sheet shares the item columns. Labels are the names the
// owner uses for each sheet; the tab labels are short forms so all
// the tabs fit on one row.
export const SHEETS = [
  { key: 'workman', label: 'ワークマン', tabLabel: 'ワークマン', kind: 'items' },
  { key: 'variety', label: 'ダイソー・100均', tabLabel: 'ダイソー', kind: 'items' },
  { key: 'others', label: 'その他', tabLabel: 'その他', kind: 'items' },
  { key: 'room', label: '楽天ROOM', tabLabel: 'ROOM', kind: 'room' },
  { key: 'apps', label: 'アプリ', tabLabel: 'アプリ', kind: 'items' },
  { key: 'subscriptions', label: 'サブスクリプション', tabLabel: 'サブスク', kind: 'items' },
]

// The kind ('items' | 'room') of a sheet key.
export function sheetKind(key) {
  return SHEETS.find((sheet) => sheet.key === key)?.kind ?? 'items'
}

// The cross-sheet view: a pseudo-tab in the list's tab bar that
// shows every sheet's entries in one list. It is not a sheet —
// nothing is ever written to it — so it stays out of SHEETS.
export const ALL_TAB = { key: 'all', label: 'すべて', tabLabel: 'すべて' }
