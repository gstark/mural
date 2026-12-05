import { useCallback, useEffect, useRef, useState } from 'react'
import {
  leftExtendDown,
  leftRetractDown,
  leftStop,
  rightExtendDown,
  rightRetractDown,
  rightStop,
  stopBeltsOnUnload,
  type MotorCommandOptions,
} from '../api'
import { DEFAULT_JOG_SPEED } from '../components/SpeedSelector'

export type JogDir = -1 | 0 | 1

// Firmware stops a continuous jog after 1500 ms without a refresh (JOG_TIMEOUT_MS in movement.h).
// Sending a keep-alive every 500 ms leaves room for one late or dropped WiFi packet.
export const JOG_KEEPALIVE_MS = 500
const JOG_KEEPALIVE_TIMEOUT_MS = 1000

type Side = 'left' | 'right'

function sendMotor(side: Side, dir: JogDir, speed: number, options?: MotorCommandOptions): Promise<void> {
  if (side === 'left') {
    if (dir < 0) return leftRetractDown(speed, options)
    if (dir > 0) return leftExtendDown(speed, options)
    return leftStop()
  }
  if (dir < 0) return rightRetractDown(speed, options)
  if (dir > 0) return rightExtendDown(speed, options)
  return rightStop()
}

/**
 * Runs continuous belt jogs and repeats the jog command as a keep-alive.
 * Turns a toggle off if the page hides, closes, becomes inactive, or loses contact with the board,
 * so a stopped motor does not start again on its own.
 */
export function useBeltJog(active = true) {
  const [leftDir, setLeftDirState] = useState<JogDir>(0)
  const [rightDir, setRightDirState] = useState<JogDir>(0)
  const [speed, setSpeedState] = useState(DEFAULT_JOG_SPEED)

  const dirRef = useRef<{ left: JogDir; right: JogDir }>({ left: 0, right: 0 })
  const speedRef = useRef(DEFAULT_JOG_SPEED)
  // Goes up whenever a motor changes direction, so an older failed request does nothing.
  const genRef = useRef({ left: 0, right: 0 })
  // Sequence numbers let a newer successful keep-alive override an older slow request that times out.
  const seqRef = useRef({ left: 0, right: 0 })
  const ackRef = useRef({ left: 0, right: 0 })

  const clearSideState = useCallback((side: Side) => {
    genRef.current[side]++
    dirRef.current[side] = 0
    if (side === 'left') setLeftDirState(0)
    else setRightDirState(0)
  }, [])

  const sendJog = useCallback(
    (side: Side, dir: JogDir, steps: number, keepAlive: boolean) => {
      const gen = genRef.current[side]
      const seq = ++seqRef.current[side]
      const options: MotorCommandOptions | undefined = keepAlive
        ? { silent: true, timeoutMs: JOG_KEEPALIVE_TIMEOUT_MS }
        : undefined
      sendMotor(side, dir, steps, options)
        .then(() => {
          if (genRef.current[side] === gen) {
            ackRef.current[side] = Math.max(ackRef.current[side], seq)
          }
        })
        .catch(() => {
          if (genRef.current[side] === gen && seq > ackRef.current[side]) {
            clearSideState(side)
          }
        })
    },
    [clearSideState],
  )

  const setSide = useCallback(
    (side: Side, dir: JogDir) => {
      genRef.current[side]++
      ackRef.current[side] = seqRef.current[side]
      dirRef.current[side] = dir
      if (side === 'left') setLeftDirState(dir)
      else setRightDirState(dir)
      if (dir === 0) {
        sendMotor(side, 0, speedRef.current).catch(() => {})
      } else {
        sendJog(side, dir, speedRef.current, false)
      }
    },
    [sendJog],
  )

  const setLeft = useCallback((dir: JogDir) => setSide('left', dir), [setSide])
  const setRight = useCallback((dir: JogDir) => setSide('right', dir), [setSide])

  // A running motor switches to the new speed at once.
  const setSpeed = useCallback(
    (steps: number) => {
      speedRef.current = steps
      setSpeedState(steps)
      if (dirRef.current.left !== 0) sendJog('left', dirRef.current.left, steps, false)
      if (dirRef.current.right !== 0) sendJog('right', dirRef.current.right, steps, false)
    },
    [sendJog],
  )

  const stopBoth = useCallback(async () => {
    clearSideState('left')
    clearSideState('right')
    await leftStop()
    await rightStop()
  }, [clearSideState])

  const running = active && (leftDir !== 0 || rightDir !== 0)
  useEffect(() => {
    if (!running) return
    const iv = setInterval(() => {
      if (document.hidden) return
      if (dirRef.current.left !== 0) sendJog('left', dirRef.current.left, speedRef.current, true)
      if (dirRef.current.right !== 0) sendJog('right', dirRef.current.right, speedRef.current, true)
    }, JOG_KEEPALIVE_MS)
    return () => clearInterval(iv)
  }, [running, sendJog])

  // Stop any running jog when the control closes or becomes inactive.
  useEffect(() => {
    if (active) return
    if (dirRef.current.left !== 0) {
      clearSideState('left')
      leftStop().catch(() => {})
    }
    if (dirRef.current.right !== 0) {
      clearSideState('right')
      rightStop().catch(() => {})
    }
  }, [active, clearSideState])

  // Stop running jogs when the page hides, unloads, or the component unmounts.
  useEffect(() => {
    function stopNow(useBeacon: boolean) {
      if (dirRef.current.left === 0 && dirRef.current.right === 0) return
      clearSideState('left')
      clearSideState('right')
      if (useBeacon) {
        stopBeltsOnUnload()
      } else {
        leftStop().catch(() => {})
        rightStop().catch(() => {})
      }
    }
    const onVisibility = () => {
      if (document.hidden) stopNow(false)
    }
    const onPageHide = () => stopNow(true)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      if (dirRef.current.left !== 0) leftStop().catch(() => {})
      if (dirRef.current.right !== 0) rightStop().catch(() => {})
    }
  }, [clearSideState])

  return { leftDir, rightDir, speed, setLeft, setRight, setSpeed, stopBoth }
}
