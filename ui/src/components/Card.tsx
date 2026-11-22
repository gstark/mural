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
    <section className={`bg-plaster border border-line rounded-panel p-5 sm:p-7 space-y-5 ${className}`}>
      {(title || subtitle) && (
        <header className="space-y-1.5">
          {title && <h1 className="text-[1.6rem] leading-tight font-semibold tracking-[-0.01em] text-ink">{title}</h1>}
          {subtitle && <p className="text-[0.95rem] leading-relaxed text-muted max-w-[60ch]">{subtitle}</p>}
        </header>
      )}
      {children}
    </section>
  )
}
