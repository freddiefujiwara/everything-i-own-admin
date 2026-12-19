import { computed, ref } from 'vue'
import { ALL_TAB, SHEETS } from '../constants/app.js'
import { emptyItem, formFromItem } from '../utils/admin.js'

// The form only offers writable sheets. ROOM rows are read-only.
const formSheets = SHEETS.filter((sheet) => sheet.kind !== 'room')

// Owns the draft and its editing lifecycle; the page decides what
// opening or closing the editor means for tabs and browser history.
export function useItemEditor(admin, { onOpen, onClose, onSheetChange, onRemoved }) {
  const { currentSheet, genres } = admin
  const form = ref(emptyItem())
  const editingRow = ref(null)
  const formStatus = ref('')
  const saving = ref(false)
  // An edit begun in すべて works on its own sheet, then returns to すべて.
  let editFromAll = false

  const formTitle = computed(() =>
    editingRow.value === null ? '新しいアイテム' : 'アイテムを編集',
  )

  // Preserve a legacy genre even when the current suggestions omit it.
  const genreOptions = computed(() => {
    const options = [...genres.value]
    const current = form.value.genre
    if (current && !options.includes(current)) {
      options.push(current)
    }
    return options
  })

  const newDraft = () => {
    form.value = emptyItem()
    if (genres.value.length > 0) {
      form.value.genre = genres.value[0]
    }
  }

  const resetEditor = (clearStatus = true) => {
    editingRow.value = null
    form.value = emptyItem()
    if (clearStatus) {
      formStatus.value = ''
    }
  }

  const resetForList = () => {
    resetEditor()
    editFromAll = false
  }

  const prepareCreate = () => {
    editingRow.value = null
    newDraft()
    formStatus.value = ''
  }

  const openCreate = async () => {
    if (!formSheets.some((sheet) => sheet.key === currentSheet.value)) {
      await admin.selectSheet(formSheets[0].key)
    }
    prepareCreate()
    onOpen()
  }

  const openEdit = async (entry) => {
    // A row on a busy sheet (re-read after a delete, or a change by a
    // WebMCP tool in progress) may be about to move: don't edit it.
    if (admin.isReconciling(entry.sheet || currentSheet.value)) {
      return
    }
    editFromAll = currentSheet.value === ALL_TAB.key
    if (editFromAll) {
      await admin.selectSheet(entry.sheet)
    }
    editingRow.value = entry.row
    form.value = formFromItem(entry)
    formStatus.value = ''
    onOpen()
  }

  const backToAllIfNeeded = async () => {
    if (editFromAll) {
      editFromAll = false
      await admin.selectSheet(ALL_TAB.key)
    }
  }

  const closeEditor = async (clearStatus = true) => {
    resetEditor(clearStatus)
    await backToAllIfNeeded()
    onClose()
  }

  // The sheet controls are shown only for create, not edit.
  const onFormSheet = async (key) => {
    await admin.selectSheet(key)
    newDraft()
    onSheetChange()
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
        await closeEditor(false)
      } else {
        formStatus.value = res.error || '保存に失敗しました'
      }
    } catch {
      formStatus.value = '保存に失敗しました'
    } finally {
      saving.value = false
    }
  }

  const removeFromForm = async () => {
    const name = form.value.title
    if (!window.confirm(`「${name}」を削除しますか？`)) {
      return
    }
    const res = await admin.deleteItem(editingRow.value)
    if (res.ok) {
      onRemoved()
      await closeEditor()
    } else {
      formStatus.value = res.error || '削除に失敗しました'
    }
  }

  return {
    form,
    editingRow,
    formStatus,
    saving,
    formTitle,
    genreOptions,
    formSheets,
    resetForList,
    prepareCreate,
    openCreate,
    openEdit,
    cancelEdit: () => closeEditor(),
    onFormSheet,
    submit,
    removeFromForm,
  }
}
