import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useItemEditor } from '../../src/composables/useItemEditor.js'

const fakeAdmin = (busy) => ({
  currentSheet: ref('workman'),
  genres: ref(['衣料']),
  isReconciling: vi.fn((sheet) => busy.has(sheet)),
  selectSheet: vi.fn(),
})

describe('useItemEditor', () => {
  it('does not open a row for editing while its sheet is busy', async () => {
    const busy = new Set(['workman'])
    const admin = fakeAdmin(busy)
    const onOpen = vi.fn()
    const editor = useItemEditor(admin, { onOpen, onClose: vi.fn(), onSheetChange: vi.fn(), onRemoved: vi.fn() })

    await editor.openEdit({ row: 3, title: 'Gloves' })
    expect(admin.isReconciling).toHaveBeenCalledWith('workman')
    expect(editor.editingRow.value).toBeNull()
    expect(onOpen).not.toHaveBeenCalled()

    // From the cross-sheet view the entry names its own sheet.
    busy.clear()
    busy.add('others')
    admin.currentSheet.value = 'all'
    await editor.openEdit({ row: 4, title: 'Bag', sheet: 'others' })
    expect(admin.isReconciling).toHaveBeenLastCalledWith('others')
    expect(admin.selectSheet).not.toHaveBeenCalled()

    busy.clear()
    admin.currentSheet.value = 'workman'
    await editor.openEdit({ row: 3, title: 'Gloves' })
    expect(editor.editingRow.value).toBe(3)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})
