import { describe, expect, it } from 'vitest'
import { buildLockedCopperplateParams } from './CopperplateOptimize'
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
