import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { PaperSetupPanel } from '../components/PaperSetupPanel'
import type { PaperConfig } from '../paper'

interface Props {
  paper: PaperConfig | null
  onPaperChange: (paper: PaperConfig | null) => void
  /** Distance between the nails [mm] */
  topDistance: number | null
  safeXFraction?: number
  safeYFraction?: number
  onDone: () => void
}

// The board is already at the belts step: this screen only picks the surface, which the page keeps
// on the saved wall.
export function DrawingSurfaceScreen({ paper, onPaperChange, topDistance, safeXFraction, safeYFraction, onDone }: Props) {
  return (
    <Card title="Where will Mural draw?" subtitle="Draw on the whole wall, or on a sheet of paper taped to it.">
      <PaperSetupPanel
        paper={paper}
        onChange={onPaperChange}
        topDistance={topDistance}
        safeXFraction={safeXFraction}
        safeYFraction={safeYFraction}
      />
      <Button onClick={onDone}>Continue</Button>
    </Card>
  )
}
