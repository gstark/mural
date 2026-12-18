import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadCommands, downloadCommands } from '../api'
import type { BackendState } from '../types'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { ProgressBar } from '../components/ProgressBar'

interface Props {
  commands: string
  /** Optional pass label for multi-pen jobs (e.g. "Pass 2 of 4 (Magenta 04)"). */
  passLabel?: string | null
  onDone: (state: BackendState) => void
  onBack?: () => void
}

export function UploadProgressScreen({ commands, passLabel = null, onDone, onBack }: Props) {
  const [uploadPct, setUploadPct] = useState(0)
  const [verifyPct, setVerifyPct] = useState(0)
  const [phase, setPhase] = useState<'uploading' | 'verifying' | 'done' | 'error'>('uploading')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const runIdRef = useRef(0)

  const run = useCallback(async () => {
    const id = ++runIdRef.current
    setUploadPct(0)
    setVerifyPct(0)
    setErrorMessage(null)
    setPhase('uploading')

    // Upload
    let state: BackendState
    try {
      const blob = new Blob([commands], { type: 'text/plain' })
      state = await uploadCommands(blob, (pct) => {
        if (id === runIdRef.current) setUploadPct(pct)
      })
      if (id !== runIdRef.current) return
      setUploadPct(100)
    } catch (err) {
      if (id !== runIdRef.current) return
      setPhase('error')
      setErrorMessage(
        `Could not send the drawing to Mural (${err instanceof Error ? err.message : String(err)}). Check WiFi and try again.`,
      )
      return
    }

    // Verify
    setPhase('verifying')
    try {
      const received = await downloadCommands((pct) => {
        if (id === runIdRef.current) setVerifyPct(pct)
      })
      if (id !== runIdRef.current) return
      setVerifyPct(100)

      const receivedLines = received.split('\n')
      const sentLines = commands.split('\n')

      if (receivedLines.length !== sentLines.length) {
        setPhase('error')
        setErrorMessage('The file on Mural did not match what was sent (line count mismatch). Try sending it again.')
        return
      }
      for (let i = 0; i < receivedLines.length; i++) {
        if (receivedLines[i] !== sentLines[i]) {
          setPhase('error')
          setErrorMessage('The file on Mural did not match what was sent (content mismatch). Try sending it again.')
          return
        }
      }
    } catch (err) {
      if (id !== runIdRef.current) return
      setPhase('error')
      setErrorMessage(
        `Could not verify the uploaded drawing (${err instanceof Error ? err.message : String(err)}). Try again.`,
      )
      return
    }

    setPhase('done')
    setTimeout(() => {
      if (id === runIdRef.current) onDone(state)
    }, 600)
  }, [commands, onDone])

  useEffect(() => {
    void run()
    return () => {
      runIdRef.current++
    }
  }, [run])

  const overallPct =
    phase === 'done'
      ? 100
      : phase === 'verifying'
        ? Math.round(50 + verifyPct * 0.5)
        : Math.round(uploadPct * 0.5)

  const progressLabel =
    phase === 'uploading'
      ? 'Sending to Mural…'
      : phase === 'verifying'
        ? 'Checking uploaded commands…'
        : phase === 'done'
          ? 'Upload complete'
          : 'Upload interrupted'

  return (
    <Card
      title={passLabel ? `Sending ${passLabel}` : 'Sending to Mural'}
      subtitle={
        passLabel
          ? 'Sending this pass to Mural and verifying every line.'
          : 'Sending the drawing commands to Mural and verifying every line.'
      }
    >
      <div className="space-y-3 py-2">
        <ProgressBar
          label={progressLabel}
          value={overallPct}
          animated={phase === 'uploading' || phase === 'verifying'}
          color={phase === 'done' ? 'emerald' : 'indigo'}
        />
      </div>

      {phase === 'error' && errorMessage && (
        <div className="space-y-3">
          <p className="rounded-control border border-caution/40 bg-caution/10 px-3.5 py-2.5 text-sm text-caution" role="alert">
            {errorMessage}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Button onClick={() => void run()}>Retry upload</Button>
            {onBack && (
              <Button variant="secondary" onClick={onBack}>
                Back
              </Button>
            )}
          </div>
        </div>
      )}

      {phase === 'done' && (
        <p className="text-center text-sm text-ok" role="status">
          Upload verified
        </p>
      )}
    </Card>
  )
}
