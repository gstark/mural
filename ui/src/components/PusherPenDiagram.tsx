export type PusherDiagramStage = 'prepare' | 'insert' | 'tighten' | 'up' | 'down'

interface Props {
  stage: PusherDiagramStage
}

// Side cross-section of the MKS DLC32 pusher-pen mechanism, wall on the left.
// Scale: 4 SVG units = 1 mm.
//   Wall face:        x = 48
//   Loading / Draw:   plate at x = 80  (8 mm = 32 units off the wall)
//   Up / Travel:      plate at x = 98  (12.5 mm = 50 units off the wall)
//   Pen tip (locked): 8 mm (32 units) past the plate -> 0 mm at Draw, 4.5 mm (18 units) clear at Up.
const WALL_X = 48
const CY = 104
const PLATE_W = 10
const TUBE_LEN = 118
const SCREW_OFFSET = 94
const TOE_LEN = 64

const ARIA_LABELS: Record<PusherDiagramStage, string> = {
  prepare: 'Side view: pen removed, thumb screw loosened, pusher toes holding Mural 8 mm off the wall.',
  insert: 'Side view: sliding the pen through the fixed tube until its tip gently touches the wall.',
  tighten: 'Side view: tightening the thumb screw while the pen tip rests against the wall at 8 mm depth.',
  up: 'Side view: pusher toes extended 12.5 mm, lifting the pen tip 4.5 mm clear of the wall.',
  down: 'Side view: pusher toes retracted flush inside the plate, pen tip resting on the wall to draw.',
}

function Arrow({
  x1,
  y1,
  x2,
  y2,
  color = 'rgb(var(--marker))',
  dashed = false,
}: {
  x1: number
  y1: number
  x2: number
  y2: number
  color?: string
  dashed?: boolean
}) {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const head = 7
  const a1 = angle - Math.PI / 6
  const a2 = angle + Math.PI / 6
  const hx1 = x2 - head * Math.cos(a1)
  const hy1 = y2 - head * Math.sin(a1)
  const hx2 = x2 - head * Math.cos(a2)
  const hy2 = y2 - head * Math.sin(a2)
  return (
    <g stroke={color} strokeWidth={2.2} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <line x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray={dashed ? '4 3' : undefined} />
      <polyline points={`${hx1},${hy1} ${x2},${y2} ${hx2},${hy2}`} />
    </g>
  )
}

function Dimension({
  x1,
  x2,
  y,
  label,
  color = 'rgb(var(--muted))',
  labelSide = 'right',
}: {
  x1: number
  x2: number
  y: number
  label: string
  color?: string
  labelSide?: 'right' | 'center' | 'above'
}) {
  const mid = (x1 + x2) / 2
  return (
    <g stroke={color} strokeWidth={1.5} fill={color}>
      <line x1={x1} y1={y} x2={x2} y2={y} />
      <line x1={x1} y1={y - 4} x2={x1} y2={y + 4} />
      <line x1={x2} y1={y - 4} x2={x2} y2={y + 4} />
      {labelSide === 'right' && (
        <text x={x2 + 6} y={y + 4} stroke="none" fontSize={11.5} fontWeight={600}>
          {label}
        </text>
      )}
      {labelSide === 'above' && (
        <text x={mid} y={y - 6} textAnchor="middle" stroke="none" fontSize={11.5} fontWeight={600}>
          {label}
        </text>
      )}
      {labelSide === 'center' && (
        <text x={mid} y={y + 15} textAnchor="middle" stroke="none" fontSize={11.5} fontWeight={600}>
          {label}
        </text>
      )}
    </g>
  )
}

export function PusherPenDiagram({ stage }: Props) {
  const plateX = stage === 'up' ? WALL_X + 50 : WALL_X + 32 // 98 for Up, 80 otherwise
  const toeTipX = stage === 'down' ? plateX : WALL_X // 80 (flush) for Down, 48 (touching wall) otherwise
  const screwLoose = stage === 'prepare' || stage === 'insert'
  const screwDy = screwLoose ? -10 : 0
  const screwHighlight = stage === 'tighten'

  let penTipX = WALL_X
  if (stage === 'prepare') penTipX = plateX + TUBE_LEN + 18
  else if (stage === 'up') penTipX = plateX - 32 // 8 mm past plate -> 4.5 mm clear of wall

  const screwX = plateX + SCREW_OFFSET
  const collarX = toeTipX + TOE_LEN
  const transition = 'transition-transform duration-300 ease-out motion-reduce:transition-none'

  return (
    <div className="rounded-control bg-wall border border-line/70 overflow-hidden">
      <svg
        viewBox="0 0 360 198"
        className="w-full h-auto block select-none"
        role="img"
        aria-label={ARIA_LABELS[stage]}
      >
        <defs>
          <pattern id="mural-wall-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="10" stroke="rgb(var(--line))" strokeWidth="1.5" opacity="0.6" />
          </pattern>
        </defs>

        {/* Wall on the left */}
        <rect x={0} y={0} width={WALL_X} height={198} fill="rgb(var(--well))" />
        <rect x={0} y={0} width={WALL_X} height={198} fill="url(#mural-wall-hatch)" />
        <line x1={WALL_X} y1={0} x2={WALL_X} y2={198} stroke="rgb(var(--nail))" strokeWidth={2.5} />
        <text x={24} y={187} textAnchor="middle" fontSize={10} fontWeight={600} fill="rgb(var(--muted))" letterSpacing="0.06em">
          WALL
        </text>

        {/* Subtle ink contact mark on the wall when drawing */}
        {stage === 'down' && (
          <line
            x1={WALL_X}
            y1={CY - 12}
            x2={WALL_X}
            y2={CY + 12}
            stroke="rgb(var(--marker))"
            strokeWidth={3.5}
            strokeLinecap="round"
          />
        )}

        {/* Pusher toes and sliding collar */}
        <g
          className={transition}
          style={{ transform: `translateX(${toeTipX - WALL_X}px)` }}
        >
          {/* Upper toe */}
          <rect
            x={WALL_X}
            y={50}
            width={TOE_LEN}
            height={12}
            rx={3}
            fill="rgb(var(--belt) / 0.25)"
            stroke="rgb(var(--belt))"
            strokeWidth={1.75}
          />
          {/* Lower toe */}
          <rect
            x={WALL_X}
            y={146}
            width={TOE_LEN}
            height={12}
            rx={3}
            fill="rgb(var(--belt) / 0.25)"
            stroke="rgb(var(--belt))"
            strokeWidth={1.75}
          />
          {/* Sliding collar bridge connecting upper & lower toes around the pen tube */}
          <rect
            x={WALL_X + TOE_LEN - 2}
            y={50}
            width={10}
            height={108}
            rx={3}
            fill="rgb(var(--belt) / 0.35)"
            stroke="rgb(var(--belt))"
            strokeWidth={1.75}
          />
        </g>

        {/* Mural bottom plate, fixed pen tube, and thumb screw */}
        <g
          className={transition}
          style={{ transform: `translateX(${plateX - (WALL_X + 32)}px)` }}
        >
          {/* Bottom plate split cleanly around the upper toe, pen bore, and lower toe */}
          <g fill="rgb(var(--nail) / 0.35)" stroke="rgb(var(--ink))" strokeWidth={1.75}>
            <rect x={WALL_X + 32} y={32} width={PLATE_W} height={17} rx={1.5} />
            <rect x={WALL_X + 32} y={63} width={PLATE_W} height={31} rx={1} />
            <rect x={WALL_X + 32} y={114} width={PLATE_W} height={31} rx={1} />
            <rect x={WALL_X + 32} y={159} width={PLATE_W} height={17} rx={1.5} />
          </g>

          {/* Hollow tube bore background */}
          <rect x={WALL_X + 32} y={94} width={TUBE_LEN} height={20} fill="rgb(var(--wall))" />

          {/* Fixed pen tube top & bottom walls */}
          <g fill="rgb(var(--plaster))" stroke="rgb(var(--ink))" strokeWidth={1.75}>
            <rect x={WALL_X + 32 + PLATE_W} y={86} width={TUBE_LEN - PLATE_W} height={8} rx={1.5} />
            <rect x={WALL_X + 32 + PLATE_W} y={114} width={TUBE_LEN - PLATE_W} height={8} rx={1.5} />
          </g>

          {/* Threaded screw boss on top of tube */}
          <rect
            x={WALL_X + 32 + SCREW_OFFSET - 7}
            y={79}
            width={14}
            height={7}
            rx={1.5}
            fill="rgb(var(--plaster))"
            stroke="rgb(var(--ink))"
            strokeWidth={1.5}
          />

          {/* Thumb screw */}
          <g
            className={transition}
            style={{ transform: `translateY(${screwDy}px)` }}
          >
            {/* Screw shaft */}
            <rect
              x={WALL_X + 32 + SCREW_OFFSET - 3}
              y={71}
              width={6}
              height={23}
              fill={screwHighlight ? 'rgb(var(--marker) / 0.3)' : 'rgb(var(--nail) / 0.5)'}
              stroke={screwHighlight ? 'rgb(var(--marker))' : 'rgb(var(--ink))'}
              strokeWidth={1.5}
            />
            {/* Knurled thumb head */}
            <rect
              x={WALL_X + 32 + SCREW_OFFSET - 12}
              y={60}
              width={24}
              height={11}
              rx={3}
              fill={screwHighlight ? 'rgb(var(--marker))' : 'rgb(var(--ink))'}
            />
            <g stroke={screwHighlight ? 'rgb(var(--marker-ink))' : 'rgb(var(--plaster))'} strokeWidth={1.2} opacity={0.75}>
              <line x1={WALL_X + 32 + SCREW_OFFSET - 6} y1={62.5} x2={WALL_X + 32 + SCREW_OFFSET - 6} y2={68.5} />
              <line x1={WALL_X + 32 + SCREW_OFFSET} y1={62.5} x2={WALL_X + 32 + SCREW_OFFSET} y2={68.5} />
              <line x1={WALL_X + 32 + SCREW_OFFSET + 6} y1={62.5} x2={WALL_X + 32 + SCREW_OFFSET + 6} y2={68.5} />
            </g>
          </g>
        </g>

        {/* Pen */}
        <g
          className={transition}
          style={{
            transform: `translateX(${penTipX - WALL_X}px)`,
            opacity: stage === 'prepare' ? 0.65 : 1,
          }}
        >
          {/* Nib */}
          <path
            d={`M ${WALL_X} ${CY - 2} L ${WALL_X + 6} ${CY - 3.5} L ${WALL_X + 6} ${CY + 3.5} L ${WALL_X} ${CY + 2} Z`}
            fill="rgb(var(--marker))"
          />
          {/* Taper cone */}
          <path
            d={`M ${WALL_X + 6} ${CY - 3.5} L ${WALL_X + 23} ${CY - 8.5} L ${WALL_X + 23} ${CY + 8.5} L ${WALL_X + 6} ${CY + 3.5} Z`}
            fill="rgb(var(--nail) / 0.4)"
            stroke="rgb(var(--ink))"
            strokeWidth={1.5}
            strokeLinejoin="round"
          />
          {/* Grip ring */}
          <rect
            x={WALL_X + 23}
            y={CY - 8.5}
            width={10}
            height={17}
            fill="rgb(var(--marker))"
          />
          {/* Barrel */}
          <rect
            x={WALL_X + 33}
            y={CY - 8.5}
            width={145}
            height={17}
            rx={2}
            fill="rgb(var(--plaster))"
            stroke="rgb(var(--ink))"
            strokeWidth={1.5}
          />
          {/* End cap */}
          <rect
            x={WALL_X + 178}
            y={CY - 9}
            width={15}
            height={18}
            rx={3}
            fill="rgb(var(--marker))"
          />
        </g>

        {/* Collar sleeve indicator drawn over the tube walls so it reads as wrapping the tube */}
        <g
          className={transition}
          style={{ transform: `translateX(${collarX - (WALL_X + TOE_LEN)}px)` }}
        >
          <rect
            x={WALL_X + TOE_LEN - 2}
            y={83}
            width={10}
            height={42}
            rx={2}
            fill="rgb(var(--belt) / 0.22)"
            stroke="rgb(var(--belt))"
            strokeWidth={1.5}
          />
        </g>

        {/* Stage-specific callouts & motion arrows */}
        {stage === 'prepare' && (
          <g>
            <Dimension x1={WALL_X} x2={plateX} y={20} label="8 mm load gap" color="rgb(var(--belt))" />
            <Arrow x1={screwX} y1={50} x2={screwX} y2={38} color="rgb(var(--muted))" />
            <text x={screwX + 14} y={46} fontSize={11} fontWeight={600} fill="rgb(var(--muted))">
              Loosen screw
            </text>
            <Arrow x1={212} y1={76} x2={256} y2={76} color="rgb(var(--muted))" dashed />
            <text x={212} y={138} fontSize={11} fontWeight={600} fill="rgb(var(--muted))">
              Remove pen
            </text>
            <text x={plateX + 16} y={187} fontSize={11} fontWeight={600} fill="rgb(var(--belt))">
              Toes hold plate 8 mm off wall
            </text>
          </g>
        )}

        {stage === 'insert' && (
          <g>
            <Dimension x1={WALL_X} x2={plateX} y={20} label="8 mm" color="rgb(var(--belt))" />
            {/* Contact highlight where nib kisses wall */}
            <circle cx={WALL_X} cy={CY} r={7} fill="none" stroke="rgb(var(--marker))" strokeWidth={2} />
            <circle cx={WALL_X} cy={CY} r={12} fill="none" stroke="rgb(var(--marker))" strokeWidth={1.25} opacity={0.45} />
            {/* Push-in arrow */}
            <Arrow x1={320} y1={CY} x2={258} y2={CY} color="rgb(var(--marker))" />
            <text x={289} y={CY - 12} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="rgb(var(--marker))">
              Slide in gently
            </text>
            <text x={plateX + 14} y={187} fontSize={11.5} fontWeight={600} fill="rgb(var(--marker))">
              Stop when tip touches wall
            </text>
          </g>
        )}

        {stage === 'tighten' && (
          <g>
            <Dimension x1={WALL_X} x2={plateX} y={20} label="8 mm depth set" color="rgb(var(--ok))" />
            <circle cx={WALL_X} cy={CY} r={5} fill="rgb(var(--ok) / 0.25)" stroke="rgb(var(--ok))" strokeWidth={1.75} />
            {/* Tighten screw arrow */}
            <Arrow x1={screwX} y1={34} x2={screwX} y2={54} color="rgb(var(--marker))" />
            <path
              d={`M ${screwX - 16} 47 A 18 8 0 0 1 ${screwX + 16} 47`}
              fill="none"
              stroke="rgb(var(--marker))"
              strokeWidth={1.75}
              strokeLinecap="round"
            />
            <text x={screwX + 22} y={46} fontSize={11.5} fontWeight={600} fill="rgb(var(--marker))">
              Tighten screw
            </text>
            <text x={plateX + 14} y={187} fontSize={11.5} fontWeight={600} fill="rgb(var(--ok))">
              Pen locked 8 mm past plate
            </text>
          </g>
        )}

        {stage === 'up' && (
          <g>
            <Dimension x1={WALL_X} x2={plateX} y={20} label="12.5 mm toes out" color="rgb(var(--belt))" />
            {/* Green air-gap callout between wall and pen tip */}
            <rect
              x={WALL_X + 1}
              y={CY - 13}
              width={penTipX - WALL_X - 2}
              height={26}
              rx={2}
              fill="rgb(var(--ok) / 0.16)"
            />
            <g stroke="rgb(var(--ok))" strokeWidth={1.5} fill="rgb(var(--ok))">
              <line x1={WALL_X} y1={124} x2={penTipX} y2={124} />
              <line x1={WALL_X} y1={120} x2={WALL_X} y2={128} />
              <line x1={penTipX} y1={120} x2={penTipX} y2={128} />
              <text x={WALL_X + 3} y={140} stroke="none" fontSize={10.5} fontWeight={700}>
                4.5 mm
              </text>
            </g>
            <text x={plateX + 14} y={187} fontSize={11.5} fontWeight={600} fill="rgb(var(--ok))">
              Up (Travel): tip clears wall by 4.5 mm
            </text>
          </g>
        )}

        {stage === 'down' && (
          <g>
            <Dimension x1={WALL_X} x2={plateX} y={20} label="Toes retracted" color="rgb(var(--muted))" />
            <circle cx={WALL_X} cy={CY} r={6} fill="rgb(var(--marker) / 0.25)" stroke="rgb(var(--marker))" strokeWidth={2} />
            {/* Retraction direction hint on collar */}
            <Arrow x1={plateX + 20} y1={42} x2={plateX + 52} y2={42} color="rgb(var(--belt))" />
            <text x={plateX + 14} y={187} fontSize={11.5} fontWeight={600} fill="rgb(var(--marker))">
              Down (Draw): pen tip rests on wall
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}
