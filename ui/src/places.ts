// Saved wall distances with names, kept in /places.json on the board's SD card (see src/places.h).
// The firmware stores the list as given. Everything else happens here.
import { addDebugEntry } from './debugLog'
import { newLibraryId } from './library'

export interface Place {
  id: string
  name: string
  /** Distance between the nails [mm] */
  distance: number
  /** ISO date from the browser: the ESP32 has no clock */
  lastUsed: string
}

function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return typeof p.id === 'string' && typeof p.name === 'string' && typeof p.distance === 'number' && p.distance > 0
}

/** Most recently used first */
export function sortPlaces(places: Place[]): Place[] {
  return [...places].sort((a, b) => (b.lastUsed ?? '').localeCompare(a.lastUsed ?? ''))
}

export async function loadPlaces(): Promise<Place[]> {
  const res = await fetch('/placesList')
  if (!res.ok) throw new Error(`Could not load the saved walls (${res.status})`)
  const data: unknown = await res.json()
  return Array.isArray(data) ? sortPlaces(data.filter(isPlace)) : []
}

export async function savePlaces(places: Place[]): Promise<void> {
  const body = new URLSearchParams({ places: JSON.stringify(places) })
  const res = await fetch('/placesSave', { method: 'POST', body })
  addDebugEntry('ui', `POST /placesSave ${places.length} places -> ${res.status}`)
  if (!res.ok) throw new Error((await res.text()) || `Could not save the walls (${res.status})`)
}

export function newPlace(name: string, distance: number): Place {
  return { id: newLibraryId(), name, distance, lastUsed: new Date().toISOString() }
}

export function markUsed(places: Place[], id: string): Place[] {
  return places.map((p) => (p.id === id ? { ...p, lastUsed: new Date().toISOString() } : p))
}
