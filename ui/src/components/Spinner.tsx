export function Spinner({ size = 'md', className = '' }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const sizeClass =
    size === 'sm' ? 'w-4 h-4 border-2' : size === 'lg' ? 'w-10 h-10 border-[3px]' : 'w-8 h-8 border-2'
  return (
    <div
      aria-hidden="true"
      className={`shrink-0 rounded-full border-line border-t-marker animate-spin ${sizeClass} ${className}`}
    />
  )
}
