// URL ⇄ 画面状態 の純粋関数。画面状態 (一覧のシートとフィルター、
// 登録フォーム、編集中のアイテム、共有タブ) はパス ( / 区切り) で
// 表す。ai アプリの src/lib/route.js と同じ考え方。
//
// パスの土台 (base) は Vite の import.meta.env.BASE_URL で、本番は
// "/everything-i-own-admin/"、ステージングは
// "/everything-i-own-admin/staging/"。ここでは引数で受け取り、
// DOM や History には触らない (App.vue 側が読み書きを担う)。
//
// パスの割り当て (base 配下):
//   (空)                    一覧 (既定シート・フィルターなし)。
//   <sheet>[/flagged]       一覧。<sheet> は all / workman / variety /
//                           others / room / apps / subscriptions。
//                           flagged は「整理対象のみ」フィルター。
//   new[/<sheet>]           登録フォーム。<sheet> は書き込み可能な
//                           シート (room と all は不可)。省略時は既定。
//   edit/<sheet>/<row>/<title>
//                           編集フォーム。<row> はシートの行番号
//                           (2 以上。1 は見出し行)。<title> は
//                           開いた時点のアイテム名 (encodeURIComponent
//                           済み、空なら `-`)。行番号は削除・挿入・
//                           並べ替えでずれるため、復元時にその行の
//                           アイテム名と一致するときだけフォームを
//                           開き、ずれていた (別のアイテムがいる)
//                           ときは一覧へ倒す。
//   share                   一時アクセスリンクの管理 (本人のみ)。
//
// 一時アクセスリンクのトークンはパスではなくハッシュ断片
// (#share=<token>) に載る (他アプリのマジックリンクと統一)。ここ
// では扱わず、App.vue が URL を書き換えるときハッシュをそのまま
// 残す。
//
// 深リンクの受け口は既設の仕組み: ビルドが dist/index.html を
// dist/404.html へ複写するので、GitHub Pages は存在しないパスにも
// アプリの殻を返し、location.pathname に元のパスが残る。

import { ALL_TAB, SHEETS } from '../constants/app.js'

// 一覧に出せるシート (all を含む) と、フォームが書き込めるシート
// (room は読み取り専用なので除く)。
const LIST_KEYS = [ALL_TAB.key, ...SHEETS.map((sheet) => sheet.key)]
const FORM_KEYS = SHEETS.filter((sheet) => sheet.kind !== 'room').map(
  (sheet) => sheet.key,
)

// 既定の一覧シート (起動時と同じ先頭シート)。
export const DEFAULT_SHEET = SHEETS[0].key

// base を "/everything-i-own-admin/" の形 (先頭・末尾ともスラッシュ)
// へそろえる。
export function normalizeBase(base) {
  let b = typeof base === 'string' && base ? base : '/'
  if (!b.startsWith('/')) b = `/${b}`
  if (!b.endsWith('/')) b = `${b}/`
  return b
}

// 一覧シートとして有効なキーか。
export function isListSheet(key) {
  return LIST_KEYS.includes(key)
}

// フォームの対象にできるシートか。
export function isFormSheet(key) {
  return FORM_KEYS.includes(key)
}

// ルート状態の既定値 (一覧・既定シート・フィルターなし)。
export function defaultRouteState() {
  return { view: 'list', sheet: DEFAULT_SHEET, flagged: false, row: null }
}

// ルート状態からパスを組み立てる。state が欠けている・不正な
// ところは既定へ倒すので、返るパスは常に正規形。view は
// 'list' | 'new' | 'edit' | 'share'。
export function pathFromState(state, base) {
  const b = normalizeBase(base)
  if (!state || typeof state !== 'object') {
    return b
  }
  if (state.view === 'share') {
    return `${b}share`
  }
  if (state.view === 'new') {
    const sheet = isFormSheet(state.sheet) ? state.sheet : DEFAULT_SHEET
    return sheet === DEFAULT_SHEET ? `${b}new` : `${b}new/${sheet}`
  }
  if (state.view === 'edit') {
    const sheet = isFormSheet(state.sheet) ? state.sheet : DEFAULT_SHEET
    const row =
      Number.isInteger(state.row) && state.row >= 2 ? state.row : null
    if (row === null) {
      return `${b}${sheet}`
    }
    const title = typeof state.title === 'string' ? state.title : ''
    return `${b}edit/${sheet}/${row}/${encodeURIComponent(title || '-')}`
  }
  const sheet = isListSheet(state.sheet) ? state.sheet : DEFAULT_SHEET
  const flagged = state.flagged === true
  if (sheet === DEFAULT_SHEET && !flagged) {
    return b
  }
  return flagged ? `${b}${sheet}/flagged` : `${b}${sheet}`
}

// パスからルート状態を取り出す。不正な形はすべて既定の一覧へ倒す
// (呼び出し側が pathFromState と比べて正規化する)。base の外側の
// パス (他アプリのURL) も既定として扱う。
export function stateFromPath(pathname, base) {
  const b = normalizeBase(base)
  const rest =
    typeof pathname === 'string' && pathname.startsWith(b)
      ? pathname.slice(b.length)
      : ''
  const segments = rest.split('/').filter((segment) => segment !== '')
  const head = segments[0] || ''
  if (head === 'share' && segments.length === 1) {
    return { ...defaultRouteState(), view: 'share' }
  }
  if (head === 'new') {
    if (segments.length === 1) {
      return { ...defaultRouteState(), view: 'new' }
    }
    if (segments.length === 2 && isFormSheet(segments[1])) {
      return { ...defaultRouteState(), view: 'new', sheet: segments[1] }
    }
    return defaultRouteState()
  }
  if (head === 'edit' && segments.length === 4 && isFormSheet(segments[1])) {
    const row = /^\d+$/.test(segments[2]) ? Number(segments[2]) : null
    let title = null
    try {
      title = decodeURIComponent(segments[3])
    } catch {
      title = null
    }
    if (row !== null && row >= 2 && title !== null) {
      return {
        view: 'edit',
        sheet: segments[1],
        flagged: false,
        row,
        title: title === '-' ? '' : title,
      }
    }
    return defaultRouteState()
  }
  if (segments.length === 1 && isListSheet(head)) {
    return { ...defaultRouteState(), sheet: head }
  }
  if (
    segments.length === 2 &&
    isListSheet(head) &&
    segments[1] === 'flagged'
  ) {
    return { ...defaultRouteState(), sheet: head, flagged: true }
  }
  return defaultRouteState()
}
