<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ALL_TAB, GOOGLE_CLIENT_ID, SHEETS, sheetKind } from './constants/app.js'
import { useAdmin } from './composables/useAdmin.js'
import ItemForm from './components/ItemForm.vue'
import ItemRow from './components/ItemRow.vue'
import SheetTabs from './components/SheetTabs.vue'
import {
  emptyItem,
  filterFlagged,
  formFromItem,
  shareLinkView,
} from './utils/admin.js'
import { pathFromState, stateFromPath } from './utils/route.js'
import { THEME_KEY, applyTheme, nextTheme, resolveTheme } from './theme.js'
import {
  formatShareExpiry,
  formatShareRemaining,
  shareSecondsLeft,
} from './share.js'

const admin = useAdmin()
const {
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
} = admin

const tab = ref('list')
const flagOnly = ref(false)
const themeButton = ref(null)

// --- URL ⇄ 画面状態 (src/utils/route.js が純粋関数として担う) ---
const BASE_URL = import.meta.env.BASE_URL

// 現在の画面状態をルート状態へ写す。フォームは editingRow の有無で
// 登録 (new) と編集 (edit) を分ける。
const routeState = () => ({
  view:
    tab.value === 'form'
      ? editingRow.value === null
        ? 'new'
        : 'edit'
      : tab.value,
  sheet: currentSheet.value,
  flagged: flagOnly.value,
})

// 編集中だけ履歴エントリの state に、開いたアイテムの所在
// (シート・行・開いた時点の名前) を残す。URL には載せない。
// 戻る/進むで編集画面へ戻るとき、この 3 つが現在の一覧と
// 一致するときだけフォームを開き直す (ずれていたら開かない)。
const historyState = () =>
  tab.value === 'form' && editingRow.value !== null
    ? {
        edit: {
          sheet: currentSheet.value,
          row: editingRow.value,
          title: editingTitle.value,
        },
      }
    : null

// 画面状態を URL へ写す。タブ切り替えなどユーザーによる遷移では
// 履歴を積み (push)、起動時の復元や popstate の後の正規化では
// 履歴を足さない (replace)。ハッシュ (#share=...) とクエリは
// そのまま残す。
const syncUrl = (push) => {
  if (phase.value !== 'ready') {
    return
  }
  const url =
    pathFromState(routeState(), BASE_URL) +
    window.location.search +
    window.location.hash
  const current =
    window.location.pathname + window.location.search + window.location.hash
  const state = historyState()
  // 編集中はパスが一覧と同じでも履歴を積む: 「戻る」で
  // フォームを閉じられるようにするため。
  const editing = state !== null
  if (url === current && !(push && editing)) {
    // 履歴を足さない遷移 (フォームを閉じた等) は state だけ
    // 現在のエントリに反映し、古い編集 state を残さない。
    window.history.replaceState(state, '', url)
    return
  }
  if (push) {
    window.history.pushState(state, '', url)
  } else {
    window.history.replaceState(state, '', url)
  }
}

// URL が表す画面状態へ復元する (深リンク起動・ログイン直後・
// popstate)。編集対象の行が見つからない (削除済み等) ときはその
// シートの一覧へ倒す。共有セッションに共有タブは無いので、
// share の深リンクも一覧へ倒す。
const applyRoute = async (pathname) => {
  const state = stateFromPath(pathname, BASE_URL)
  if (state.view === 'share' && isShareSession.value) {
    state.view = 'list'
  }
  flagOnly.value = state.flagged
  if (state.view === 'list') {
    editingRow.value = null
    form.value = blankForm()
    editFromAll.value = false
    formStatus.value = ''
    tab.value = 'list'
    if (state.staleEdit) {
      // 旧形式の編集リンク (/edit/...) は復元しない: 行番号は
      // ずれうるため、別のアイテムを誤って開くのを防ぐ。
      notice.value =
        '編集画面はリンクからは開けません。一覧からアイテムを選び直してください。'
    }
    if (currentSheet.value !== state.sheet) {
      await admin.selectSheet(state.sheet)
    }
    return
  }
  if (state.view === 'share') {
    editingRow.value = null
    tab.value = 'share'
    return
  }
  // 残るのは登録フォーム (new)。先にシートをそろえる。
  if (currentSheet.value !== state.sheet) {
    await admin.selectSheet(state.sheet)
  }
  editingRow.value = null
  form.value = blankForm()
  if (genres.value.length > 0) {
    form.value.genre = genres.value[0]
  }
  formStatus.value = ''
  tab.value = 'form'
}

// 戻る/進むで編集画面へ戻る。履歴エントリに残した所在
// (シート・行・名前) が現在の一覧と一致するときだけフォームを
// 開き直す。行だけでは選び直さない (一覧が変わっていたら閉じる)。
const restoreEditFromHistory = (edit) => {
  if (
    !edit ||
    edit.sheet !== currentSheet.value ||
    !Number.isInteger(edit.row)
  ) {
    return
  }
  const entry = items.value.find(
    (item) => item.row === edit.row && String(item.title ?? '') === edit.title,
  )
  if (!entry) {
    return
  }
  editFromAll.value = false
  editingRow.value = entry.row
  editingTitle.value = String(entry.title ?? '')
  form.value = formFromItem(entry)
  formStatus.value = ''
  tab.value = 'form'
}

// 戻る/進む: URL から状態を復元し、正規形と違えば replace で
// そろえる (履歴は足さない)。
const onPopState = async (event) => {
  if (phase.value !== 'ready') {
    return
  }
  await applyRoute(window.location.pathname)
  restoreEditFromHistory(event.state && event.state.edit)
  syncUrl(false)
}

// 起動時 (セッション復元・共有リンク・新規ログインの直後) に
// 開かれた URL の画面を復元する。
const applyInitialRoute = async () => {
  await applyRoute(window.location.pathname)
  syncUrl(false)
}
const theme = ref(resolveTheme(localStorage.getItem(THEME_KEY)))

const applyCurrentTheme = () => {
  applyTheme(document.documentElement, themeButton.value, theme.value)
}

const toggleTheme = () => {
  theme.value = nextTheme(theme.value)
  localStorage.setItem(THEME_KEY, theme.value)
  applyCurrentTheme()
}

const shareBanner = computed(() => {
  if (!isShareSession.value || !shareExpiresAt.value) {
    return ''
  }
  const remaining = formatShareRemaining(shareSecondsLeft(shareExpiresAt.value, Date.now()))
  return `一時アクセスリンクで利用中（${formatShareExpiry(shareExpiresAt.value)} まで有効、${remaining}）`
})

// --- Entry form (登録 tab doubles as the edit form) ---
const blankForm = () => emptyItem()
const form = ref(emptyItem())
const editingRow = ref(null)
// 開いた時点のアイテム名。編集 URL (edit/<sheet>/<row>/<title>) の
// 名札で、復元時にその行がまだ同じアイテムか確かめる。
const editingTitle = ref(null)
// True while an edit opened from the cross-sheet (すべて) view is
// in flight: the form works on the entry's own sheet and returns
// to the cross-sheet view when it closes.
const editFromAll = ref(false)
const formStatus = ref('')
const saving = ref(false)
const notice = ref('')

// Genre dropdown options: the collected genres, plus the edited
// entry's own genre when it is not among them (legacy values stay
// selectable instead of being silently replaced).
const genreOptions = computed(() => {
  const options = [...genres.value]
  const current = form.value.genre
  if (current && !options.includes(current)) {
    options.push(current)
  }
  return options
})

// The create/edit form covers only the writable sheets; the ROOM
// tab is read-only, so it never appears among the form's sheets.
const formSheets = SHEETS.filter((sheet) => sheet.kind !== 'room')

// The list's tab bar: the cross-sheet すべて view first, then the
// sheets themselves.
const listSheets = [ALL_TAB, ...SHEETS]

const openCreate = async () => {
  if (!formSheets.some((sheet) => sheet.key === currentSheet.value)) {
    await admin.selectSheet(formSheets[0].key)
  }
  editingRow.value = null
  form.value = blankForm()
  if (genres.value.length > 0) {
    form.value.genre = genres.value[0]
  }
  formStatus.value = ''
  tab.value = 'form'
  syncUrl(true)
}

const openEdit = async (entry) => {
  // The form is bound to one sheet, so an edit opened from the
  // cross-sheet view first moves to the entry's own sheet; closing
  // the form then returns to the cross-sheet view.
  editFromAll.value = currentSheet.value === ALL_TAB.key
  if (editFromAll.value) {
    await admin.selectSheet(entry.sheet)
  }
  editingRow.value = entry.row
  editingTitle.value = String(entry.title ?? '')
  form.value = formFromItem(entry)
  formStatus.value = ''
  tab.value = 'form'
  syncUrl(true)
}

const backToAllIfNeeded = async () => {
  if (editFromAll.value) {
    editFromAll.value = false
    await admin.selectSheet(ALL_TAB.key)
  }
}

const cancelEdit = async () => {
  editingRow.value = null
  form.value = blankForm()
  formStatus.value = ''
  await backToAllIfNeeded()
  tab.value = 'list'
  syncUrl(true)
}

// Switching sheets from the create form resets the form.
// The form's sheet pills render only in create mode, so switching
// sheets there always resets the form.
const onFormSheet = async (key) => {
  await admin.selectSheet(key)
  form.value = blankForm()
  if (genres.value.length > 0) {
    form.value.genre = genres.value[0]
  }
  syncUrl(true)
}

const onListSheet = async (key) => {
  notice.value = ''
  await admin.selectSheet(key)
  syncUrl(true)
}

const submit = async () => {
  saving.value = true
  formStatus.value = ''
  try {
    const res =
      editingRow.value === null
        ? await admin.createItem({ ...form.value })
        : await admin.updateItem(editingRow.value, { ...form.value })
    if (res.ok) {
      editingRow.value = null
      form.value = blankForm()
      await backToAllIfNeeded()
      tab.value = 'list'
      syncUrl(true)
    } else {
      formStatus.value = res.error || '保存に失敗しました'
    }
  } catch {
    formStatus.value = '保存に失敗しました'
  } finally {
    saving.value = false
  }
}

const remove = async (entry) => {
  // Combined-view entries carry their own sheet and kind; per-sheet
  // rows fall back to the current sheet.
  const sheet = entry.sheet || currentSheet.value
  const name = entry.title
  if (!window.confirm(`「${name}」を削除しますか？`)) {
    return
  }
  const res = await admin.deleteItem(entry.row, sheet)
  notice.value = res.ok ? '削除しました' : res.error || '削除に失敗しました'
}

// The edit form carries its own delete button, mirroring the list.
const removeFromForm = async () => {
  const name = form.value.title
  if (!window.confirm(`「${name}」を削除しますか？`)) {
    return
  }
  const res = await admin.deleteItem(editingRow.value)
  if (res.ok) {
    notice.value = '削除しました'
    editingRow.value = null
    form.value = blankForm()
    formStatus.value = ''
    await backToAllIfNeeded()
    tab.value = 'list'
    syncUrl(true)
  } else {
    formStatus.value = res.error || '削除に失敗しました'
  }
}

// The list filter: 整理対象のみ narrows the current sheet's rows to
// the flagged ones.
const visibleItems = computed(() => filterFlagged(items.value, flagOnly.value))
const visibleCombined = computed(() => filterFlagged(combined.value, flagOnly.value))

// Row actions (flag, edit, delete) are paused for a sheet whose
// rows are being silently re-read after a delete: until the fresh
// row numbers arrive, a row-keyed write could hit the wrong item.
const isRowBusy = (entry) => admin.isReconciling(entry.sheet || currentSheet.value)
const reconcilingHint = computed(() =>
  admin.reconcilingSheets.value.size > 0 ? '最新の状態を確認しています…' : '',
)

const toggleFlag = async (entry) => {
  const res = await admin.setFlag(entry, !entry.flag)
  if (!res.ok) {
    notice.value = res.error || 'フラグの更新に失敗しました'
  }
}

const formTitle = computed(() =>
  editingRow.value === null ? '新しいアイテム' : 'アイテムを編集',
)

const listTitle = computed(() => {
  if (currentSheet.value === 'all') {
    return 'すべての持ち物・サブスクリプション'
  }
  return '登録中のアイテム'
})

// --- Share link management (owner only, same as the alarm site) ---
const issuedShare = ref(null)
const shareError = ref('')

const shareView = computed(() =>
  shareLinkView(
    issuedShare.value,
    `${window.location.origin}${import.meta.env.BASE_URL}`,
    Date.now(),
  ),
)
const shareUrl = computed(() => shareView.value.url)
const shareRemaining = computed(() => shareView.value.remaining)
const shareExpires = computed(() => shareView.value.expires)

const issue = async () => {
  shareError.value = ''
  try {
    const res = await admin.issueShare()
    if (res.ok) {
      issuedShare.value = res
    } else {
      shareError.value = res.error || '発行に失敗しました'
    }
  } catch {
    shareError.value = '発行に失敗しました'
  }
}

const revoke = async () => {
  shareError.value = ''
  try {
    const res = await admin.revokeShare()
    if (res.ok) {
      issuedShare.value = null
    } else {
      shareError.value = res.error || '無効化に失敗しました'
    }
  } catch {
    shareError.value = '無効化に失敗しました'
  }
}

const shareCopyInput = ref(null)
const copiedShareUrl = ref('')
const copyShareUrl = async () => {
  const url = shareUrl.value
  if (!url) return
  let copied = false
  try {
    await navigator.clipboard.writeText(url)
    copied = true
  } catch {
    shareCopyInput.value?.focus()
    shareCopyInput.value?.select()
    try { copied = !!shareCopyInput.value && document.execCommand('copy') === true } catch { /* manual copy */ }
  }
  if (shareUrl.value !== url) return
  copiedShareUrl.value = copied ? url : ''
  shareError.value = copied ? '' : 'コピーできませんでした。URLを長押ししてコピーしてください。'
}

// The GIS script loads async, so it may not be there yet when the
// gate first appears: retry for a few seconds, then tell the user
// it could not be loaded (an ad blocker is the usual cause).
const GOOGLE_SCRIPT_RETRY_LIMIT = 10
const GOOGLE_SCRIPT_RETRY_MS = 300
let googleScriptTimer = null

const initGoogleSignIn = (attempt = 0) => {
  if (!window.google?.accounts?.id) {
    if (attempt < GOOGLE_SCRIPT_RETRY_LIMIT) {
      googleScriptTimer = setTimeout(() => {
        googleScriptTimer = null
        initGoogleSignIn(attempt + 1)
      }, GOOGLE_SCRIPT_RETRY_MS)
    } else {
      gateError.value =
        'Googleログインスクリプトの読み込みに失敗しました。広告ブロック等を解除して再読み込みしてください。'
    }
    return
  }
  window.google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: async (response) => {
      await admin.onCredential(response.credential)
      if (phase.value === 'ready') {
        await applyInitialRoute()
      }
    },
  })
  window.google.accounts.id.renderButton(document.getElementById('signin'), {
    theme: 'outline',
    size: 'large',
    text: 'signin_with',
    shape: 'pill',
  })
}

onUnmounted(() => {
  window.removeEventListener('popstate', onPopState)
  if (googleScriptTimer !== null) {
    clearTimeout(googleScriptTimer)
    googleScriptTimer = null
  }
})

// The gate's button element is re-created every time the gate
// becomes visible (the boot check ends, a logout, an expired
// session), so render the button on each arrival at the gate.
watch(
  phase,
  (next) => {
    if (next === 'gate') {
      initGoogleSignIn()
    }
  },
  { flush: 'post' },
)

onMounted(async () => {
  applyCurrentTheme()
  window.addEventListener('popstate', onPopState)
  if (await admin.initFromHash(window.location.hash)) {
    await applyInitialRoute()
    return
  }
  if (await admin.restoreSession()) {
    await applyInitialRoute()
  }
})

// 一覧タブ・共有タブ・整理対象フィルターの遷移も URL へ写す。
const navList = () => {
  tab.value = 'list'
  syncUrl(true)
}

const navShare = () => {
  tab.value = 'share'
  syncUrl(true)
}

const setFlagOnly = (value) => {
  flagOnly.value = value
  syncUrl(true)
}

const onLogout = () => {
  issuedShare.value = null
  if (window.google?.accounts?.id) {
    window.google.accounts.id.disableAutoSelect()
  }
  admin.logout()
}
</script>

<template>
  <div class="layout">
    <header class="header">
      <h1>持ち物管理</h1>
      <div class="header-actions">
        <div class="header-buttons">
          <button ref="themeButton" class="icon-button" type="button" title="テーマ切り替え" @click="toggleTheme">
            ◐
          </button>
          <button
            v-if="phase === 'ready' && !isShareSession"
            class="icon-button"
            type="button"
            title="サインアウト"
            @click="onLogout"
          >
            ⎋
          </button>
          <template v-else></template>
        </div>
      </div>
    </header>
    <main>
      <nav v-if="phase === 'ready'" class="main-tabs" aria-label="画面切り替え">
        <button
          type="button"
          class="main-tab"
          :class="{ active: tab === 'list' }"
          :aria-selected="tab === 'list'"
          @click="navList"
        >
          一覧
        </button>
        <button
          type="button"
          class="main-tab"
          :class="{ active: tab === 'form' }"
          :aria-selected="tab === 'form'"
          @click="openCreate"
        >
          登録
        </button>
        <button
          v-if="!isShareSession"
          type="button"
          class="main-tab"
          :class="{ active: tab === 'share' }"
          :aria-selected="tab === 'share'"
          @click="navShare"
        >
          共有
        </button>
        <template v-else></template>
      </nav>
      <template v-else></template>
      <div id="status"></div>

      <section v-if="phase === 'boot'" class="table-wrap auth-gate" aria-busy="true">
        <div class="spinner" aria-hidden="true"></div>
        <p class="meta">読み込んでいます…</p>
      </section>
      <template v-else></template>

      <section v-if="phase === 'gate'" class="table-wrap auth-gate">
        <h2 class="section-title">Googleログインが必要です</h2>
        <p class="meta">許可されたアカウントでサインインしてください。</p>
        <div id="signin" class="google-login-button"></div>
        <p class="error">{{ gateError }}</p>
      </section>
      <template v-else></template>

      <section v-if="phase === 'share-expired'" class="table-wrap">
        <h2 class="section-title">リンクの有効期限が切れています</h2>
        <p class="meta">
          この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。
        </p>
      </section>
      <template v-else></template>

      <section v-if="phase === 'ready' && tab === 'list'" class="table-wrap">
        <div class="section-head">
          <h2 class="section-title">{{ listTitle }}</h2>
          <button class="theme-toggle" type="button" @click="admin.reload()">再読み込み</button>
        </div>
        <p v-if="notice" class="meta">{{ notice }}</p>
        <template v-else></template>
        <p v-if="reconcilingHint" class="meta">{{ reconcilingHint }}</p>
        <template v-else></template>
        <p v-if="shareBanner" class="meta">{{ shareBanner }}</p>
        <template v-else></template>
        <p v-if="email" class="meta">{{ email }} でログイン中</p>
        <template v-else></template>
        <SheetTabs :sheets="listSheets" :current="currentSheet" @select="onListSheet" />
        <div class="builder-tabs" role="tablist" aria-label="表示フィルター">
          <button
            type="button"
            class="builder-tab"
            :class="{ active: !flagOnly }"
            role="tab"
            :aria-selected="!flagOnly"
            @click="setFlagOnly(false)"
          >
            すべて
          </button>
          <button
            type="button"
            class="builder-tab"
            :class="{ active: flagOnly }"
            role="tab"
            :aria-selected="flagOnly"
            @click="setFlagOnly(true)"
          >
            整理対象のみ
          </button>
        </div>
        <div v-if="loading" class="alarm-row">
          <span class="meta">読み込み中…</span>
        </div>
        <template v-else>
        <div v-if="currentSheet === 'all'">
          <ItemRow
            v-for="entry in visibleCombined"
            :key="`${entry.sheet}:${entry.row}`"
            :entry="entry"
            sheet-badge
            :editable="entry.sheet !== 'room'"
            :busy="isRowBusy(entry)"
            @toggle-flag="toggleFlag"
            @edit="openEdit"
            @remove="remove"
          />
        </div>
        <div v-else>
          <ItemRow
            v-for="item in visibleItems"
            :key="item.row"
            :entry="item"
            :editable="sheetKind(currentSheet) !== 'room'"
            :busy="isRowBusy(item)"
            @toggle-flag="toggleFlag"
            @edit="openEdit"
            @remove="remove"
          />
        </div>
        </template>
        <p class="meta">{{ listStatus }}</p>
      </section>
      <template v-else></template>

      <ItemForm
        v-if="phase === 'ready' && tab === 'form'"
        :form="form"
        :title="formTitle"
        :editing="editingRow !== null"
        :sheets="formSheets"
        :current-sheet="currentSheet"
        :genre-options="genreOptions"
        :form-status="formStatus"
        :saving="saving"
        @sheet="onFormSheet"
        @submit="submit"
        @cancel="cancelEdit"
        @remove="removeFromForm"
      />
      <template v-else></template>

      <section v-if="phase === 'ready' && tab === 'share' && !isShareSession" class="table-wrap">
        <h2 class="section-title">一時アクセスリンク</h2>
        <p class="meta">
          ログイン不要で1か月間このページを使えるURLを発行します。新しいURLを発行すると、前のURLは無効になります。この画面を閉じると発行したURLは再表示できません。
        </p>
        <p class="error">{{ shareError }}</p>
        <div v-if="!issuedShare">
          <p>
            <button class="theme-toggle" type="button" @click="issue">
              1か月間有効なURLを発行
            </button>
          </p>
        </div>
        <div v-else>
          <p>
            <strong>{{ shareRemaining }}</strong>
            <span class="meta">（{{ shareExpires }} まで有効）</span>
          </p>
          <p>
            <input ref="shareCopyInput" class="share-url-input" type="text" readonly aria-label="一時アクセスURL" :value="shareUrl" />
            <button class="theme-toggle" type="button" @click="copyShareUrl">{{ copiedShareUrl === shareUrl ? 'コピーしました' : 'URLをコピー' }}</button>
          </p>
          <p>
            <button class="theme-toggle" type="button" @click="issue">新しいURLを発行し直す</button>
            <button class="theme-toggle" type="button" @click="revoke">今すぐ無効化する</button>
          </p>
        </div>
      </section>
      <template v-else></template>
    </main>
  </div>
</template>
