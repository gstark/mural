import { Card } from '../components/Card'

export function DrawingBeganScreen() {
  return (
    <Card title="Mural is drawing">
      <p className="text-muted leading-relaxed max-w-[60ch]">
        Mural turns off its web page while it draws, so this page cannot follow the drawing. When the
        drawing is finished, reload this page. Mural then waits at its home position, ready for the next one.
      </p>
    </Card>
  )
}
