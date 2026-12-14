// Keeps the commands of the drawing that this browser started, so the drawing screen can show the
// whole drawing and the time left after a reload. The board does not send the commands while it
// draws: it reads them from the SD card then. Only the last drawing is kept.
//
// The key is the drawing ID from the board. The board starts its IDs at a random value at each
// boot, so an old record does not match a new drawing.

import type { MultiPassJob } from './multiPass'

const DB_NAME = 'mural'
const STORE = 'drawing'
const KEY = 'last'
const MULTI_PASS_KEY = 'multiPass'

interface SavedDrawing {
  id: number
  /** The command lines, joined with '\n'. */
  commands: string
  speed: number
}

export interface SavedMultiPassRecord {
  job: MultiPassJob
  topDistance: number | null
  activeDrawingId: number | null
  savedAt: string
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

/** Saves the commands of a drawing that this page started. A failure only costs the outline after a reload. */
export async function saveDrawing(id: number, commands: string[], speed: number): Promise<void> {
  const record: SavedDrawing = { id, commands: commands.join('\n'), speed }
  try {
    await run('readwrite', (store) => store.put(record, KEY))
  } catch {
    // No storage (private window, full disk): the page works as before, without the outline after a reload.
  }
}

/** The commands and the speed of drawing `id`, if this browser started it. */
export async function loadDrawing(id: number): Promise<{ commands: string[]; speed: number } | null> {
  try {
    const record = (await run('readonly', (store) => store.get(KEY))) as SavedDrawing | undefined
    if (!record || record.id !== id) return null
    return { commands: record.commands.split('\n'), speed: record.speed }
  } catch {
    return null
  }
}

/** Saves the active multi-pass job so a browser reload or sleep between passes never loses progress. */
export async function saveMultiPassJob(record: SavedMultiPassRecord): Promise<void> {
  try {
    await run('readwrite', (store) => store.put(record, MULTI_PASS_KEY))
  } catch {
    // Ignore storage failures (private browsing / quota)
  }
}

/** Loads the last saved multi-pass job, if any. */
export async function loadMultiPassJob(): Promise<SavedMultiPassRecord | null> {
  try {
    const record = (await run('readonly', (store) => store.get(MULTI_PASS_KEY))) as SavedMultiPassRecord | undefined
    if (!record || !record.job || !Array.isArray(record.job.layers) || record.job.layers.length < 2) {
      return null
    }
    return record
  } catch {
    return null
  }
}

/** Clears the persisted multi-pass job once completed, cancelled, or replaced. */
export async function clearMultiPassJob(): Promise<void> {
  try {
    await run('readwrite', (store) => store.delete(MULTI_PASS_KEY))
  } catch {
    // Ignore storage failures
  }
}
