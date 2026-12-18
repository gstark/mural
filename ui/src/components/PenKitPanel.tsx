import { useState, type ReactNode } from 'react'
import { Slider } from './Slider'
import {
  MAX_PEN_WIDTH_MM,
  MIN_PEN_WIDTH_MM,
  PEN_STYLE_OPTIONS,
  PEN_STYLE_PRESETS,
  PEN_WIDTH_STEP_MM,
  type InkType,
  type PenStyle,
} from '../penWidth'
import {
  PEN_KIT_PRESETS,
  QUICK_INK_SWATCHES,
  matchedPenKitPresets,
  normalizeKitPen,
  penKitOriginLabel,
  togglePenKitPreset,
  type KitPen,
  type PenKitConfig,
} from '../penKit'

const STYLE_SHORT_LABEL: Record<PenStyle, string> = {
  fine: 'Fine',
  ballpoint: 'Gel/Ball',
  marker: 'Marker',
  chisel: 'Chisel',
}

interface PenDraft {
  id: string | null
  name: string
  kitName?: string
  color: string
  style: PenStyle
  tipWidthMm: number
  minorWidthMm: number
  nibAngleDeg: number
  inkType: InkType
}

function emptyDraft(): PenDraft {
  return {
    id: null,
    name: 'Fine Blue 04',
    color: '#1e56c5',
    style: 'fine',
    tipWidthMm: 0.4,
    minorWidthMm: 1.0,
    nibAngleDeg: 35,
    inkType: 'translucent',
  }
}

function draftFromPen(pen: KitPen): PenDraft {
  return {
    id: pen.id,
    name: pen.name,
    kitName: penKitOriginLabel(pen),
    color: pen.color,
    style: pen.style,
    tipWidthMm: pen.tipWidthMm,
    minorWidthMm: pen.minorWidthMm ?? Math.min(pen.tipWidthMm, Math.max(0.3, Math.round(pen.tipWidthMm * 0.32 * 10) / 10)),
    nibAngleDeg: pen.nibAngleDeg ?? 35,
    inkType: pen.inkType,
  }
}

export function PenKitPanel({
  config,
  disabled = false,
  onChange,
}: {
  config: PenKitConfig
  disabled?: boolean
  onChange: (next: PenKitConfig) => void
}) {
  const [draft, setDraft] = useState<PenDraft | null>(null)

  const enabledCount = config.pens.filter((p) => p.enabled).length
  const activePresets = matchedPenKitPresets(config)
  const activePresetIds = new Set(activePresets.map((p) => p.id))

  function handleTogglePreset(presetId: string) {
    setDraft(null)
    onChange(togglePenKitPreset(config, presetId))
  }

  function togglePen(id: string) {
    const target = config.pens.find((p) => p.id === id)
    if (!target) return
    // Keep at least one enabled pen
    if (target.enabled && enabledCount <= 1) return
    onChange({
      ...config,
      pens: config.pens.map((p) => (p.id === id ? { ...p, enabled: !p.enabled } : p)),
    })
  }

  function deletePen(id: string) {
    if (config.pens.length <= 1) return
    const nextPens = config.pens.filter((p) => p.id !== id)
    if (!nextPens.some((p) => p.enabled) && nextPens.length > 0) {
      nextPens[0] = { ...nextPens[0], enabled: true }
    }
    if (draft?.id === id) setDraft(null)
    onChange({ ...config, presetId: undefined, pens: nextPens })
  }

  function saveDraft() {
    if (!draft) return
    const clean = normalizeKitPen(
      {
        id: draft.id ?? `pen-${Date.now().toString(36)}`,
        name: draft.name,
        kitName: draft.kitName,
        color: draft.color,
        style: draft.style,
        tipWidthMm: draft.tipWidthMm,
        minorWidthMm: draft.style === 'chisel' ? draft.minorWidthMm : undefined,
        nibAngleDeg: draft.style === 'chisel' ? draft.nibAngleDeg : undefined,
        inkType: draft.inkType,
        enabled: true,
      },
      `pen-${config.pens.length + 1}`,
    )
    const exists = draft.id !== null && config.pens.some((p) => p.id === draft.id)
    const nextPens = exists
      ? config.pens.map((p) => (p.id === draft.id ? { ...clean, enabled: p.enabled } : p))
      : [...config.pens, clean]
    setDraft(null)
    onChange({ ...config, presetId: exists ? config.presetId : undefined, pens: nextPens })
  }

  function handleDraftStyle(style: PenStyle) {
    if (!draft) return
    const presets = PEN_STYLE_PRESETS[style]
    const inRange = draft.tipWidthMm >= presets[0] && draft.tipWidthMm <= presets[presets.length - 1]
    const tipWidthMm = inRange ? draft.tipWidthMm : presets[Math.floor(presets.length / 2)]
    setDraft({
      ...draft,
      style,
      tipWidthMm,
      minorWidthMm: style === 'chisel' ? Math.min(tipWidthMm, Math.max(0.3, Math.round(tipWidthMm * 0.32 * 10) / 10)) : draft.minorWidthMm,
    })
  }

  return (
    <div className={`space-y-3 ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      {/* Preset kits (multi-select) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted">Starter pen kits</span>
          <span className="text-[11px] text-muted tabular-nums">
            {activePresets.length > 1
              ? `${activePresets.length} kits · ${enabledCount} of ${config.pens.length} available`
              : `${enabledCount} of ${config.pens.length} available`}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Starter pen kits">
          {PEN_KIT_PRESETS.map((preset) => {
            const active = activePresetIds.has(preset.id)
            const isOnlyActiveKit =
              active &&
              activePresets.length === 1 &&
              config.pens.length === preset.pens.length
            return (
              <button
                key={preset.id}
                type="button"
                title={
                  isOnlyActiveKit
                    ? `${preset.description} (select another kit before removing this one)`
                    : active
                      ? `Click to remove ${preset.shortLabel} pens`
                      : `Click to add ${preset.shortLabel} pens: ${preset.description}`
                }
                aria-pressed={active}
                onClick={() => handleTogglePreset(preset.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-control text-[11px] border transition-colors ${
                  active
                    ? 'border-marker bg-marker text-marker-ink font-semibold'
                    : 'border-line bg-well text-ink font-medium hover:border-marker'
                }`}
              >
                {active && <span aria-hidden="true">✓</span>}
                <span>{preset.label}</span>
              </button>
            )
          })}
        </div>
        <p className="text-[11px] text-muted">
          Select one or more kits to combine their pens.
        </p>
      </div>

      {/* Pen drawer list */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted">Available pens</span>
          <button
            type="button"
            onClick={() => setDraft(draft && draft.id === null ? null : emptyDraft())}
            className="text-xs font-medium text-marker hover:underline"
          >
            {draft && draft.id === null ? 'Cancel' : '+ Add pen'}
          </button>
        </div>

        <div className="space-y-1 max-h-52 lg:max-h-64 overflow-y-auto pr-0.5">
          {config.pens.map((pen) => {
            const isEditing = draft?.id === pen.id
            const kitOrigin = penKitOriginLabel(pen) ?? 'Custom'
            const tipLabel =
              pen.style === 'chisel' && pen.minorWidthMm !== undefined
                ? `${pen.tipWidthMm.toFixed(1)}×${pen.minorWidthMm.toFixed(1)}mm ${STYLE_SHORT_LABEL[pen.style]}`
                : `${pen.tipWidthMm.toFixed(1)}mm ${STYLE_SHORT_LABEL[pen.style]}`
            return (
              <div
                key={pen.id}
                className={`flex items-center gap-2 rounded-control border px-2 py-1.5 text-xs transition-colors ${
                  isEditing
                    ? 'border-marker bg-marker/10'
                    : pen.enabled
                      ? 'border-line bg-well/70'
                      : 'border-line/60 bg-well/30 opacity-60'
                }`}
              >
                <input
                  type="checkbox"
                  checked={pen.enabled}
                  disabled={pen.enabled && enabledCount <= 1}
                  aria-label={`Enable ${kitOrigin} ${pen.name}`}
                  onChange={() => togglePen(pen.id)}
                  className="w-3.5 h-3.5 rounded accent-marker shrink-0 cursor-pointer"
                />
                <span
                  className="w-4 h-4 rounded-full border border-ink/25 shrink-0"
                  style={{ backgroundColor: pen.color }}
                  title={pen.color}
                />
                <div className="min-w-0 flex-1 leading-tight">
                  <span className="font-medium text-ink truncate block">{pen.name}</span>
                  <span className="text-[11px] text-muted truncate block">{kitOrigin}</span>
                </div>
                <span className="text-xs text-muted tabular-nums whitespace-nowrap">{tipLabel}</span>
                {pen.inkType === 'opaque' && (
                  <span className="text-xs px-1.5 py-0.5 rounded bg-plaster border border-line text-muted">
                    Opaque
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setDraft(isEditing ? null : draftFromPen(pen))}
                  className="min-h-9 px-2 text-xs font-medium text-muted hover:text-ink"
                  aria-label={`Edit ${kitOrigin} ${pen.name}`}
                >
                  {isEditing ? 'Close' : 'Edit'}
                </button>
                <button
                  type="button"
                  disabled={config.pens.length <= 1}
                  onClick={() => deletePen(pen.id)}
                  className="min-h-9 min-w-9 flex items-center justify-center text-sm text-muted hover:text-caution disabled:opacity-30"
                  aria-label={`Remove ${kitOrigin} ${pen.name}`}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* Inline Add / Edit Pen form */}
      {draft && (
        <div className="rounded-control border border-marker/60 bg-well p-3 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-ink">{draft.id ? 'Edit pen' : 'Add pen to kit'}</span>
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="text-muted hover:text-ink"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-[auto_1fr] gap-2 items-center">
            <input
              type="color"
              aria-label="Pen ink color"
              value={draft.color}
              onChange={(e) => setDraft({ ...draft, color: e.target.value })}
              className="w-8 h-8 rounded cursor-pointer border border-line bg-plaster p-0.5"
            />
            <input
              type="text"
              aria-label="Pen name"
              placeholder="e.g. Micron 04 Cyan"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-full rounded-control border border-line bg-plaster px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-marker"
            />
          </div>

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick ink colors">
            {QUICK_INK_SWATCHES.map((sw) => {
              const active = draft.color.toLowerCase() === sw.color.toLowerCase()
              return (
                <button
                  key={sw.color}
                  type="button"
                  title={sw.name}
                  aria-label={sw.name}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      color: sw.color,
                      name: draft.id ? draft.name : `${sw.name} ${Math.round(draft.tipWidthMm * 10).toString().padStart(2, '0')}`,
                      inkType: sw.color === '#f5f5f5' ? 'opaque' : draft.inkType,
                    })
                  }
                  className={`w-5 h-5 rounded-full border transition-transform ${
                    active ? 'ring-2 ring-marker scale-110 border-white' : 'border-ink/25 hover:scale-105'
                  }`}
                  style={{ backgroundColor: sw.color }}
                />
              )
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1" role="group" aria-label="New pen tip style">
            {PEN_STYLE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={draft.style === opt.value}
                onClick={() => handleDraftStyle(opt.value)}
                className={`px-2 py-1 rounded-control text-[11px] font-medium border transition-colors ${
                  draft.style === opt.value
                    ? 'bg-marker border-marker text-marker-ink'
                    : 'bg-plaster border-line text-ink hover:border-marker'
                }`}
              >
                {STYLE_SHORT_LABEL[opt.value]}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 items-end">
            <div className="space-y-1">
              <label className="text-[11px] text-muted" htmlFor="draftPenWidth">
                {draft.style === 'chisel' ? 'Broad width (mm)' : 'Tip size (mm)'}
              </label>
              <input
                id="draftPenWidth"
                type="number"
                min={MIN_PEN_WIDTH_MM}
                max={MAX_PEN_WIDTH_MM}
                step={PEN_WIDTH_STEP_MM}
                value={draft.tipWidthMm}
                onChange={(e) => {
                  const v = parseFloat(e.target.value)
                  if (Number.isFinite(v)) setDraft({ ...draft, tipWidthMm: v })
                }}
                className="w-full rounded-control border border-line bg-plaster px-2 py-1 text-xs text-ink tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <span className="text-[11px] text-muted block">Ink layering</span>
              <div className="grid grid-cols-2 gap-1 rounded-control border border-line bg-plaster p-0.5">
                {([
                  { id: 'translucent', label: 'Dye' },
                  { id: 'opaque', label: 'Opaque' },
                ] as const).map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    aria-pressed={draft.inkType === it.id}
                    onClick={() => setDraft({ ...draft, inkType: it.id })}
                    className={`py-0.5 rounded-[4px] text-[11px] font-medium ${
                      draft.inkType === it.id ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {it.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
            {PEN_STYLE_PRESETS[draft.style].map((mm) => (
              <button
                key={mm}
                type="button"
                onClick={() => setDraft({ ...draft, tipWidthMm: mm })}
                className={`px-2 py-0.5 rounded-full text-[11px] border ${
                  Math.abs(draft.tipWidthMm - mm) < 0.01
                    ? 'bg-marker border-marker text-marker-ink'
                    : 'bg-plaster border-line text-ink hover:border-marker'
                }`}
              >
                {mm.toFixed(1)} mm
              </button>
            ))}
          </div>

          {draft.style === 'chisel' && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-muted" htmlFor="draftMinorW">Narrow (mm)</label>
                <input
                  id="draftMinorW"
                  type="number"
                  min={0.3}
                  max={draft.tipWidthMm}
                  step={0.1}
                  value={draft.minorWidthMm}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (Number.isFinite(v)) setDraft({ ...draft, minorWidthMm: v })
                  }}
                  className="w-full rounded-control border border-line bg-plaster px-2 py-1 text-xs text-ink tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-muted" htmlFor="draftNibAngle">Angle (°)</label>
                <input
                  id="draftNibAngle"
                  type="number"
                  min={-90}
                  max={90}
                  step={5}
                  value={draft.nibAngleDeg}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (Number.isFinite(v)) setDraft({ ...draft, nibAngleDeg: v })
                  }}
                  className="w-full rounded-control border border-line bg-plaster px-2 py-1 text-xs text-ink tabular-nums"
                />
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={saveDraft}
              className="px-3 py-1.5 rounded-control bg-marker text-marker-ink font-medium hover:opacity-90"
            >
              {draft.id ? 'Update pen' : 'Add to kit'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Distinct controls for how many pens/passes Copperplate Flow uses from the active kit. */
export function PenPassesPanel({
  config,
  disabled = false,
  onChange,
  colorSaturationAdornment,
}: {
  config: PenKitConfig
  disabled?: boolean
  onChange: (next: PenKitConfig) => void
  colorSaturationAdornment?: ReactNode
}) {
  const enabledCount = config.pens.filter((p) => p.enabled).length

  return (
    <div className={`space-y-3 ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">Pen selection</span>
        <div
          className="inline-flex rounded-control border border-line bg-well p-0.5 text-[11px]"
          role="group"
          aria-label="Pen selection mode"
        >
          {([
            { id: 'auto', label: 'Auto-pick best' },
            { id: 'all', label: 'Use all checked' },
          ] as const).map((m) => {
            const active = config.selectionMode === m.id
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={active}
                onClick={() => onChange({ ...config, selectionMode: m.id })}
                className={`px-2 py-0.5 rounded-[5px] font-medium transition-colors ${
                  active ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                }`}
              >
                {m.label}
              </button>
            )
          })}
        </div>
      </div>

      {config.selectionMode === 'auto' && (
        <Slider
          id="maxPenPasses"
          label="Max pens to use"
          min={1}
          max={Math.max(2, Math.min(8, enabledCount))}
          step={1}
          value={Math.min(config.maxPens, Math.max(1, enabledCount))}
          onChange={(v) => onChange({ ...config, maxPens: v })}
          commitOnRelease
          disabled={disabled}
        />
      )}

      <Slider
        id="colorSaturation"
        label="Color saturation"
        min={0.5}
        max={1.6}
        step={0.05}
        value={config.colorSaturation}
        onChange={(v) => onChange({ ...config, colorSaturation: v })}
        commitOnRelease
        disabled={disabled}
        labelAdornment={colorSaturationAdornment}
      />
    </div>
  )
}
