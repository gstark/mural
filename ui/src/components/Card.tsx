import type { ReactNode } from 'react'

interface CardProps {
  title?: string
  subtitle?: string
  children: ReactNode
  className?: string
}

// One panel of a step: a heading, a short instruction, then the controls.
export function Card({ title, subtitle, children, className = '' }: CardProps) {
  return (
    <section className={`bg-plaster border border-line rounded-panel p-4 sm:p-6 lg:p-7 space-y-4 sm:space-y-5 ${className}`}>
      {(title || subtitle) && (
        <header className="space-y-1">
          {title && <h1 className="text-xl sm:text-[1.6rem] leading-tight font-semibold tracking-[-0.01em] text-ink">{title}</h1>}
          {subtitle && <p className="text-sm sm:text-[0.95rem] leading-relaxed text-muted max-w-[65ch]">{subtitle}</p>}
        </header>
      )}
      {children}
    </section>
  )
}
