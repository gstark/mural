import { describe, expect, it } from 'vitest'
import { buildLockedCopperplateParams } from './CopperplateOptimize'
import { assessOptimizerResult, estimateOptimizerProgress } from './OptimizerSummary'
import { defaultPenKitConfig } from '../penKit'

describe('buildLockedCopperplateParams', () => {
  it('returns empty object when no params are locked', () => {
    expect(buildLockedCopperplateParams({ densityScale: 1.2 }, new Set())).toEqual({})
    expect(buildLockedCopperplateParams({ densityScale: 1.2 }, undefined)).toEqual({})
  })

  it('extracts locked numeric, boolean, and penKit colorSaturation values', () => {
    const kit = { ...defaultPenKitConfig(), colorSaturation: 1.3 }
    const params = {
      densityScale: 1.1,
      flowSmoothness: 1.4,
      backgroundAngleDeg: 0,
      protectHighlights: false,
      plateBorder: true,
      unknownKey: 42,
    }
    const locked = buildLockedCopperplateParams(
      params,
      new Set(['densityScale', 'flowSmoothness', 'protectHighlights', 'plateBorder', 'colorSaturation', 'unknownKey']),
      kit,
    )
    expect(locked).toEqual({
      densityScale: 1.1,
      flowSmoothness: 1.4,
      protectHighlights: false,
      plateBorder: true,
      colorSaturation: 1.3,
    })
  })
})

describe('OptimizerSummary helpers', () => {
  it('maps optimizer stages to increasing progress percentages', () => {
    const start = estimateOptimizerProgress('Preparing image', 0, 'copperplate')
    const mid = estimateOptimizerProgress('Tuning edge detail', 10, 'copperplate')
    const end = estimateOptimizerProgress('Finalizing render', 24, 'copperplate')
    expect(start).toBeGreaterThan(0)
    expect(mid).toBeGreaterThan(start)
    expect(end).toBeGreaterThan(mid)
    expect(end).toBeLessThanOrEqual(98)

    const zzStart = estimateOptimizerProgress('Searching spacing', 2, 'zigzag')
    const zzEnd = estimateOptimizerProgress('Verifying top candidates', 18, 'zigzag')
    expect(zzEnd).toBeGreaterThan(zzStart)
  })

  it('produces clear quality verdicts for great, budget-constrained, and fair runs', () => {
    const great = assessOptimizerResult({
      score: { total: 0.11, toneFar: 0.08, ssim: 0.12, highlight: 0.04, maxDose: 1.2 },
      withinTimeLimit: true,
      withinByteLimit: true,
      summaryText: 'ok',
    })
    expect(great.tone).toBe('good')
    expect(great.label).toBe('Great match')

    const timeHit = assessOptimizerResult({
      score: { total: 0.12, toneFar: 0.08, ssim: 0.12, highlight: 0.04, maxDose: 1.2 },
      withinTimeLimit: false,
      withinByteLimit: true,
      summaryText: 'slow',
    })
    expect(timeHit.tone).toBe('warn')
    expect(timeHit.label).toBe('Time limit reached')

    const fair = assessOptimizerResult({
      score: { total: 0.31, toneFar: 0.28, ssim: 0.35, highlight: 0.2, maxDose: 1.8 },
      withinTimeLimit: true,
      withinByteLimit: true,
      summaryText: 'fair',
    })
    expect(fair.tone).toBe('warn')
    expect(fair.label).toBe('Fair match')
  })
})
