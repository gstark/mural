// The search of the Optimize button of the zig-zag renderer: the line spacing and the amplitude
// that print the image best within a time limit. A candidate is rendered, timed with the model of
// the firmware and scored against the image (worker/src/printScore.ts).

export interface Candidate {
  lineSpacing: number // [mm]
  amplitude: number // [mm]
}

export interface Evaluation extends Candidate {
  seconds: number
  /** 0 (the print looks like the image) to 1. */
  toneError: number
}

export interface SearchResult {
  best: Evaluation
  /** False when no candidate was fast enough. `best` is then the fastest one. */
  withinLimit: boolean
  /** The search saw a candidate with a lower tone error that is too slow: more time gives a better print. */
  limited: boolean
  evaluations: Evaluation[]
}

// The steps of the Spacing slider that the search tries.
export const SPACINGS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20]
// The amplitude as a part of the spacing. A thin pen needs a zig-zag that reaches into the next
// lines for a full black, and a wide pen is black at half the spacing.
const FIRST_RATIO = 0.75
const OTHER_RATIOS = [0.5, 1, 0.6]
const MIN_AMPLITUDE = 0.5
const MAX_AMPLITUDE = 10
const AMPLITUDE_STEP = 0.5

/** The amplitude for a spacing, on the 0.5 mm steps of the Amplitude slider. */
export function amplitudeFor(lineSpacing: number, ratio: number): number {
  return Math.min(MAX_AMPLITUDE, Math.max(MIN_AMPLITUDE, Math.round((lineSpacing * ratio) / AMPLITUDE_STEP) * AMPLITUDE_STEP))
}

/**
 * Finds the candidate with the lowest tone error that draws within `limitSec`.
 *
 * The ink on the wall sets the time: lines twice as far apart with zig-zags twice as tall draw
 * about as long. A tight limit thus calls for lower zig-zags, which print a lighter black.
 * 1. For a spacing, the amplitude is FIRST_RATIO of the spacing, or the tallest one that is fast
 *    enough. The time rises with the amplitude.
 * 2. From the start spacing, the search goes to coarser or to finer spacings while the tone error
 *    falls. A fine spacing prints a gray wall where the image is white, and the eye sees the
 *    lines of a coarse one.
 * 3. Other amplitudes at that spacing.
 * `evaluate` runs 8 to 20 times. `onStep` gets the count of evaluations and the best one so far.
 */
export async function searchZigZag(
  evaluate: (candidate: Candidate) => Promise<{ seconds: number; toneError: number }>,
  limitSec: number,
  startSpacing: number,
  onStep: (evaluations: number, best: Evaluation | null) => void = () => {},
): Promise<SearchResult> {
  const evaluations: Evaluation[] = []
  const fits = (e: Evaluation) => e.seconds <= limitSec
  const bestOf = (list: Evaluation[]) => list.reduce<Evaluation | null>((a, b) => (a === null || b.toneError < a.toneError ? b : a), null)
  const run = async (lineSpacing: number, amplitude: number): Promise<Evaluation> => {
    const known = evaluations.find((e) => e.lineSpacing === lineSpacing && e.amplitude === amplitude)
    if (known) return known
    const evaluation = { lineSpacing, amplitude, ...(await evaluate({ lineSpacing, amplitude })) }
    evaluations.push(evaluation)
    onStep(evaluations.length, bestOf(evaluations.filter(fits)))
    return evaluation
  }

  // 1. The amplitude for a spacing. Null when a line that is almost flat is too slow.
  const at = async (index: number): Promise<Evaluation | null> => {
    const spacing = SPACINGS[index]
    let high = await run(spacing, amplitudeFor(spacing, FIRST_RATIO))
    if (fits(high)) return high
    let low = await run(spacing, MIN_AMPLITUDE)
    if (!fits(low)) return null
    while (high.amplitude - low.amplitude > AMPLITUDE_STEP) {
      // The time is almost linear in the amplitude.
      const part = (limitSec - low.seconds) / (high.seconds - low.seconds)
      const guess = Math.floor((low.amplitude + part * (high.amplitude - low.amplitude)) / AMPLITUDE_STEP) * AMPLITUDE_STEP
      const middle = await run(spacing, Math.min(high.amplitude - AMPLITUDE_STEP, Math.max(low.amplitude + AMPLITUDE_STEP, guess)))
      if (fits(middle)) low = middle
      else high = middle
    }
    return low
  }

  // 2. The spacing.
  const last = SPACINGS.length - 1
  let index = SPACINGS.reduce((best, s, i) => (Math.abs(s - startSpacing) < Math.abs(SPACINGS[best] - startSpacing) ? i : best), 0)
  let current = await at(index)
  while (current === null && index < last) {
    // The time of flat lines falls as fast as the spacing rises: jump to the spacing that this predicts.
    const flat = evaluations.find((e) => e.lineSpacing === SPACINGS[index] && e.amplitude === MIN_AMPLITUDE)!
    const wanted = (SPACINGS[index] * flat.seconds) / limitSec
    index++
    while (index < last && SPACINGS[index] < wanted) index++
    current = await at(index)
  }
  if (current === null) {
    const fastest = evaluations.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    return { best: fastest, withinLimit: false, limited: true, evaluations }
  }
  const walk = async (direction: 1 | -1): Promise<boolean> => {
    let moved = false
    while (index + direction >= 0 && index + direction <= last) {
      const next = await at(index + direction)
      if (next === null || !(next.toneError < current!.toneError)) break
      index += direction
      current = next
      moved = true
    }
    return moved
  }
  if (!(await walk(1))) await walk(-1)

  // 3. Other amplitudes at this spacing. One that is taller than a slow one is slow too.
  const spacing = SPACINGS[index]
  for (const ratio of OTHER_RATIOS) {
    const amplitude = amplitudeFor(spacing, ratio)
    if (!evaluations.some((e) => e.lineSpacing === spacing && e.amplitude <= amplitude && !fits(e))) await run(spacing, amplitude)
  }
  const best = bestOf(evaluations.filter(fits))!
  const limited = evaluations.some((e) => !fits(e) && e.toneError < best.toneError)
  return { best, withinLimit: true, limited, evaluations }
}

/**
 * Black and white point for an image, in the units of the sliders (percent, steps of 5): the
 * lightness that 0.5 % of the opaque pixels are below, and the one that 0.5 % are above. The
 * print then uses its full range of tones.
 */
export function autoLevels(image: ImageData): { blackPoint: number; whitePoint: number } {
  const histogram = new Uint32Array(256)
  let count = 0
  // At most about 250000 samples.
  const stride = Math.max(1, Math.floor(Math.sqrt((image.width * image.height) / 250000)))
  for (let y = 0; y < image.height; y += stride) {
    for (let x = 0; x < image.width; x += stride) {
      const i = (y * image.width + x) * 4
      if (image.data[i + 3] === 0) continue
      histogram[Math.round(0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2])]++
      count++
    }
  }
  if (count === 0) return { blackPoint: 0, whitePoint: 100 }
  const tail = count * 0.005
  let low = 0
  for (let sum = histogram[0]; sum < tail && low < 255; sum += histogram[++low]);
  let high = 255
  for (let sum = histogram[255]; sum < tail && high > 0; sum += histogram[--high]);
  const blackPoint = Math.min(90, Math.floor(((low / 255) * 100) / 5) * 5)
  const whitePoint = Math.max(blackPoint + 10, Math.min(100, Math.ceil(((high / 255) * 100) / 5) * 5))
  return { blackPoint, whitePoint }
}
