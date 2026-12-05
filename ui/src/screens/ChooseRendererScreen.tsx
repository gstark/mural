import type { RendererDefinition } from '../renderers/index'
import { Card } from '../components/Card'
import { Button } from '../components/Button'

interface Props {
  renderers: RendererDefinition[]
  onChoose: (renderer: RendererDefinition) => void
  onBack: () => void
}

export function ChooseRendererScreen({ renderers, onChoose, onBack }: Props) {
  return (
    <Card title="Choose Render Type">
      <div className="space-y-3">
        {renderers.map((r) => (
          <button
            key={r.id}
            onClick={() => onChoose(r)}
            className="w-full rounded-control px-5 py-6 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center"
          >
            <p className="text-base font-semibold text-ink">{r.label}</p>
            {r.description && (
              <p className="text-sm text-muted mt-1">{r.description}</p>
            )}
          </button>
        ))}
      </div>
      <Button variant="secondary" onClick={onBack}>
        Back
      </Button>
    </Card>
  )
}
