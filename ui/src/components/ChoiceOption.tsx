import type { ReactNode } from 'react'

interface Props {
  checked: boolean
  onSelect: () => void
  children: ReactNode
}

/** One answer in a radiogroup: a full-width row that shows when it is chosen. */
export function ChoiceOption({ checked, onSelect, children }: Props) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={`w-full min-h-12 flex items-center justify-between gap-3 rounded-control border px-4 py-3 text-left transition-colors ${
        checked ? 'border-marker bg-marker/10 ring-1 ring-marker' : 'border-line bg-wall hover:border-nail'
      }`}
    >
      {children}
    </button>
  )
}
