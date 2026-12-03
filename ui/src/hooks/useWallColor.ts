import { useEffect, useState } from 'react'
import { currentPlace, loadPlaces } from '../places'

/** The color of the wall with this distance, or null when the wall has none or is not saved. */
export function useWallColor(topDistance: number | null): string | null {
  const [color, setColor] = useState<string | null>(null)
  useEffect(() => {
    if (topDistance === null) return
    let live = true
    loadPlaces()
      .then((places) => {
        if (live) setColor(currentPlace(places, topDistance)?.wallColor ?? null)
      })
      // Without the list, the preview keeps its plain background.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [topDistance])
  return color
}
