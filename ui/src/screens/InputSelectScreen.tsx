import { useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'

interface Props {
  homed: boolean
  onSelectSvg: () => void
  onSelectRaster: () => void
  onHomeNow: () => Promise<void>
}

export function InputSelectScreen({ homed, onSelectSvg, onSelectRaster, onHomeNow }: Props) {
  const [busy, setBusy] = useState(false)

  async function handleHomeNow() {
    setBusy(true)
    try {
      await onHomeNow()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="What are you drawing?">
      <div className="space-y-3">
        <button
          onClick={onSelectSvg}
          className="w-full rounded-xl px-5 py-6 bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-cyan-500 transition-all text-center"
        >
          <p className="text-base font-semibold text-white">SVG File</p>
          <p className="text-sm text-gray-400 mt-1">Line art, vector drawings</p>
        </button>
        <button
          onClick={onSelectRaster}
          className="w-full rounded-xl px-5 py-6 bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-cyan-500 transition-all text-center"
        >
          <p className="text-base font-semibold text-white">Raster Image</p>
          <p className="text-sm text-gray-400 mt-1">Photos, grayscale images (PNG / JPG)</p>
        </button>
      </div>
      <div className="border-t border-gray-800 pt-5 space-y-3">
        {homed ? (
          <p className="text-sm text-center text-emerald-400">
            Homed. Mural goes straight to pen calibration after the upload.
          </p>
        ) : (
          <p className="text-sm text-center text-gray-400">
            Retract and home the belts now, then hang Mural and choose the image. Otherwise Mural homes after the upload.
          </p>
        )}
        <Button variant="secondary" onClick={handleHomeNow} disabled={busy}>
          {busy ? 'Working…' : homed ? 'Home again' : 'Retract and home now'}
        </Button>
      </div>
    </Card>
  )
}
