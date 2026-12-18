import { describe, expect, it } from 'vitest'
import { DEFAULT_PAPER } from './paper'
import { currentPlace, markUsed, type Place } from './places'

const place = (id: string, distance: number, lastUsed: string, wallColor?: string): Place => ({
  id, name: id, distance, lastUsed, wallColor,
})

describe('markUsed', () => {
  it('keeps the saved sheet for Full wall and updates it for a paper session', () => {
    const wall = { ...place('studio', 1500, '2026-12-01T00:00:00Z'), paper: DEFAULT_PAPER }
    const fullWall = markUsed([wall], wall.id, null)
    expect(fullWall[0].paper).toEqual(DEFAULT_PAPER)
    const sheet = { ...DEFAULT_PAPER, marginMm: 20 }
    expect(markUsed(fullWall, wall.id, sheet)[0].paper).toEqual(sheet)
  })
})

describe('currentPlace', () => {
  it('picks the most recently used wall with the board distance', () => {
    const places = [
      place('old', 1219, '2026-11-01T00:00:00Z', '#111111'),
      place('other', 1667, '2026-12-02T00:00:00Z', '#222222'),
      place('new', 1219, '2026-12-01T00:00:00Z', '#c8a878'),
    ]
    expect(currentPlace(places, 1219)?.wallColor).toBe('#c8a878')
  })

  it('gives null when no wall has the distance', () => {
    expect(currentPlace([place('a', 1500, '2026-12-01T00:00:00Z')], 1219)).toBeNull()
  })
})
