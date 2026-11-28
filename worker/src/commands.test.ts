import { beforeEach, describe, expect, it } from 'vitest'
import paper from 'paper'
import { trimCommands } from './trimmer'
import { dedupeCommands } from './deduplicator'
import { measureDistance } from './measurer'
import { renderPathsToCommands } from './renderer'
import { optimizePaths } from './optimizer'
import { renderSvgJsonToCommands } from './toCommands'
import { Command, InfilledPath } from './types'

beforeEach(() => {
  paper.setup(new paper.Size(500, 500))
})

describe('trimCommands', () => {
  it('rounds coordinate commands to requested precision and preserves string commands', () => {
    const input: Command[] = ['p0', { x: 12.345, y: 67.891 }, 'p1', { x: 0.04, y: 99.96 }]
    expect(trimCommands(input, 1)).toEqual([
      'p0',
      { x: 12.3, y: 67.9 },
      'p1',
      { x: 0, y: 100 },
    ])
  })
})

describe('dedupeCommands', () => {
  it('drops duplicate coordinates, duplicate pen commands, and redundant p0/p1 pairs', () => {
    const input: Command[] = [
      'p0',
      'p0',
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      'p1',
      { x: 20, y: 10 },
      'p0',
      { x: 20, y: 10 },
      'p1',
      { x: 30, y: 10 },
      'p0',
    ]
    expect(dedupeCommands(input)).toEqual([
      'p0',
      { x: 10, y: 10 },
      'p1',
      { x: 20, y: 10 },
      { x: 30, y: 10 },
      'p0',
    ])
  })

  it('throws on inconsistent pen movement when p0->p1 has no prior p1', () => {
    const input: Command[] = ['p0', { x: 10, y: 10 }, 'p0', 'p1', { x: 20, y: 20 }]
    expect(() => dedupeCommands(input)).toThrow('Inconsistent pen movement')
  })
})

describe('measureDistance', () => {
  it('separates total travel, draw distance, and pen lifts', () => {
    const cmds: Command[] = [
      'h200',
      'p0',
      { x: 0, y: 0 },
      'p1',
      { x: 30, y: 40 }, // 50 mm drawn
      'p0', // lift #1
      { x: 30, y: 50 }, // 10 mm travel
      'p1',
      { x: 40, y: 50 }, // 10 mm drawn
      'p0', // lift #2
    ]
    const stats = measureDistance(cmds)
    expect(stats.totalDistance).toBeCloseTo(70, 6)
    expect(stats.drawDistance).toBeCloseTo(60, 6)
    expect(stats.penLiftCount).toBe(2)
  })
})

describe('renderPathsToCommands', () => {
  it('draws a closed polygon with one pen down and returns to the first vertex', () => {
    const rect = new paper.Path.Rectangle(new paper.Point(10, 20), new paper.Size(30, 40))
    const cmds = renderPathsToCommands([rect], 200, 200, () => {})
    expect(cmds[0]).toBe('p0')
    expect(cmds[2]).toBe('p1')
    expect(cmds.filter((c) => c === 'p1')).toHaveLength(1)
    expect(cmds[1]).toEqual(cmds[cmds.length - 1])
  })

  it('clips segments crossing the canvas boundary and drops fully outside segments', () => {
    const crossing = new paper.Path([new paper.Point(-50, 50), new paper.Point(150, 50)])
    const outside = new paper.Path([new paper.Point(-50, -50), new paper.Point(-10, -10)])
    const cmds = renderPathsToCommands([crossing, outside], 100, 100, () => {})
    expect(cmds).toEqual(['p0', { x: 0, y: 50 }, 'p1', { x: 100, y: 50 }])
  })

  it('ignores single-segment paths', () => {
    const dot = new paper.Path([new paper.Point(10, 10)])
    expect(renderPathsToCommands([dot], 100, 100, () => {})).toEqual([])
  })
})

describe('optimizePaths', () => {
  it('orders paths by proximity from the start point and reverses when the far end is closer', () => {
    const pFar = new paper.Path([new paper.Point(200, 200), new paper.Point(220, 200)])
    const pNearReversed = new paper.Path([new paper.Point(50, 10), new paper.Point(10, 10)])

    const items: InfilledPath[] = [
      { outlinePaths: [pFar], infillPaths: [] },
      { outlinePaths: [pNearReversed], infillPaths: [] },
    ]

    const ordered = optimizePaths(items, 0, 0, () => {})
    expect(ordered).toHaveLength(2)
    expect(ordered[0].firstSegment.point.x).toBeCloseTo(10, 6)
    expect(ordered[0].lastSegment.point.x).toBeCloseTo(50, 6)
    expect(ordered[1].firstSegment.point.x).toBeCloseTo(200, 6)
  })
})

describe('renderSvgJsonToCommands end-to-end', () => {
  it('emits valid d/h headers, coordinates within bounds, and ends with p0', async () => {
    const group = new paper.Group([
      new paper.Path.Line(new paper.Point(10, 10), new paper.Point(90, 10)),
      new paper.Path.Line(new paper.Point(10, 50), new paper.Point(90, 50)),
    ])
    const svgJson = group.exportJSON()

    const result = await renderSvgJsonToCommands(
      {
        type: 'renderSvg',
        svgJson,
        svgWidth: 100,
        svgHeight: 100,
        width: 200,
        height: 200,
        homeX: 100,
        homeY: 350,
        infillDensity: 0,
        flattenPaths: false,
      },
      () => {},
    )

    expect(result.commands[0]).toMatch(/^d\d+(\.\d+)?$/)
    expect(result.commands[1]).toBe('h200')
    expect(result.commands[result.commands.length - 1]).toBe('p0')
    expect(result.drawDistance).toBeCloseTo(320, 0)
    expect(result.distance).toBeGreaterThanOrEqual(result.drawDistance)
    expect(result.penLiftCount).toBeGreaterThanOrEqual(1)

    for (const line of result.commands.slice(2)) {
      if (line === 'p0' || line === 'p1') continue
      const [xs, ys] = line.split(' ')
      const x = Number(xs)
      const y = Number(ys)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(200)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(200)
    }
  })
})
