// Saved wall distances with names, kept in /places.json on the board's SD card (see src/places.h).
// The firmware stores the list as given. Everything else happens here.
import { addDebugEntry } from './debugLog'
import { isMockMode } from './api'
import { newLibraryId } from './library'
import { isPaperConfig, type PaperConfig } from './paper'

const LOCAL_PLACES_KEY = 'muralLocalPlaces'

export interface Place {
  id: string
  name: string
  /** Distance between the nails [mm] */
  distance: number
  /** ISO date from the browser: the ESP32 has no clock */
  lastUsed: string
  /** Color of the wall as #rrggbb. The drawing preview shows the ink on it. */
  wallColor?: string
  /** Saved paper settings for this wall. A full-wall session can leave them unused. */
  paper?: PaperConfig | null
}

/** The color picker's start value for a wall that has no color yet */
export const DEFAULT_WALL_COLOR = '#ffffff'

function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.distance === 'number' &&
    p.distance > 0 &&
    (p.wallColor === undefined || (typeof p.wallColor === 'string' && /^#[0-9a-f]{6}$/i.test(p.wallColor))) &&
    (p.paper === undefined || p.paper === null || isPaperConfig(p.paper))
  )
}

/** Most recently used first */
export function sortPlaces(places: Place[]): Place[] {
  return [...places].sort((a, b) => (b.lastUsed ?? '').localeCompare(a.lastUsed ?? ''))
}

export async function loadPlaces(): Promise<Place[]> {
  if (isMockMode()) {
    if (typeof localStorage === 'undefined') return []
    try {
      const raw = localStorage.getItem(LOCAL_PLACES_KEY)
      if (!raw) return []
      const data: unknown = JSON.parse(raw)
      return Array.isArray(data) ? sortPlaces(data.filter(isPlace)) : []
    } catch {
      return []
    }
  }
  const res = await fetch('/placesList')
  if (!res.ok) throw new Error(`Could not load the saved walls (${res.status})`)
  const data: unknown = await res.json()
  return Array.isArray(data) ? sortPlaces(data.filter(isPlace)) : []
}

export async function savePlaces(places: Place[]): Promise<void> {
  if (isMockMode()) {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(LOCAL_PLACES_KEY, JSON.stringify(places))
      } catch {
        // Ignore storage errors (private browsing, quota).
      }
    }
    return
  }
  const body = new URLSearchParams({ places: JSON.stringify(places) })
  const res = await fetch('/placesSave', { method: 'POST', body })
  addDebugEntry('ui', `POST /placesSave ${places.length} places -> ${res.status}`)
  if (!res.ok) throw new Error((await res.text()) || `Could not save the walls (${res.status})`)
}

export function newPlace(name: string, distance: number, wallColor: string, paper?: PaperConfig | null): Place {
  return {
    id: newLibraryId(),
    name,
    distance,
    wallColor,
    ...(paper ? { paper } : {}),
    lastUsed: new Date().toISOString(),
  }
}

/** The wall Mural hangs on: the most recently used one with the board's distance */
export function currentPlace(places: Place[], topDistance: number): Place | null {
  return sortPlaces(places).find((p) => p.distance === topDistance) ?? null
}

/** Full wall supplies no paper and keeps the saved sheet for the next paper session. */
export function markUsed(places: Place[], id: string, paper?: PaperConfig | null): Place[] {
  return places.map((p) => (p.id === id ? { ...p, ...(paper && { paper }), lastUsed: new Date().toISOString() } : p))
}
