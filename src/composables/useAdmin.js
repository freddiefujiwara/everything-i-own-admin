import { ref, shallowRef } from 'vue'
import { ALL_TAB, API_URL, SHEETS, sheetKind } from '../constants/app.js'
import { callApi } from '../api.js'
import { decodeJwtPayload } from '../auth.js'
import { parseShareToken, shareSecondsLeft } from '../share.js'
import {
  loadSavedSessionToken,
  loadSavedSessionEmail,
  saveSessionToken,
  saveSessionEmail,
  clearSavedSession,
} from '../session.js'

// A list in an /exec response is trusted only as far as its shape:
// a missing or non-array list reads as empty, and entries that are
// not objects are dropped (a null row would break the list's
// rendering, which dereferences entry fields).
const asEntries = (value) =>
  Array.isArray(value)
    ? value.filter((entry) => entry !== null && typeof entry === 'object')
    : []

// The genre names in a list_genres response: strings only.
const genreNames = (value) =>
  Array.isArray(value) ? value.filter((genre) => typeof genre === 'string') : []

// State and API orchestration for the admin page, mirroring the alarm
// site's main.js: the owner's session token (exchanged from the
// Google ID token at sign-in) or a share token from a temporary
// access link authenticates every call, and a share-auth failure
// moves the page to the expired-link state.
export function useAdmin() {
  const phase = ref('boot') // 'boot' | 'gate' | 'ready' | 'share-expired'
  const email = ref('')
  const isShareSession = ref(false)
  const shareExpiresAt = ref('')
  const currentSheet = ref(SHEETS[0].key)
  const items = ref([])
  const combined = ref([])
  const genres = ref([])
  const loading = ref(false)
  const listStatus = ref('')
  const gateError = ref('')

  let sessionToken = null
  let shareToken = null

  const ALL_KEY = ALL_TAB.key
  const SIGNED_OUT = { ok: false, error: 'Signed out (or the share link expired).' }

  // Per-sheet read cache for this session. A GAS read takes
  // seconds, so each sheet is fetched at most once and tab
  // switches re-serve the cached rows; mutations drop the
  // affected sheet's entry before their reload. The cache lives
  // in memory only, so a page reload always starts cold.
  const sheetCache = new Map()

  // The cache belongs to one signed-in session. Whenever a session
  // starts or ends (sign-in, logout, an expired share link or owner
  // session) the cache is dropped and the epoch moves on, so a read
  // that was in flight across the change is not cached or served.
  let sessionEpoch = 0
  const resetSessionData = () => {
    sessionEpoch += 1
    sheetCache.clear()
  }

  const isShareError = (res) =>
    Boolean(
      shareToken &&
        res &&
        typeof res.error === 'string' &&
        res.error.includes('share session'),
    )

  const isSessionError = (res) =>
    Boolean(sessionToken && res && res.error === 'session expired or invalid')

  const api = async (body) => {
    const res = shareToken
      ? await callApi(API_URL, null, { ...body, share_token: shareToken })
      : await callApi(API_URL, null, { ...body, session_token: sessionToken })
    if (isShareError(res)) {
      resetSessionData()
      phase.value = 'share-expired'
    } else if (isSessionError(res)) {
      // The saved owner session is dead (expired or revoked): drop
      // it and return to the sign-in gate, saying why.
      resetSessionData()
      sessionToken = null
      clearSavedSession()
      gateError.value = 'ログインの有効期限が切れました。再度ログインしてください。'
      phase.value = 'gate'
    } else if (res && res._share) {
      shareExpiresAt.value = res._share.expires_at
    }
    return res
  }

  // Reads go through apiRead: when a call fails at the transport
  // level (the fetch rejects, or the response is not JSON — the GAS
  // redirect chain drops out now and then, especially on mobile
  // networks), retry up to twice before surfacing the failure.
  // Business errors ({ ok: false }) are definitive and return at
  // once; mutations are never retried, because a retry could apply
  // a change whose response was lost.
  const RETRY_DELAYS_MS = [500, 1500]
  const apiRead = async (body) => {
    let lastError
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        return await api(body)
      } catch (err) {
        lastError = err
        if (attempt < RETRY_DELAYS_MS.length) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
        }
      }
    }
    throw lastError
  }

  const readSheet = async (key) => {
    if (sheetCache.has(key)) {
      return sheetCache.get(key)
    }
    const epoch = sessionEpoch
    const res = await apiRead({ action: 'list_items', sheet: key })
    if (res.ok && epoch === sessionEpoch) {
      sheetCache.set(key, res)
    }
    return res
  }

  // True while the page is signed in: the ready phase, and for a
  // share link only until its expiry time. A share link that ran out
  // on the clock (before any call noticed) drops the cache too.
  const isSessionActive = () => {
    if (phase.value !== 'ready') {
      return false
    }
    if (isShareSession.value && shareSecondsLeft(shareExpiresAt.value, Date.now()) === 0) {
      resetSessionData()
      return false
    }
    return true
  }

  // Reads for other callers (the WebMCP tools). They never answer
  // from sheetCache: every call makes the same authenticated read the
  // screen makes (apiRead, with its retries), so the server checks the
  // session or share link each time and a revoked link gets the
  // server's refusal, not rows cached earlier. The result is not
  // written to the cache and does not touch the lists on screen, so
  // the screen's own caching stays as it is. They answer only while
  // the session is active, and never with data read for a session
  // that ended while the read was in flight.
  const freshRead = async (body, pick) => {
    if (!isSessionActive()) {
      return SIGNED_OUT
    }
    const epoch = sessionEpoch
    const res = await apiRead(body)
    if (epoch !== sessionEpoch || !isSessionActive()) {
      return SIGNED_OUT
    }
    return res.ok ? { ok: true, ...pick(res) } : res
  }

  // One sheet's rows.
  const readSheetItems = (key) =>
    freshRead({ action: 'list_items', sheet: key }, (res) => ({ items: asEntries(res.items) }))

  // The genre names, as the genre dropdown loads them.
  const readGenreNames = () =>
    freshRead({ action: 'list_genres' }, (res) => ({ genres: genreNames(res.genres) }))

  // The cross-sheet view's rows: every sheet's entries in SHEETS
  // order, each tagged with the sheet it came from (and its kind),
  // so the list can show a source badge and route flag writes back
  // to the owning sheet. The sheets are read in parallel: one at a
  // time the view took as many slow GAS reads as there are sheets.
  const loadAll = async () => {
    const epoch = sessionEpoch
    const results = await Promise.all(
      SHEETS.map(async (sheet) => ({ sheet, res: await readSheet(sheet.key) })),
    )
    // Read for a session that ended meanwhile: show nothing of it.
    if (epoch !== sessionEpoch) {
      return SIGNED_OUT
    }
    for (const { res } of results) {
      if (!res.ok) {
        listStatus.value = res.error || '読み込みに失敗しました'
        return res
      }
    }
    // Every sheet was just read fresh, so no sheet can be awaiting
    // row-number reconciliation.
    reconcilingSheets.value = new Set()
    const entries = []
    for (const { sheet, res } of results) {
      entries.push(
        ...asEntries(res.items).map((item) => ({ ...item, sheet: sheet.key, kind: sheet.kind })),
      )
    }
    combined.value = entries
    listStatus.value = `${entries.length}件`
    return { ok: true }
  }

  // Load the current sheet's rows. While a load is in
  // flight, `loading` is true so the page can hide the previous
  // sheet's rows instead of leaving them on screen.
  const loadItems = async () => {
    loading.value = true
    // The loading row in the list says 読み込み中…; the status line
    // stays blank meanwhile so the text appears only once.
    listStatus.value = ''
    try {
      if (currentSheet.value === 'all') {
        return await loadAll()
      }
      const epoch = sessionEpoch
      const res = await readSheet(currentSheet.value)
      if (epoch !== sessionEpoch) {
        return SIGNED_OUT
      }
      if (!res.ok) {
        listStatus.value = res.error || '読み込みに失敗しました'
        return res
      }
      items.value = asEntries(res.items)
      listStatus.value = `${items.value.length}件`
      // A successful fresh read reconciles the row numbers, so a
      // post-delete block on this sheet lifts here (and via the
      // 再読み込み button, which comes through the same path).
      clearReconciling(currentSheet.value)
      return res
    } catch (err) {
      listStatus.value = '読み込みに失敗しました'
      return { ok: false, error: String(err) }
    } finally {
      loading.value = false
    }
  }

  // The genre dropdown options, collected across the item sheets.
  const loadGenres = async () => {
    try {
      const res = await apiRead({ action: 'list_genres' })
      if (res.ok) {
        genres.value = genreNames(res.genres)
      }
      return res
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  }

  const selectSheet = async (key) => {
    currentSheet.value = key
    await loadItems()
  }

  // The reload button: drop the cached rows and read again, so
  // changes made outside this session (the morning ROOM sync, a
  // direct edit in the spreadsheet) show up without reopening
  // the page.
  const reload = async () => {
    if (currentSheet.value === 'all') {
      sheetCache.clear()
    } else {
      sheetCache.delete(currentSheet.value)
    }
    await loadItems()
  }

  // Start from a #share= link: the token replaces the sign-in gate.
  const initFromHash = async (hash) => {
    const token = parseShareToken(hash)
    if (!token) {
      return false
    }
    resetSessionData()
    shareToken = token
    isShareSession.value = true
    phase.value = 'ready'
    await loadItems()
    await loadGenres()
    return true
  }

  const onCredential = async (credential) => {
    // No client-side authorization gate: everything-i-own-gas verifies
    // the token and the account, and rejects unauthorized calls
    // server-side.
    try {
      email.value = decodeJwtPayload(credential).email || ''
    } catch {
      email.value = ''
    }
    gateError.value = ''
    // Exchange the (1-hour) ID token for a 30-day owner session and
    // save that, so the next visit restores the session instead of
    // starting at the gate.
    let res
    try {
      res = await callApi(API_URL, credential, { action: 'exchange_session' })
    } catch {
      res = null
    }
    if (!res || !res.ok || !res.session_token) {
      phase.value = 'gate'
      // A forbidden account is told it cannot use the page; every
      // other failure (verification, transport, a response without
      // a session) is a plain sign-in failure.
      gateError.value =
        res &&
        (res.status === 403 ||
          (typeof res.error === 'string' && res.error.includes('forbidden')))
          ? 'このアカウントでは利用できません。'
          : 'ログインに失敗しました。もう一度お試しください。'
      return
    }
    resetSessionData()
    sessionToken = res.session_token
    saveSessionToken(sessionToken)
    saveSessionEmail(email.value)
    phase.value = 'ready'
    await loadItems()
    await loadGenres()
  }

  // Restore a saved owner session at boot, without a Google sign-in.
  // Returns false when there is no saved session, or when the saved
  // session turned out to be dead (the load drops back to the gate).
  const restoreSession = async () => {
    const saved = loadSavedSessionToken()
    if (!saved) {
      // Nothing to restore: the boot check ends at the gate.
      phase.value = 'gate'
      return false
    }
    resetSessionData()
    sessionToken = saved
    email.value = loadSavedSessionEmail()
    phase.value = 'ready'
    await loadItems()
    await loadGenres()
    return phase.value === 'ready'
  }

  const logout = () => {
    const endingSession = sessionToken
    resetSessionData()
    sessionToken = null
    clearSavedSession()
    if (endingSession) {
      // Revoke the owner session server-side; local logout proceeds
      // regardless of the outcome.
      callApi(API_URL, null, {
        action: 'revoke_session',
        session_token: endingSession,
      }).catch(() => {})
    }
    email.value = ''
    phase.value = 'gate'
  }

  // Sheets whose rows are being re-read after a delete. A delete
  // shifts the spreadsheet rows below it up by one, so until the
  // silent re-read returns, the row numbers on screen are stale and
  // row-keyed mutations (update, delete, flag) against that sheet
  // are refused instead of risking a write to the wrong item.
  const reconcilingSheets = ref(new Set())
  // Sheets a WebMCP tool is changing by row number, with the lock
  // that tool holds. From the tool's fresh read of the row, through
  // the write, to the start of the post-delete re-read, the sheet
  // counts as busy for everyone else: the page's row-keyed actions,
  // the edit form, and other tool calls. Two tool calls on the same
  // sheet can therefore never validate rows that a running delete is
  // about to shift.
  const toolRowLocks = shallowRef(new Map())
  const isReconciling = (sheet, lock) =>
    reconcilingSheets.value.has(sheet) ||
    (toolRowLocks.value.has(sheet) && toolRowLocks.value.get(sheet) !== lock)
  // Take the sheet for one tool call. Returns a lock (pass it to the
  // tool writes below, then to unlockSheetForTool) or null when the
  // sheet is busy.
  const lockSheetForTool = (sheet) => {
    if (isReconciling(sheet)) {
      return null
    }
    const lock = { sheet }
    const next = new Map(toolRowLocks.value)
    next.set(sheet, lock)
    toolRowLocks.value = next
    return lock
  }
  const unlockSheetForTool = (lock) => {
    if (!lock || toolRowLocks.value.get(lock.sheet) !== lock) {
      return
    }
    const next = new Map(toolRowLocks.value)
    next.delete(lock.sheet)
    toolRowLocks.value = next
  }
  const RECONCILING_ERROR =
    '最新の状態を確認しています。少し待ってからもう一度お試しください。'
  const clearReconciling = (sheet) => {
    const next = new Set(reconcilingSheets.value)
    next.delete(sheet)
    reconcilingSheets.value = next
  }

  // Refresh the "N件" line from the list currently on screen.
  const syncListStatus = () => {
    const count =
      currentSheet.value === 'all' ? combined.value.length : items.value.length
    listStatus.value = `${count}件`
  }

  // Swap freshly read rows for one sheet into the lists on screen,
  // without the loading state that hides the list: the per-sheet
  // list only when that sheet is on screen, and the cross-sheet
  // list (keeping its SHEETS ordering) when it has been loaded.
  const applySheetEntries = (sheet, entries) => {
    if (currentSheet.value === sheet) {
      items.value = entries
    }
    if (combined.value.length > 0) {
      const kind = sheetKind(sheet)
      const tagged = entries.map((item) => ({ ...item, sheet, kind }))
      const rest = combined.value.filter((entry) => entry.sheet !== sheet)
      combined.value = SHEETS.flatMap((s) =>
        s.key === sheet ? tagged : rest.filter((entry) => entry.sheet === s.key),
      )
    }
    syncListStatus()
  }

  // Silently re-read a sheet after a delete: drop the cached rows
  // and fetch fresh ones (with the read retries) while the list
  // stays on screen. Runs whether the delete succeeded or failed,
  // so the screen ends up matching the sheet either way.
  const reconcileSheet = async (sheet) => {
    reconcilingSheets.value = new Set([...reconcilingSheets.value, sheet])
    sheetCache.delete(sheet)
    const res = await apiRead({ action: 'list_items', sheet }).catch(() => null)
    if (res && res.ok) {
      sheetCache.set(sheet, res)
      applySheetEntries(sheet, asEntries(res.items))
      clearReconciling(sheet)
    } else {
      // The re-read failed, so the rows on screen may still carry
      // stale row numbers: keep the sheet blocked rather than let a
      // row-keyed mutation hit the wrong item. The block lifts on
      // the next successful fresh read (再読み込み or a tab switch).
      listStatus.value = (res && res.error) || '読み込みに失敗しました'
    }
  }

  const createItem = async (form) => {
    const res = await api({
      action: 'create_item',
      sheet: currentSheet.value,
      item: form,
    })
    if (res.ok) {
      sheetCache.delete(currentSheet.value)
      await loadItems()
    }
    return res
  }

  const updateItem = async (row, form) => {
    if (isReconciling(currentSheet.value)) {
      return { ok: false, error: RECONCILING_ERROR }
    }
    const res = await api({
      action: 'update_item',
      sheet: currentSheet.value,
      row,
      item: form,
    })
    if (res.ok) {
      sheetCache.delete(currentSheet.value)
      await loadItems()
    }
    return res
  }

  // Flag or unflag an entry as a tidy-up target. Room entries are
  // keyed by their URL because the ROOM sync owns that sheet and
  // rewrites its rows; everything else is keyed by row. Like a
  // delete, the list is always re-read afterwards so the screen
  // matches the stored flag even when the call failed partway.
  const setFlag = async (entry, flagged) => {
    const sheet = entry.sheet || currentSheet.value
    if (isReconciling(sheet)) {
      return { ok: false, error: RECONCILING_ERROR }
    }
    const body = { action: 'set_flag', sheet, flagged }
    if (sheet === 'room') {
      body.url = entry.url
    } else {
      body.row = entry.row
    }
    const res = await api(body)
    sheetCache.delete(sheet)
    await loadItems()
    return res
  }

  // Take one deleted row off the lists on screen.
  const removeRow = (sheet, row) => {
    if (currentSheet.value === sheet) {
      items.value = items.value.filter((item) => item.row !== row)
    }
    combined.value = combined.value.filter(
      (entry) => !(entry.sheet === sheet && entry.row === row),
    )
    syncListStatus()
  }

  // A successful delete removes just that row from the screen at
  // once; the full reload the list used to do is replaced by a
  // silent re-read (reconcileSheet) that picks up the shifted row
  // numbers. Until that re-read returns, row-keyed mutations
  // against the sheet are refused (RECONCILING_ERROR) because the
  // numbers on screen are stale. The sheet can be named explicitly
  // so a row can be deleted from the cross-sheet view, where the
  // current sheet is 'all' rather than the entry's own sheet.
  const deleteItem = async (row, sheet = currentSheet.value) => {
    if (isReconciling(sheet)) {
      return { ok: false, error: RECONCILING_ERROR }
    }
    const res = await api({
      action: 'delete_item',
      sheet,
      row,
    })
    if (res.ok) {
      removeRow(sheet, row)
    }
    // Not awaited: the caller can report the outcome right away
    // while the re-read finishes in the background. reconcileSheet
    // never throws.
    reconcileSheet(sheet)
    return res
  }

  // --- Writes for other callers (the WebMCP tools) ---
  //
  // The same session model as the tool reads: a tool takes the session
  // epoch when it starts (toolSession), and every request it makes is
  // sent only while that epoch is still the page's session, the
  // session is active (signed in, share link not expired) and it is
  // the one saved on this device: the owner session token still in
  // localStorage (another tab may have signed out), or the share token
  // still in the page's #share= link. The same check runs again when
  // the response arrives, before the screen is refreshed or anything
  // is returned. The writes use the screen's actions and refresh the
  // screen the way the screen does after them.
  const isDeviceSession = () =>
    shareToken
      ? parseShareToken(window.location.hash) === shareToken
      : Boolean(sessionToken) && loadSavedSessionToken() === sessionToken

  // The epoch a tool works under, or null when not signed in here.
  const toolSession = () =>
    isSessionActive() && isDeviceSession() ? sessionEpoch : null

  const isToolSession = (epoch) => epoch !== null && toolSession() === epoch

  const NOT_SENT = {
    ok: false,
    sessionEnded: true,
    error: 'The session changed or ended. Nothing was written. Sign in on the page again.',
  }
  const ENDED_DURING = {
    ok: false,
    sessionEnded: true,
    error:
      'The session changed or ended while the request was out. Sign in on the page again and check the list: the change may have been saved.',
  }

  // Sends one mutation for `epoch`. `refresh` runs only when the
  // session is still the same after the response.
  const toolWrite = async (epoch, body, refresh) => {
    if (!isToolSession(epoch)) {
      return NOT_SENT
    }
    const res = await api(body)
    if (!isToolSession(epoch)) {
      return ENDED_DURING
    }
    refresh(res)
    return res
  }

  // Drop a sheet's cached rows and, when that sheet (or the cross-sheet
  // view) is on screen, read it again, as the screen does after a save.
  // Not awaited: the tool answers at once, and a form being typed in
  // keeps its own draft.
  const refreshSheet = (sheet) => {
    sheetCache.delete(sheet)
    if (currentSheet.value === sheet || currentSheet.value === ALL_KEY) {
      loadItems()
    }
  }

  const toolCreateItem = (epoch, sheet, item) =>
    toolWrite(epoch, { action: 'create_item', sheet, item }, (res) => {
      if (res.ok) {
        refreshSheet(sheet)
      }
    })

  const toolUpdateItem = (epoch, sheet, row, item, lock) =>
    isReconciling(sheet, lock)
      ? Promise.resolve({ ok: false, error: RECONCILING_ERROR })
      : toolWrite(epoch, { action: 'update_item', sheet, row, item }, (res) => {
          if (res.ok) {
            refreshSheet(sheet)
          }
        })

  // Room entries are keyed by URL, like setFlag. The list is re-read
  // whether or not the call succeeded, as setFlag does.
  const toolSetFlag = (epoch, entry, flagged, lock) => {
    const sheet = entry.sheet
    if (isReconciling(sheet, lock)) {
      return Promise.resolve({ ok: false, error: RECONCILING_ERROR })
    }
    const body = { action: 'set_flag', sheet, flagged }
    if (sheet === 'room') {
      body.url = entry.url
    } else {
      body.row = entry.row
    }
    return toolWrite(epoch, body, () => refreshSheet(sheet))
  }

  // Like deleteItem: drop the row from the screen at once, then
  // re-read the sheet silently, with row-keyed writes blocked until
  // the fresh row numbers arrive.
  const toolDeleteItem = (epoch, sheet, row, lock) =>
    isReconciling(sheet, lock)
      ? Promise.resolve({ ok: false, error: RECONCILING_ERROR })
      : toolWrite(epoch, { action: 'delete_item', sheet, row }, (res) => {
          if (res.ok) {
            removeRow(sheet, row)
          }
          reconcileSheet(sheet)
        })

  const issueShare = async () =>
    callApi(API_URL, null, { action: 'issue_share', session_token: sessionToken })

  const revokeShare = async () =>
    callApi(API_URL, null, { action: 'revoke_share', session_token: sessionToken })

  return {
    phase,
    email,
    isShareSession,
    shareExpiresAt,
    currentSheet,
    items,
    combined,
    genres,
    loading,
    listStatus,
    gateError,
    initFromHash,
    onCredential,
    restoreSession,
    logout,
    loadItems,
    loadGenres,
    selectSheet,
    reload,
    readSheetItems,
    readGenreNames,
    isSessionActive,
    toolSession,
    isToolSession,
    toolCreateItem,
    toolUpdateItem,
    toolDeleteItem,
    toolSetFlag,
    reconcilingSheets,
    isReconciling,
    toolRowLocks,
    lockSheetForTool,
    unlockSheetForTool,
    createItem,
    updateItem,
    deleteItem,
    setFlag,
    issueShare,
    revokeShare,
  }
}
