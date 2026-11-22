import { useSyncExternalStore } from 'react'

// Hash routes (#/distance, #/drawing/preview, ...). The board serves index.html only at "/",
// so a path route would 404 on reload.

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

function currentPath() {
  return window.location.hash.replace(/^#/, '') || '/'
}

export function useHashPath(): string {
  return useSyncExternalStore(subscribe, currentPath)
}

export function navigate(path: string, { replace = false } = {}) {
  if (currentPath() === path) return
  if (replace) {
    window.history.replaceState(null, '', `#${path}`)
    // replaceState does not fire hashchange
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else {
    window.location.hash = path
  }
}
