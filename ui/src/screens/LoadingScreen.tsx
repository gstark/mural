import { Spinner } from '../components/Spinner'

export function LoadingScreen() {
  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <Spinner size="lg" />
      <p className="text-sm text-muted">Connecting…</p>
    </div>
  )
}
