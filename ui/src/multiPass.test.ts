import { describe, expect, it } from 'vitest'
import {
  buildStitchedMultiPassSimulation,
  commandsToSvgPath,
  createMultiPassJob,
  currentPassLayer,
  isJobComplete,
  markPassCompleted,
  markPassSkipped,
  multiPassLayersFromRenderLayers,
  nextRemainingPassIndex,
  oledSwapPromptLines,
  passDisplayName,
  passEndTitle,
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
  it('distinguishes a stopped or failed pass from a successful pen swap', () => {
    const job = createMultiPassJob('Test', multiPassLayersFromRenderLayers(sampleRenderLayers()))
    const end = { id: 1, atHome: true, stopped: false }
    expect(passEndTitle(job, { ...end, stopped: true, atHome: false })).toBe('Pass 1 of 3 stopped')
    expect(passEndTitle(job, { ...end, stopped: true })).toBe('Pass 1 of 3 stopped at home')
    expect(passEndTitle(job, { ...end, error: 'Move failed' })).toBe('Pass 1 of 3 failed')
    expect(passEndTitle(markPassCompleted(job), end)).toBe('Pass 1 of 3 finished — swap pen')
  })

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
    const end = { id: 1, atHome: true, stopped: false }
    expect(passEndTitle(job, end)).toBe('2 passes finished, 1 skipped')

    // Re-running a previously skipped pass (Pass 1) and completing it moves it from skipped -> completed
    job = selectPassIndex(job, 1)
    job = markPassCompleted(job, 1)
    expect(job.completedIndices).toEqual([0, 1, 2])
    expect(job.skippedIndices).toEqual([])
    expect(passEndTitle(job, end)).toBe('All 3 passes complete!')
  })

  it('applies optional Paper-mode command transforms to every pass', () => {
    const layers = multiPassLayersFromRenderLayers(sampleRenderLayers(), (raw) => `${raw}\n# shifted`)
    expect(layers).toHaveLength(3)
    for (const layer of layers) {
      expect(layer.commands.endsWith('# shifted')).toBe(true)
      expect(layer.commandBytes).toBe(new TextEncoder().encode(layer.commands).byteLength)
    }
  })

  it('stitches multi-pass commands with home returns and 1-to-1 pass segment event ranges', () => {
    const layers = multiPassLayersFromRenderLayers(sampleRenderLayers())
    const stitched = buildStitchedMultiPassSimulation(layers, 450, 0, 120)

    expect(stitched.commands[0]).toBe('d370.0')
    expect(stitched.commands[1]).toBe('h150.0')
    expect(stitched.passSegments).toHaveLength(3)
    // Pass 0 has 5 body commands + 2 home-return commands (p0, 450.0 0.0)
    expect(stitched.passSegments[0]).toMatchObject({
      startEvent: 0,
      endEvent: 7,
      color: '#f5c400',
      widthMm: 0.4,
    })
    expect(stitched.passSegments[1]).toMatchObject({
      startEvent: 7,
      endEvent: 14,
      color: '#d81b60',
      widthMm: 0.4,
    })
    // Last pass does not append an extra home return
    expect(stitched.passSegments[2]).toMatchObject({
      startEvent: 14,
      endEvent: 19,
      color: '#181818',
      widthMm: 0.3,
    })
    expect(stitched.commands.length - 2).toBe(19)
    expect(stitched.commands[2 + 5]).toBe('p0')
    expect(stitched.commands[2 + 6]).toBe('450.0 0.0')
  })

  it('converts straight and cubic Bezier commands into an SVG path and tracks maxY', () => {
    const res = commandsToSvgPath([
      'd100.0',
      'h200',
      'p0',
      '10 20',
      'p1',
      '30 40',
      'c 35 50 45 80 50 60',
      'p0',
      '100 180',
      'p1',
      '120 140',
      'p0',
    ])
    expect(res.d).toBe('M10 20L30 40C35 50 45 80 50 60M100 180L120 140')
    expect(res.maxY).toBe(180)
  })

  it('formats 21-char ASCII OLED prompts for load and swap passes without clipping tip size', () => {
    const layers = multiPassLayersFromRenderLayers(sampleRenderLayers())
    const job = createMultiPassJob('Test', layers)

    // First pass load
    const [load1, load2] = oledSwapPromptLines(job, 0)
    expect(load1).toBe('LOAD PEN 1/3')
    expect(load2).toBe('Yellow 04 0.4mm')
    expect(load1.length).toBeLessThanOrEqual(21)
    expect(load2.length).toBeLessThanOrEqual(21)

    // Subsequent pass swap
    const [swap1, swap2] = oledSwapPromptLines(job, 1)
    expect(swap1).toBe('SWAP PEN 2/3')
    expect(swap2).toBe('Magenta 04 0.4mm')

    // Very long unicode pen name still fits 21 chars and preserves tip width
    const longJob = createMultiPassJob('Long', [
      {
        ...layers[0],
        pen: {
          ...layers[0].pen,
          name: 'Ultramarine · Extra Fine Brush',
          tipWidthMm: 0.8,
        },
      },
    ])
    const [l1, l2] = oledSwapPromptLines(longJob, 0, { swap: true })
    expect(l1).toBe('SWAP PEN 1/1')
    expect(l2.length).toBeLessThanOrEqual(21)
    expect(l2.endsWith(' 0.8mm')).toBe(true)
    expect(/^[\x20-\x7e]+$/.test(l2)).toBe(true)

    // Cross-kit pens include their kit name in both UI display names and OLED prompts
    const crossKitJob = createMultiPassJob('Cross kit', [
      {
        ...layers[0],
        pen: {
          id: 'sc2212829-orange',
          name: 'Orange',
          kitName: 'Sharpie Creative',
          color: '#ff9252',
          style: 'marker',
          tipWidthMm: 1.0,
          inkType: 'opaque',
          surface: 'paper',
        },
      },
      {
        ...layers[1],
        passIndex: 1,
        pen: {
          id: 's322-black',
          name: 'Black #9',
          kitName: 'Staedtler 322',
          color: '#181818',
          style: 'fine',
          tipWidthMm: 0.5,
          inkType: 'translucent',
          surface: 'paper',
        },
      },
    ])
    expect(passDisplayName(crossKitJob.layers[0])).toBe('Sharpie Creative · Orange')
    expect(passDisplayName(crossKitJob.layers[1])).toBe('Staedtler 322 · Black #9')
    expect(oledSwapPromptLines(crossKitJob, 0)).toEqual(['LOAD PEN 1/2', 'Sharpie Orange 1mm'])
    expect(oledSwapPromptLines(crossKitJob, 1)).toEqual(['SWAP PEN 2/2', 'S322 Black #9 0.5mm'])
  })
})
