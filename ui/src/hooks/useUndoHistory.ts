import { useCallback, useEffect, useState } from 'react'

const DEFAULT_MAX_HISTORY = 30

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type
    return type !== 'range' && type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit'
  }
  return false
}

/**
 * Shared undo/redo history stack with consistent Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z keyboard bindings.
 */
export function useUndoHistory<T>({
  current,
  onRestore,
  enabled = true,
  maxHistory = DEFAULT_MAX_HISTORY,
}: {
  current: T | null
  onRestore: (snapshot: T) => void
  enabled?: boolean
  maxHistory?: number
}) {
  const [undoStack, setUndoStack] = useState<T[]>([])
  const [redoStack, setRedoStack] = useState<T[]>([])

  const push = useCallback(
    (snapshot: T) => {
      setUndoStack((prev) => [...prev.slice(-(maxHistory - 1)), snapshot])
      setRedoStack([])
    },
    [maxHistory],
  )

  const clear = useCallback(() => {
    setUndoStack([])
    setRedoStack([])
  }, [])

  const undo = useCallback(() => {
    if (!enabled || current === null || undoStack.length === 0) return
    const prev = undoStack[undoStack.length - 1]
    setUndoStack((s) => s.slice(0, -1))
    setRedoStack((s) => [...s.slice(-(maxHistory - 1)), current])
    onRestore(prev)
  }, [enabled, current, undoStack, maxHistory, onRestore])

  const redo = useCallback(() => {
    if (!enabled || current === null || redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setRedoStack((s) => s.slice(0, -1))
    setUndoStack((s) => [...s.slice(-(maxHistory - 1)), current])
    onRestore(next)
  }, [enabled, current, redoStack, maxHistory, onRestore])

  useEffect(() => {
    if (!enabled) return
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (isEditableTarget(e.target)) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        if (undoStack.length > 0) {
          e.preventDefault()
          undo()
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (redoStack.length > 0) {
          e.preventDefault()
          redo()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [enabled, undo, redo, undoStack.length, redoStack.length])

  return {
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    push,
    undo,
    redo,
    clear,
  }
}
