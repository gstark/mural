import { useEffect, useState } from 'react'
import {
  setServo,
  penTo,
  estepsCalibration,
  setPulleyDiameter,
  getState,
} from '../api'
import { showAlert } from './AlertModal'
import type { PenPosition } from '../types'
import { useEscapeToClose } from './Sheet'
import { Button } from './Button'
import { SpeedSelector } from './SpeedSelector'
import { useBeltJog, type JogDir } from '../hooks/useBeltJog'

interface ToolsModalProps {
  isOpen: boolean
  onClose: () => void
}

function toJogDir(value: number): JogDir {
  if (value <= -1) return -1
  if (value >= 1) return 1
  return 0
}

export function ToolsModal({ isOpen, onClose }: ToolsModalProps) {
  useEscapeToClose(isOpen, onClose)
  const {
    leftDir: leftMotor,
    rightDir: rightMotor,
    speed,
    setLeft,
    setRight,
    setSpeed: handleSpeed,
  } = useBeltJog(isOpen)
  const [extendDistance, setExtendDistance] = useState(1000)
  const [pulleyDiameter, setPulleyDiameterInput] = useState('')
  const [pusherPen, setPusherPen] = useState(false)

  // Load the current pulley diameter whenever the modal is opened
  useEffect(() => {
    if (isOpen) {
      getState().then((s) => {
        if (s.pulleyDiameter !== undefined) setPulleyDiameterInput(String(s.pulleyDiameter))
        setPusherPen(Boolean(s.pusherPen))
      })
    }
  }, [isOpen])

  async function movePen(position: PenPosition) {
    try {
      await penTo(position)
    } catch (err) {
      await showAlert(`The pusher did not move: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function handlePulleyDiameterChange(value: string) {
    setPulleyDiameterInput(value)
    const parsed = Number(value)
    if (value.trim() === '' || isNaN(parsed) || parsed <= 0) return
    setPulleyDiameter(parsed)
  }

  function handleLeftMotor(v: number) {
    setLeft(toJogDir(v))
  }

  function handleRightMotor(v: number) {
    setRight(toJogDir(v))
  }

  async function handleEstepsCalibration() {
    if (isNaN(extendDistance) || extendDistance <= 0) {
      await showAlert('Please enter a valid distance in millimeters')
      return
    }
    estepsCalibration(extendDistance)
  }

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 bg-ink/40 flex items-center justify-center z-50 p-4 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Tools"
        className="max-h-[90dvh] overflow-y-auto bg-plaster border border-line rounded-panel shadow-2xl w-full max-w-sm sm:max-w-md lg:max-w-lg p-6 sm:p-8 space-y-5 sm:space-y-6"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base sm:text-lg font-semibold text-ink">Tools</h2>
          <button
            aria-label="Close"
            onClick={onClose}
            className="text-muted hover:text-ink transition-colors text-xl leading-none"
          >
            ✕
          </button>
        </div>

        <div className="space-y-1">
          <label className="text-sm text-muted">Motor speed</label>
          <SpeedSelector value={speed} onChange={handleSpeed} />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label className="text-sm text-muted">Left Motor</label>
            <span className="text-sm font-semibold text-ink tabular-nums">{leftMotor}</span>
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={1}
            value={leftMotor}
            onChange={(e) => handleLeftMotor(Number(e.target.value))}
            className="w-full accent-marker"
          />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label className="text-sm text-muted">Right Motor</label>
            <span className="text-sm font-semibold text-ink tabular-nums">{rightMotor}</span>
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={1}
            value={rightMotor}
            onChange={(e) => handleRightMotor(Number(e.target.value))}
            className="w-full accent-marker"
          />
        </div>

        {pusherPen ? (
          <div className="space-y-1">
            <label className="text-sm text-muted">Pen pusher</label>
            <div className="grid grid-cols-3 gap-2">
              <Button onClick={() => movePen('up')} variant="secondary">
                Up
              </Button>
              <Button onClick={() => movePen('insert')} variant="secondary">
                Insert pen
              </Button>
              <Button onClick={() => movePen('down')} variant="secondary">
                Down
              </Button>
            </div>
          </div>
        ) : (
          <Button onClick={() => setServo(90)} variant="secondary">
            Park Servo
          </Button>
        )}

        <div className="space-y-1">
          <div>
            <label className="text-sm text-muted">
              Pulley diameter
            </label>
            <p className="text-xs text-muted">for e-steps calibration</p>
          </div>
          <input
            type="number"
            step="any"
            value={pulleyDiameter}
            onChange={(e) => handlePulleyDiameterChange(e.target.value)}
            placeholder="e.g. 10.14926"
            className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 focus:outline-none focus:ring-2 focus:ring-marker placeholder:text-muted"
          />
        </div>

        <div className="space-y-1">
          <label className="text-sm text-muted">
            E-steps calibration distance (mm)
          </label>
          <input
            type="number"
            value={extendDistance}
            onChange={(e) => setExtendDistance(Number(e.target.value))}
            placeholder="e.g. 1000"
            className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 focus:outline-none focus:ring-2 focus:ring-marker placeholder:text-muted"
          />
        </div>

        <Button onClick={handleEstepsCalibration} variant="secondary">
          Extend
        </Button>

        <Button onClick={onClose} variant="primary">
          Close
        </Button>
      </div>
    </div>
  )
}
