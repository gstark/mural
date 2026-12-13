import { describe, expect, it } from 'vitest'
import {
  createMultiPassJob,
  currentPassLayer,
  isJobComplete,
  markPassCompleted,
  markPassSkipped,
  multiPassLayersFromRenderLayers,
  nextRemainingPassIndex,
  selectPassIndex,
} from './multiPass'
import type { RenderLayer } from './types'

function sampleRenderLayers(): RenderLayer[] {
  return [
    {
      id: 'y-0',
      passIndex: 0,
      pen: { id: 'y', name: 'Yellow 04', color: '#f5c400', style: 'fine', tipWidthMm: 0.4, surface: 'paper' },
      role: 'color',
      commands: ['d100.0', 'h150', 'p0', '10 10', 'p1', '40 40', 'p0'],
      distance: 100,
      drawDistance: 80,
      penLiftCount: 1,
      commandBytes: 34,
      strokeCount: 1,
      exceedsByteLimit: false,
    },
    {
      id: 'm-1',
      passIndex: 1,
      pen: { id: 'm', name: 'Magenta 04', color: '#d81b60', style: 'fine', tipWidthMm: 0.4, surface: 'paper' },
      role: 'color',
      commands: ['d120.0', 'h150', 'p0', '20 20', 'p1', '60 60', 'p0'],
      distance: 120,
      drawDistance: 95,
      penLiftCount: 1,
      commandBytes: 34,
      strokeCount: 1,
      exceedsByteLimit: false,
    },
    {
      id: 'k-2',
      passIndex: 2,
      pen: { id: 'k', name: 'Black 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, surface: 'paper' },
      role: 'detail',
      commands: ['d150.0', 'h150', 'p0', '30 30', 'p1', '80 80', 'p0'],
      distance: 150,
      drawDistance: 120,
      penLiftCount: 1,
      commandBytes: 34,
      strokeCount: 1,
      exceedsByteLimit: false,
    },
  ]
}

describe('multiPass orchestration helpers', () => {
  it('progresses through passes, handles skips and re-runs, and reports completion', () => {
    const layers = multiPassLayersFromRenderLayers(sampleRenderLayers())
    let job = createMultiPassJob('Botanical study', layers)

    expect(currentPassLayer(job)?.pen.name).toBe('Yellow 04')
    expect(isJobComplete(job)).toBe(false)

    // Complete Pass 0 -> next should be Pass 1
    job = markPassCompleted(job, 0)
    expect(nextRemainingPassIndex(job)).toBe(1)

    // Skip Pass 1 -> next should be Pass 2
    job = markPassSkipped(job, 1)
    expect(nextRemainingPassIndex(job, 1)).toBe(2)

    // Move to Pass 2 and complete it -> all passes accounted for
    job = selectPassIndex(job, 2)
    expect(currentPassLayer(job)?.pen.name).toBe('Black 03')
    job = markPassCompleted(job, 2)
    expect(nextRemainingPassIndex(job)).toBeNull()
    expect(isJobComplete(job)).toBe(true)

    // Re-running a previously skipped pass (Pass 1) and completing it moves it from skipped -> completed
    job = selectPassIndex(job, 1)
    job = markPassCompleted(job, 1)
    expect(job.completedIndices).toEqual([0, 1, 2])
    expect(job.skippedIndices).toEqual([])
  })

  it('applies optional Paper-mode command transforms to every pass', () => {
    const layers = multiPassLayersFromRenderLayers(sampleRenderLayers(), (raw) => `${raw}\n# shifted`)
    expect(layers).toHaveLength(3)
    for (const layer of layers) {
      expect(layer.commands.endsWith('# shifted')).toBe(true)
      expect(layer.commandBytes).toBe(new TextEncoder().encode(layer.commands).byteLength)
    }
  })
})
