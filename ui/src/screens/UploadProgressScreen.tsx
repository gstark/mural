import { useEffect, useState } from 'react'
import { uploadCommands, downloadCommands } from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { ProgressBar } from '../components/ProgressBar'

interface Props {
  commands: string
  /** Optional pass label for multi-pen jobs (e.g. "Pass 2 of 4 · Magenta 04"). */
  passLabel?: string | null
  onDone: (state: BackendState) => void
  onError: (message: string) => void
}

export function UploadProgressScreen({ commands, passLabel = null, onDone, onError }: Props) {
  const [uploadPct, setUploadPct] = useState(0)
  const [verifyPct, setVerifyPct] = useState(0)
  const [phase, setPhase] = useState<'uploading' | 'verifying' | 'done'>('uploading')

  useEffect(() => {
    run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function run() {
    // Upload
    let state: BackendState
    try {
      const blob = new Blob([commands], { type: 'text/plain' })
      state = await uploadCommands(blob, setUploadPct)
      setUploadPct(100)
    } catch (err) {
      onError(`Upload to Mural failed: ${err}`)
      return
    }

    // Verify
    setPhase('verifying')
    try {
      const received = await downloadCommands(setVerifyPct)
      setVerifyPct(100)

      const receivedLines = received.split('\n')
      const sentLines = commands.split('\n')

      if (receivedLines.length !== sentLines.length) {
        onError('Data verification failed: length mismatch')
        return
      }
      for (let i = 0; i < receivedLines.length; i++) {
        if (receivedLines[i] !== sentLines[i]) {
          onError('Data verification failed: content mismatch')
          return
        }
      }
    } catch (err) {
      onError(`Failed to download commands from Mural: ${err}`)
      return
    }

    setPhase('done')
    setTimeout(() => onDone(state), 800)
  }

  return (
    <Card
      title={passLabel ? `Uploading ${passLabel}…` : 'Uploading…'}
      subtitle={passLabel ? 'Sending this pass to Mural and verifying every line.' : undefined}
    >
      <div className="space-y-4 py-2">
        <ProgressBar
          label="Upload"
          value={uploadPct}
          animated={phase === 'uploading'}
          color="indigo"
        />
        <ProgressBar
          label="Verification"
          value={verifyPct}
          animated={phase === 'verifying'}
          color="emerald"
        />
      </div>
      {phase === 'done' && (
        <p className="text-center text-sm text-ok">Upload complete</p>
      )}
    </Card>
  )
}
