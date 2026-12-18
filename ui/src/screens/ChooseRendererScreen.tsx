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
    <Card title="Choose a drawing style" subtitle="You can switch styles again on the preview screen.">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
        {renderers.map((r) => (
          <button
            key={r.id}
            onClick={() => onChoose(r)}
            className="w-full h-full rounded-control px-5 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-left flex flex-col justify-start"
          >
            <p className="text-base font-semibold text-ink">{r.label}</p>
            {r.description && (
              <p className="text-sm text-muted mt-1 leading-relaxed">{r.description}</p>
            )}
          </button>
        ))}
      </div>
      <div>
        <Button variant="secondary" fullWidth={false} onClick={onBack} className="w-full sm:w-auto sm:min-w-[10rem]">
          Back
        </Button>
      </div>
    </Card>
  )
}
