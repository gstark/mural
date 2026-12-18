import { useEffect, useRef } from 'react'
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
      <div className="bg-plaster border border-line rounded-panel shadow-2xl w-full max-w-sm sm:max-w-md lg:max-w-lg p-6 sm:p-8 space-y-5 sm:space-y-6">
        <p className="text-ink text-sm sm:text-base leading-relaxed whitespace-pre-wrap">{message}</p>
        <Button ref={btnRef} onClick={onDismiss}>
          OK
        </Button>
      </div>
    </div>
  )
}

/** Drop-in async replacement for window.alert().
 *  Resolves only after the user dismisses the modal. */
export function showAlert(message: string): Promise<void> {
  return new Promise((resolve) => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    function dismiss() {
      root.unmount()
      document.body.removeChild(container)
      resolve()
    }

    root.render(<AlertModal message={message} onDismiss={dismiss} />)
  })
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
