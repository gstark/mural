import { forwardRef, type ButtonHTMLAttributes } from 'react'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: the step's main action. secondary: other actions. quiet: a lesser choice, shown as text. */
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet'
  fullWidth?: boolean
}

const VARIANTS = {
  primary: 'bg-marker text-marker-ink hover:bg-marker-strong font-semibold',
  secondary: 'bg-well text-ink hover:bg-line font-medium',
  danger: 'bg-caution text-marker-ink hover:opacity-90 font-semibold',
  quiet: 'bg-transparent text-marker hover:bg-well font-medium',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', fullWidth = true, className = '', children, ...props },
  ref,
) {
  const base =
    'min-h-12 rounded-control px-5 py-3 text-base transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
  return (
    <button
      ref={ref}
      className={`${base} ${VARIANTS[variant]} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
})
