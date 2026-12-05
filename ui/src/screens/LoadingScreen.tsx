export function LoadingScreen() {
  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <div className="w-10 h-10 border-4 border-line border-t-marker rounded-full animate-spin" />
      <p className="text-sm text-muted">Connecting…</p>
    </div>
  )
}
