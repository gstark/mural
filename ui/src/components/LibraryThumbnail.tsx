import { useEffect, useRef, useState } from 'react'
import { thumbnailQueue } from '../thumbnailQueue'

// Renders a library thumbnail through the bounded concurrency queue so cold-cache grids do not
// saturate the browser's per-origin connection pool or stall POSTs/navigation.
export function LibraryThumbnail({
  src,
  alt,
  className,
  eager = false,
}: {
  src: string
  alt: string
  className?: string
  eager?: boolean
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const [visible, setVisible] = useState(
    () => eager || thumbnailQueue.getCached(src) !== null || typeof IntersectionObserver === 'undefined',
  )
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => thumbnailQueue.getCached(src))

  useEffect(() => {
    const cached = thumbnailQueue.getCached(src)
    setResolvedSrc(cached)
    if (eager || cached !== null || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const el = containerRef.current
    if (!el) return
    setVisible(false)
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [src, eager])

  useEffect(() => {
    if (!visible || !src) return
    const cached = thumbnailQueue.getCached(src)
    if (cached !== null) {
      setResolvedSrc(cached)
      return
    }
    const controller = new AbortController()
    thumbnailQueue
      .load(src, controller.signal)
      .then((objectUrl) => {
        if (!controller.signal.aborted) setResolvedSrc(objectUrl)
      })
      .catch(() => {
        // Aborted on navigation or missing thumbnail: keep blank placeholder.
      })
    return () => controller.abort()
  }, [src, visible])

  return (
    <span ref={containerRef} className="block w-full h-full">
      {resolvedSrc ? <img src={resolvedSrc} alt={alt} className={className} /> : null}
    </span>
  )
}
