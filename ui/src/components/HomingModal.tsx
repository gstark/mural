import { cancelHoming } from '../api'
import type { BackendState } from '../types'
import { RetractBeltsScreen } from '../screens/RetractBeltsScreen'
import { ExtendToHomeScreen } from '../screens/ExtendToHomeScreen'
import { Sheet } from './Sheet'
import { showAlert } from './AlertModal'

interface Props {
  /** A state with homingReturn: the board is at RetractBelts or ExtendToHome for the Home button. */
  state: BackendState
  onState: (state: BackendState) => void
}

// Homing from the Home button. The board runs its homing steps, and the page shows them here, over
// the step it goes back to. The board ends the homing at that step, so this closes by itself.
export function HomingModal({ state, onState }: Props) {
  async function cancel() {
    try {
      onState(await cancelHoming())
    } catch (err) {
      await showAlert(`Homing did not stop: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <Sheet title="Home Mural" onClose={cancel} closeLabel="Cancel homing" dismissOnBackdrop={false}>
      {state.phase === 'ExtendToHome' ? (
        <ExtendToHomeScreen state={state} onDone={onState} />
      ) : (
        <RetractBeltsScreen distance={state.topDistance ?? null} onDone={onState} />
      )}
      <p className="px-1 text-sm text-muted">
        Closing this dialog cancels homing. If a motor already moved, Mural will need homing again.
      </p>
    </Sheet>
  )
}
