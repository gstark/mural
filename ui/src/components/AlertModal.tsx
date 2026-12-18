import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from './Button'
import { whenConnected } from '../connection'

interface AlertModalProps {
  message: string
  onDismiss: () => void
}

function AlertModal({ message, onDismiss }: AlertModalProps) {
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    btnRef.current?.focus()
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault()
        onDismiss()
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onDismiss])

  return (
    <div className="fixed inset-0 bg-ink/40 flex items-center justify-center z-[100] p-4 sm:p-6">
      <div
        role="alertdialog"
        aria-modal="true"
        className="bg-plaster border border-line rounded-panel shadow-2xl w-full max-w-sm sm:max-w-md lg:max-w-lg p-5 sm:p-7 space-y-5"
      >
        <p className="text-ink text-sm sm:text-base leading-relaxed whitespace-pre-wrap">{message}</p>
        <Button ref={btnRef} onClick={onDismiss}>
          OK
        </Button>
      </div>
    </div>
  )
}

interface ConfirmOptions {
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

function ConfirmModal({
  message,
  confirmLabel = 'Continue',
  cancelLabel = 'Cancel',
  danger = false,
  onResolve,
}: ConfirmOptions & { message: string; onResolve: (accepted: boolean) => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancelRef.current?.focus()
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        onResolve(false)
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onResolve])

  return (
    <div
      className="fixed inset-0 bg-ink/40 flex items-center justify-center z-[100] p-4 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onResolve(false)}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        className="bg-plaster border border-line rounded-panel shadow-2xl w-full max-w-sm sm:max-w-md lg:max-w-lg p-5 sm:p-7 space-y-5"
      >
        <p className="text-ink text-sm sm:text-base leading-relaxed whitespace-pre-wrap">{message}</p>
        <div className="grid grid-cols-2 gap-3">
          <Button ref={cancelRef} variant="secondary" onClick={() => onResolve(false)}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => onResolve(true)}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface PromptOptions {
  confirmLabel?: string
  cancelLabel?: string
  placeholder?: string
}

function PromptModal({
  message,
  defaultValue = '',
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
  placeholder,
  onResolve,
}: PromptOptions & { message: string; defaultValue?: string; onResolve: (value: string | null) => void }) {
  const [value, setValue] = useState(defaultValue)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        onResolve(null)
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onResolve])

  return (
    <div
      className="fixed inset-0 bg-ink/40 flex items-center justify-center z-[100] p-4 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onResolve(null)}
    >
      <form
        role="dialog"
        aria-modal="true"
        onSubmit={(e) => {
          e.preventDefault()
          onResolve(value)
        }}
        className="bg-plaster border border-line rounded-panel shadow-2xl w-full max-w-sm sm:max-w-md lg:max-w-lg p-5 sm:p-7 space-y-5"
      >
        <label className="block space-y-2">
          <span className="block text-ink text-sm sm:text-base font-medium leading-relaxed">{message}</span>
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={placeholder}
            className="w-full rounded-control bg-well border border-line px-4 py-3 text-ink placeholder:text-muted"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="secondary" onClick={() => onResolve(null)}>
            {cancelLabel}
          </Button>
          <Button type="submit">{confirmLabel}</Button>
        </div>
      </form>
    </div>
  )
}

function mountModal<T>(render: (resolve: (value: T) => void) => JSX.Element): Promise<T> {
  return new Promise((resolve) => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    let settled = false

    function finish(value: T) {
      if (settled) return
      settled = true
      root.unmount()
      document.body.removeChild(container)
      resolve(value)
    }

    root.render(render(finish))
  })
}

/** Drop-in async replacement for window.alert(). */
export function showAlert(message: string): Promise<void> {
  return mountModal<void>((finish) => <AlertModal message={message} onDismiss={() => finish()} />)
}

/** Drop-in async replacement for window.confirm(). */
export function showConfirm(message: string, options?: ConfirmOptions): Promise<boolean> {
  return mountModal<boolean>((finish) => <ConfirmModal message={message} {...options} onResolve={finish} />)
}

/** Drop-in async replacement for window.prompt(). */
export function showPrompt(message: string, defaultValue = '', options?: PromptOptions): Promise<string | null> {
  return mountModal<string | null>((finish) => (
    <PromptModal message={message} defaultValue={defaultValue} {...options} onResolve={finish} />
  ))
}

/** Show an error alert then reload the page once the user dismisses it. */
export async function showErrorAlert(message: string): Promise<never> {
  await showAlert(message)
  // With no connection, a reload shows the error page of the browser, and this page is gone.
  await whenConnected()
  location.reload()
  // unreachable, but satisfies the return type so callers don't need extra casts
  return new Promise(() => {})
}
