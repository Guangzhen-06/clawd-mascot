import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { IDLE_H, IDLE_LEN, IDLE_RECTS, IDLE_STARTS, IDLE_W } from './idleFrames'

const isHidden = atom({ plugin: 'clawd-mascot', key: 'isHidden' } as const, false)
const isCoding = atom({ plugin: 'clawd-mascot', key: 'isCoding' } as const, false)
const frame = atom({ plugin: 'clawd-mascot', key: 'frame' } as const, 0)
const limits = atom({ plugin: 'clawd-mascot', key: 'plan' } as const, {
  five: null as number | null,
  week: null as number | null,
  context: null as number | null,
  fiveResets: null as string | null,
  weekResets: null as string | null,
  isStale: false,
})
const isOpen = atom({ plugin: 'clawd-mascot', key: 'isOpen' } as const, false)
const isLeaving = atom({ plugin: 'clawd-mascot', key: 'isLeaving' } as const, false)
const isAwake = atom({ plugin: 'clawd-mascot', key: 'isAwake' } as const, false)
const detail = atom({ plugin: 'clawd-mascot', key: 'detail' } as const, null as ContextDetail | null)

// The expanded box has two pages: 0 = the task and its progress, 1 = plan usage and context.
const page = atom({ plugin: 'clawd-mascot', key: 'page' } as const, 1)
const steps = atom({ plugin: 'clawd-mascot', key: 'steps' } as const, [] as TaskStep[])
const running = atom({ plugin: 'clawd-mascot', key: 'running' } as const, null as string | null)

type ContextDetail = { total: number; max: number; rows: { name: string; tokens: number; kind: string }[] }
type TaskStep = { content: string; status: string }

// ---------------------------------------------------------------- geometry
// One canvas size for idle and coding, so the band never changes height.
const PX = 4
const W = 120
const H = 44
const COLS = 15 // pixel columns of the sprite grid
const ROWS = 10 // pixel rows: 3 of headroom, then the 7 of the mascot
const GX = (W - COLS * PX) / 2
const GY = H - ROWS * PX
const OY = GY + 3 * PX // top edge of the standing mascot
const CX = W / 2 // the mascot's middle
const IH = H
const TICK_MS = 90

const COLORS: Record<string, string> = {
  X: '#E8704F', // body
  D: '#C25A3F', // shaded side
  E: '#1b1b1b', // eye
  G: '#8d8d8d', // the grey rod
}
const BODY = COLORS.X ?? '#E8704F'

// Cheap deterministic noise in [0, 1), so every frame flickers differently.
const rnd = (n: number): number => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

const n1 = (v: number) => v.toFixed(1)

const rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  extra = '',
) =>
  `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" fill="${fill}" ${extra}/>`

// ------------------------------------------------------------------ poses
// Each pose is ROWS strings of COLS pixels: X body, D shade, E eye, w wink,
// G the grey rod, . empty. Copied from Claude Code's own idle animation.
type Pose = string[]

const pose = (rows: Record<number, string>): Pose =>
  Array.from({ length: ROWS }, (_, r) => (rows[r] ?? '').padEnd(COLS, '.').slice(0, COLS))

const FRONT = pose({
  3: '....XXXXXXX',
  4: '....XEXXXEX',
  5: '..XXXXXXXXXXX',
  6: '....XXXXXXX',
  7: '....XXXXXXX',
  8: '....X.X.X.X',
  9: '....X.X.X.X',
})
function drawPose(rows: Pose, dx = 0, dy = 0): string {
  let out = ''
  rows.forEach((row, r) => {
    for (let c = 0; c < COLS; c++) {
      const ch = row[c] ?? '.'
      if (ch === '.') continue
      const x = GX + c * PX + dx
      const y = GY + r * PX + dy
      if (ch === 'w') out += rect(x, y + PX * 0.35, PX, PX * 0.3, COLORS.E ?? '#000')
      else out += rect(x, y, PX, PX, COLORS[ch] ?? BODY)
    }
  })
  return out
}

const put = (cells: string[][], x: number, y: number, c: string) => {
  const row = cells[y]
  if (row) row[x] = c
}

// ------------------------------------------------------------ idle animation
// A recording of Claude Code's own idle animation, drawn once as one picture that
// animates itself (SMIL): every keyframe is a group shown for exactly its own
// time. Nothing is redrawn while idle, so it cannot flicker or lag.
const VF_MS = 1000 / 30
const REST_MS = 3000
const LOOP_S = (IDLE_LEN * VF_MS + REST_MS) / 1000
const IDLE_COLORS = ['', '#E8704F', '#C25A3F', '#8d8d8d', '#1b1b1b']

function keyframeShape(rects: number[]): string {
  const byColour: Record<number, string> = {}
  for (let i = 0; i + 4 < rects.length; i += 5) {
    const [x = 0, y = 0, w = 0, h = 0, c = 1] = rects.slice(i, i + 5)
    byColour[c] = (byColour[c] ?? '') + `M${x} ${y}h${w}v${h}h${-w}z`
  }
  return [1, 2, 3, 4]
    .map(c => (byColour[c] ? `<path d="${byColour[c]}" fill="${IDLE_COLORS[c]}"/>` : ''))
    .join('')
}

function idleSvg(): string {
  const ox = Math.round((W - IDLE_W) / 2)
  const oy = H - IDLE_H
  const total = LOOP_S * 1000
  const last = IDLE_STARTS.length - 1
  let groups = ''
  IDLE_STARTS.forEach((start, k) => {
    const t0 = (start * VF_MS) / total
    const t1 = k === last ? 1 : ((IDLE_STARTS[k + 1] ?? 0) * VF_MS) / total
    const shown = k === 0 ? 'visible' : 'hidden'
    // hidden before it, shown for its own time, hidden after (the last stays for the rest)
    const times =
      k === 0
        ? `0;${t1.toFixed(5)};1`
        : k === last
          ? `0;${t0.toFixed(5)};1`
          : `0;${t0.toFixed(5)};${t1.toFixed(5)};1`
    const values =
      k === 0
        ? 'visible;hidden;hidden'
        : k === last
          ? 'hidden;visible;visible'
          : 'hidden;visible;hidden;hidden'
    groups +=
      `<g visibility="${shown}"><animate attributeName="visibility" calcMode="discrete" values="${values}" keyTimes="${times}" dur="${LOOP_S.toFixed(3)}s" repeatCount="indefinite"/>` +
      `${keyframeShape(IDLE_RECTS[k] ?? [])}</g>`
  })
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="crispEdges">` +
    `<g transform="translate(${ox} ${oy})">${groups}</g></svg>`
  )
}

const IDLE_SVG = idleSvg()

// Coding: the hands type, the legs scuttle and the eyes blaze and scan.
// The typing body: hands up and down, legs scuttling (pose 0 or 1).
function codingBody(pose: number): string {
  const cells = FRONT.map(r => r.replace(/E/g, 'X').split(''))
  const leftUp = pose === 0
  put(cells, 2, 5, '.')
  put(cells, 12, 5, '.')
  put(cells, 2, leftUp ? 4 : 6, 'X')
  put(cells, 12, leftUp ? 6 : 4, 'X')
  cells[9] = '...............'.split('')
  for (const c of pose === 0 ? [4, 8] : [6, 10]) put(cells, c, 9, 'X')
  return drawPose(cells.map(r => r.join('')))
}

// The glowing eyes of frame f: scanning sideways, white on a strike.
function codingEyes(f: number, power: boolean): string {
  const look = [0, 1, 1, 0, -1, -1][Math.floor(f / 3) % 6] ?? 0
  const blink = !power && f % 14 === 13
  let out = ''
  for (const c of [5, 9]) {
    const x = GX + (c + look) * PX
    const y = GY + 4 * PX
    if (blink) {
      out += rect(x, y + PX * 0.6, PX, PX * 0.35, COLORS.E ?? '#000')
    } else {
      out += rect(x - 1, y - 1, PX + 2, PX + 2, '#ff2a44', 'opacity="0.55"')
      out += rect(x, y, PX, PX, power ? '#ffffff' : '#ffd6dc')
    }
  }
  return out
}

// ----------------------------------------------------------------- effects
// A forked lightning bolt from the top of the picture to the mascot's head.
function bolt(seed: number, x0: number, x1: number, y1: number): string {
  const n = 5
  const pts: [number, number][] = []
  for (let j = 0; j <= n; j++) {
    const t = j / n
    const wobble = j === 0 || j === n ? 0 : (rnd(seed + j * 3.1) - 0.5) * 12 * (1 - t * 0.35)
    pts.push([x0 + (x1 - x0) * t + wobble, t * y1])
  }
  const line = (p: [number, number][]) => p.map(([x, y]) => `${n1(x)},${n1(y)}`).join(' ')
  const branches: [number, number][][] = []
  for (const j of [2, 3]) {
    const p = pts[j]
    if (!p) continue
    const dir = rnd(seed + j * 9.7) > 0.5 ? 1 : -1
    const b: [number, number][] = [p]
    for (let k = 1; k <= 2; k++) {
      const prev = b[k - 1] ?? p
      b.push([prev[0] + dir * (3 + rnd(seed + j + k) * 5), prev[1] + 3 + rnd(seed + j * k) * 3])
    }
    branches.push(b)
  }
  const all = [pts, ...branches]
  const stroke = (color: string, width: number, opacity: number) =>
    all
      .map(
        p =>
          `<polyline points="${line(p)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linejoin="miter" stroke-linecap="round"/>`,
      )
      .join('')
  return stroke('#ff1744', 5, 0.4) + stroke('#ff7b8f', 2.4, 0.95) + stroke('#ffffff', 1, 1)
}

// Digital rain behind everything. Calm green while Claude works; when lightning
// strikes it glitches: the glyphs turn red, jump sideways and an ERROR flashes.
const GLYPHS = '01234567890ABCDEFZ:=+*#%$ｱｲｳｴｵｶｷｸｹｺｻｼｽ'
const RAIN_COLS = 17
const STEP = 7

function matrix(f: number, power: boolean): string {
  let out = ''
  for (let c = 0; c < RAIN_COLS; c++) {
    const speed = 0.9 + rnd(c * 5.3) * 1.4
    const length = 3 + Math.floor(rnd(c * 2.1) * 3)
    const span = H + length * STEP
    const head = (f * speed * 1.8 + rnd(c * 9.7) * span) % span
    const edge = 1 - (Math.abs(c + 0.5 - RAIN_COLS / 2) / (RAIN_COLS / 2)) * 0.55
    const glitchX = power && rnd(f * 3 + c) > 0.55 ? (rnd(f + c * 7) - 0.5) * 12 : 0
    for (let k = 0; k < length; k++) {
      const y = head - k * STEP
      if (y < -STEP || y > H + STEP) continue
      const ch = GLYPHS[Math.floor(rnd(c * 31 + k * 7 + Math.floor(f / 2)) * GLYPHS.length)] ?? '0'
      const fade = (1 - k / length) * edge
      const isHead = k === 0
      const fill = power ? (isHead ? '#ffd0d6' : '#ff2a44') : isHead ? '#d8ffe6' : '#19ff6a'
      const opacity = (isHead ? 1 : 0.9 * fade) * (power ? 1.3 : 1)
      out += `<text x="${n1(c * STEP + STEP / 2 + glitchX)}" y="${n1(y)}" font-family="monospace" font-size="7" text-anchor="middle" fill="${fill}" opacity="${Math.min(1, opacity).toFixed(2)}">${ch}</text>`
    }
  }
  if (power) {
    for (let i = 0; i < 3; i++) {
      const y = rnd(f * 11 + i) * H
      out += rect(0, y, W, 1 + rnd(f + i * 3), '#ff2a44', `opacity="${(0.25 + rnd(f * 2 + i) * 0.35).toFixed(2)}"`)
    }
  }
  return out
}

function errorBanner(f: number): string {
  const dx = (rnd(f * 17) - 0.5) * 5
  const common = `font-family="monospace" font-weight="bold" font-size="9" text-anchor="middle" x="${n1(CX + dx)}" y="10"`
  return (
    `<text ${common} fill="#00e0ff" opacity="0.55" transform="translate(-1 0)">ERROR</text>` +
    `<text ${common} fill="#ff2a44" opacity="0.95">ERROR</text>`
  )
}

// ------------------------------------------------------------- coding loop
// The coding scene as one picture that animates itself (SMIL), like the idle
// one: the rain scrolls by itself, the mascot's two typing poses alternate, and
// lightning, flash and ERROR show on their own frames. Nothing is redrawn while
// Claude works, so it cannot stutter or flicker.
const LOOP_N = 22
const LOOP_FRAME_S = 0.09
const CODE_LOOP_S = `${(LOOP_N * LOOP_FRAME_S).toFixed(2)}s`
// strike frames: which bolt (a: from above, b: from the side) and how bright the flash
const STRIKES: Record<number, { a?: number; b?: number; flash: number }> = {
  0: { a: 0, flash: 0.42 },
  1: { a: 0, flash: 0.12 },
  2: { a: 0, flash: 0.12 },
  7: { b: 1, flash: 0.3 },
  8: { b: 1, flash: 0.12 },
  13: { a: 2, flash: 0.42 },
  14: { a: 2, flash: 0.12 },
  15: { a: 2, flash: 0.12 },
}
const isPower = (k: number) => STRIKES[k] !== undefined
const loopTimes = Array.from({ length: LOOP_N }, (_, k) => (k / LOOP_N).toFixed(4)).join(';')

// A group shown only on the frames `on` picks.
function onFrames(on: (k: number) => boolean, body: string): string {
  const values = Array.from({ length: LOOP_N }, (_, k) => (on(k) ? 'visible' : 'hidden')).join(';')
  return (
    `<g visibility="${on(0) ? 'visible' : 'hidden'}">` +
    `<animate attributeName="visibility" calcMode="discrete" values="${values}" keyTimes="${loopTimes}" dur="${CODE_LOOP_S}" repeatCount="indefinite"/>` +
    body +
    `</g>`
  )
}

// A group nudged by a per-frame offset.
function shaken(offset: (k: number) => [number, number], body: string): string {
  const values = Array.from({ length: LOOP_N }, (_, k) => offset(k).map(n1).join(' ')).join(';')
  return (
    `<g><animateTransform attributeName="transform" type="translate" calcMode="discrete" values="${values}" keyTimes="${loopTimes}" dur="${CODE_LOOP_S}" repeatCount="indefinite"/>` +
    body +
    `</g>`
  )
}

// One layer of rain: every column falls on its own, forever.
function rainLayer(red: boolean): string {
  let out = ''
  for (let c = 0; c < RAIN_COLS; c++) {
    const speed = 0.9 + rnd(c * 5.3) * 1.4
    const length = 3 + Math.floor(rnd(c * 2.1) * 3)
    const span = H + length * STEP + STEP
    const dur = (span / (speed * 1.8)) * LOOP_FRAME_S
    const edge = 1 - (Math.abs(c + 0.5 - RAIN_COLS / 2) / (RAIN_COLS / 2)) * 0.55
    let glyphs = ''
    for (let k = 0; k < length; k++) {
      const ch = GLYPHS[Math.floor(rnd(c * 31 + k * 7) * GLYPHS.length)] ?? '0'
      const isHead = k === 0
      const fill = red ? (isHead ? '#ffd0d6' : '#ff2a44') : isHead ? '#d8ffe6' : '#19ff6a'
      const opacity = Math.min(1, (isHead ? 1 : 0.9 * (1 - k / length) * edge) * (red ? 1.3 : 1))
      glyphs += `<text x="${n1(c * STEP + STEP / 2)}" y="${-k * STEP}" font-family="monospace" font-size="7" text-anchor="middle" fill="${fill}" opacity="${opacity.toFixed(2)}">${ch}</text>`
    }
    out +=
      `<g><animateTransform attributeName="transform" type="translate" values="0 ${-STEP};0 ${span - STEP}" dur="${dur.toFixed(2)}s" begin="-${(rnd(c * 9.7) * dur).toFixed(2)}s" repeatCount="indefinite"/>` +
      glyphs +
      `</g>`
  }
  return out
}

function codingLoopSvg(): string {
  const defs =
    `<defs><radialGradient id="fl"><stop offset="0" stop-color="#ffe0e5" stop-opacity="0.9"/><stop offset="0.5" stop-color="#ff6b82" stop-opacity="0.35"/><stop offset="1" stop-color="#ff6b82" stop-opacity="0"/></radialGradient></defs>`
  // rain: green, turning red and jittering sideways while lightning strikes
  const rain =
    onFrames(k => !isPower(k), rainLayer(false)) +
    onFrames(isPower, shaken(k => [isPower(k) ? (rnd(k * 3) - 0.5) * 8 : 0, 0], rainLayer(true)))
  // flash, bolts and tearing scanlines on the strike frames
  let strikes = ''
  let banners = ''
  for (const [key, st] of Object.entries(STRIKES)) {
    const k = Number(key)
    let fx = `<ellipse cx="${CX}" cy="${OY + 6}" rx="${W / 2}" ry="${H * 0.7}" fill="url(#fl)" opacity="${Math.min(1, st.flash * 2).toFixed(2)}"/>`
    if (st.a !== undefined) fx += bolt(k * 7 + 1, CX - 22 + ((st.a * 19) % 44), CX + (rnd(k) - 0.5) * 10, OY + 2)
    if (st.b !== undefined) fx += bolt(k * 5 + 2, CX + (st.b % 2 ? 26 : -26), CX + (rnd(k + 9) - 0.5) * 12, OY + 2)
    for (let i = 0; i < 3; i++) {
      fx += rect(0, rnd(k * 11 + i) * H, W, 1 + rnd(k + i * 3), '#ff2a44', `opacity="${(0.25 + rnd(k * 2 + i) * 0.35).toFixed(2)}"`)
    }
    strikes += onFrames(j => j === k, fx)
    banners += onFrames(j => j === k, errorBanner(k))
  }
  // the mascot: two typing poses alternating, eyes per frame, a shake on strikes
  const bodies = [0, 1].map(v => onFrames(k => k % 2 === v, codingBody(v))).join('')
  let eyes = ''
  for (let k = 0; k < LOOP_N; k++) eyes += onFrames(j => j === k, codingEyes(k, isPower(k)))
  const sprite = shaken(
    k => [isPower(k) ? (rnd(k * 3) - 0.5) * 3 : 0, k % 2 === 0 ? 0 : -1],
    `<g shape-rendering="crispEdges">${bodies}${eyes}</g>`,
  )
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">` +
    defs + rain + strikes + sprite + banners +
    `</svg>`
  )
}

// ------------------------------------------------------------------- usage
type Usage = { label: string; percent: number }
type Limits = {
  five: number | null
  week: number | null
  context: number | null
  fiveResets: string | null
  weekResets: string | null
  isStale: boolean
}

// The figures the bars show: the 5-hour and weekly plan windows the account
// reports, and how full the context window is (shown when there is no 5-hour one).
function limitsOf(u: {
  context: { percent?: number }
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
}): Limits {
  const five = u.rateLimits.find(l => l.kind === 'five_hour')
  const week = u.rateLimits.find(l => l.kind === 'seven_day')
  return {
    five: five?.percentUsed ?? null,
    week: week?.percentUsed ?? null,
    context: u.context.percent ?? null,
    fiveResets: five?.resetsAt ?? null,
    weekResets: week?.resetsAt ?? null,
    isStale: false,
  }
}

// A fresh session has no plan reading until Claude's first reply: show the last
// one seen (kept in the mod's store), unless its window has reset since.
function remembered(saved: unknown, now: number, context: number | null): Limits | null {
  if (!saved || typeof saved !== 'object') return null
  const v = saved as Partial<Limits>
  const live = (pct: unknown, resets: unknown) =>
    typeof pct === 'number' && (typeof resets !== 'string' || Date.parse(resets) > now)
  const fiveOk = live(v.five, v.fiveResets)
  const weekOk = live(v.week, v.weekResets)
  if (!fiveOk && !weekOk) return null
  return {
    five: fiveOk ? (v.five as number) : null,
    week: weekOk ? (v.week as number) : null,
    context,
    fiveResets: fiveOk && typeof v.fiveResets === 'string' ? v.fiveResets : null,
    weekResets: weekOk && typeof v.weekResets === 'string' ? v.weekResets : null,
    isStale: true,
  }
}

function detailOf(b: {
  categories: { name: string; tokens: number; kind: string }[]
  totalTokens: number
  rawMaxTokens: number
}): ContextDetail {
  return {
    total: b.totalTokens,
    max: b.rawMaxTokens,
    rows: b.categories
      .filter(c => c.kind !== 'deferred' && c.tokens > 0)
      .map(c => ({ name: c.name, tokens: c.tokens, kind: c.kind })),
  }
}

// ------------------------------------------------------------ sleeping mascot
// Hidden, the mascot naps where the door was: eyes shut, breathing slowly, Z's
// floating up. With the pointer on it, it wakes, eyes open and blinking; a
// click brings it back. Both pictures animate themselves (SMIL).
const SLEEP_W = 80
const SLEEP_CELLS_W = 11 // its click layer, in text cells (about 7-8px each)
const SLEEP_ROWS = ['..XXXXXXX..', '..XXXXXXX..', 'XXXXXXXXXXX', '..XXXXXXX..', '..XXXXXXX..', '..X.X.X.X..', '..X.X.X.X..']

function sleepSvg(awake: boolean): string {
  const px = 4 // the same pixel size as the mascot itself
  const x0 = 2
  const y0 = IH - 7 * px - 2 // feet on the band's floor
  const body = pixels(SLEEP_ROWS, px, x0, y0, { X: BODY })
  const eyeAt = (c: number) => [x0 + c * px, y0 + 1 * px] as const
  let eyes = ''
  for (const c of [3, 7]) {
    const [ex, ey] = eyeAt(c)
    eyes += awake
      ? // open, blinking now and then
        `<rect x="${ex}" y="${ey}" width="${px}" height="${px}" fill="#1b1b1b">` +
        `<animate attributeName="height" calcMode="discrete" values="${px};1;${px}" keyTimes="0;0.9;0.95" dur="2.2s" repeatCount="indefinite"/>` +
        `<animate attributeName="y" calcMode="discrete" values="${ey};${ey + 1};${ey}" keyTimes="0;0.9;0.95" dur="2.2s" repeatCount="indefinite"/></rect>`
      : // shut: a little cup, ends up
        `<rect x="${ex - 1}" y="${ey + 1}" width="1" height="2" fill="#1b1b1b"/>` +
        `<rect x="${ex - 1}" y="${ey + 2}" width="${px + 2}" height="1" fill="#1b1b1b"/>` +
        `<rect x="${ex + px}" y="${ey + 1}" width="1" height="2" fill="#1b1b1b"/>`
  }
  // breathing while asleep; a little start when it wakes
  const motion = awake
    ? `<animateTransform attributeName="transform" type="translate" values="0 0;0 -2;0 0" dur="0.3s" fill="freeze"/>`
    : `<animateTransform attributeName="transform" type="translate" values="0 0;0 0.6;0 0" dur="3s" repeatCount="indefinite"/>`
  // three grey pixel Z's drifting up and fading, one after another
  let zs = ''
  if (!awake) {
    const Z = ['XXXXX', '...X.', '..X..', '.X...', 'XXXXX']
    ;[0, 1, 2].forEach(i => {
      const zx = x0 + 11 * px + 1 + i * 10
      const zy = y0 - 6 - i * 6
      zs +=
        `<g opacity="0">${pixels(Z, 2, zx, zy, { X: '#8d8d8d' })}` +
        `<animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.2;0.7;1" dur="2.4s" begin="${(i * 0.8).toFixed(1)}s" repeatCount="indefinite"/>` +
        `<animateTransform attributeName="transform" type="translate" values="0 2;0 -4" dur="2.4s" begin="${(i * 0.8).toFixed(1)}s" repeatCount="indefinite"/></g>`
    })
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLEEP_W} ${IH}" width="${SLEEP_W}" height="${IH}" shape-rendering="crispEdges">` +
    `<g>${motion}${body}${eyes}</g>` +
    zs +
    `</svg>`
  )
}

const SLEEP_SVG = sleepSvg(false)
const AWAKE_SVG = sleepSvg(true)

// ------------------------------------------------------------ pixel buttons
// The buttons are pixel art too, clicked through an invisible Client layer.
const ICON = '#d6d4cc'
const ICON_DARK = '#5f5e5a'
const BTN_W = 44 // square, the whole square clicks
// The click layer is sized in text cells (about 7-8px wide, 16-20px tall in the
// app), set outright: a size taken from the picture can collapse to a sliver.
// These cover the 44px square with a little to spare.
const BTN_CELLS_W = 6
const BTN_CELLS_H = 3
const BTN_H = IH

function pixels(rows: string[], px: number, x0: number, y0: number, colours: Record<string, string>): string {
  let out = ''
  rows.forEach((row, y) =>
    row.split('').forEach((c, x) => {
      const fill = colours[c]
      if (fill) out += `<rect x="${x0 + x * px}" y="${y0 + y * px}" width="${px}" height="${px}" fill="${fill}"/>`
    }),
  )
  return out
}

// Expand: a pixel peak, pointing down while the box is open.
function chevronSvg(isDown: boolean): string {
  const up = ['..X..', '.X.X.', 'X...X']
  const rows = isDown ? [...up].reverse() : up
  const px = 4
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BTN_W} ${BTN_H}" width="${BTN_W}" height="${BTN_H}" shape-rendering="crispEdges">` +
    pixels(rows, px, Math.round((BTN_W - 5 * px) / 2), Math.round((BTN_H - 3 * px) / 2), { X: ICON }) +
    `</svg>`
  )
}

// Hide: a pixel door, a little ajar (its thick dark edge), with a knob.
const DOOR = [
  'LLLLLLLLLDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'L.....K.LDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'L.......LDD',
  'LLLLLLLLLD.',
]
const DOOR_OPEN = DOOR.map(row => row.slice(0, 9).replace(/\./g, 'I').replace('K', 'I') + row.slice(9).replace(/D/g, '.'))

function doorSvg(): string {
  const px = 2
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BTN_W} ${BTN_H}" width="${BTN_W}" height="${BTN_H}" shape-rendering="crispEdges">` +
    pixels(DOOR, px, Math.round((BTN_W - 11 * px) / 2), Math.round((BTN_H - 13 * px) / 2), { L: ICON, D: ICON_DARK, K: ICON }) +
    `</svg>`
  )
}

// The mascot walking out: it strolls up to the door, the door opens, it steps
// through into the dark and the door closes behind it. Plays once (SMIL).
const LEAVE_W = 120
const LEAVE_MS = 1900

function leavingSvg(): string {
  const px = 3
  const doorX = LEAVE_W - 11 * 2 - 4
  const doorY = (IH - 13 * 2) / 2
  const insideRight = doorX + 8 * 2 // the doorway's inner right edge: the mascot vanishes past it
  const walkerY = doorY + 13 * 2 - 7 * px
  const step = (legs: string) =>
    pixels(['....XXXXXXX', '....XEXXXEX', '..XXXXXXXXXXX', '....XXXXXXX', '....XXXXXXX', legs, legs], px, 0, 0, { X: BODY, E: '#1b1b1b' })
  const legsA = '....X.X.X.X'
  const legsB = '.....X.X.X.X'
  const s = (ms: number) => `${(ms / 1000).toFixed(2)}s`
  const doorClosed = pixels(DOOR, 2, doorX, doorY, { L: ICON, D: ICON_DARK, K: ICON })
  // the open door in two layers: its dark inside behind the mascot, its frame in front
  const doorDark = pixels(DOOR_OPEN, 2, doorX, doorY, { I: '#0d0d0c' })
  const doorFrame = pixels(DOOR_OPEN, 2, doorX, doorY, { L: ICON })
  const vis = (on: number, off: number) =>
    `<set attributeName="visibility" to="visible" begin="${s(on)}" fill="freeze"/>` +
    (off < LEAVE_MS ? `<set attributeName="visibility" to="hidden" begin="${s(off)}" fill="freeze"/>` : '')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${LEAVE_W} ${IH}" width="${LEAVE_W}" height="${IH}" shape-rendering="crispEdges">` +
    `<defs><clipPath id="doorway"><rect x="0" y="0" width="${insideRight}" height="${IH}"/></clipPath></defs>` +
    // behind: the dark doorway, once the door has opened
    `<g visibility="hidden">${doorDark}${vis(250, LEAVE_MS - 350)}</g>` +
    // the walker, cut off at the doorway's inner edge so it steps inside, not over the door
    `<g clip-path="url(#doorway)"><g transform="translate(-34 ${walkerY})">` +
    `<animateTransform attributeName="transform" type="translate" values="-34 ${walkerY};${doorX - 10} ${walkerY};${doorX + 22} ${walkerY}" keyTimes="0;0.62;1" dur="${s(LEAVE_MS - 400)}" fill="freeze"/>` +
    `<g>${step(legsA)}<animate attributeName="visibility" values="visible;hidden" dur="0.24s" calcMode="discrete" repeatCount="indefinite"/></g>` +
    `<g visibility="hidden">${step(legsB)}<animate attributeName="visibility" values="hidden;visible" dur="0.24s" calcMode="discrete" repeatCount="indefinite"/></g>` +
    `</g></g>` +
    // in front: the door frame while open, then the closed door over everything
    `<g visibility="hidden">${doorFrame}${vis(250, LEAVE_MS - 350)}</g>` +
    `<g>${doorClosed}<set attributeName="visibility" to="hidden" begin="0.25s" fill="freeze"/><set attributeName="visibility" to="visible" begin="${s(LEAVE_MS - 350)}" fill="freeze"/></g>` +
    `</svg>`
  )
}

const LEAVING_SVG = leavingSvg()
const BLANK_MASCOT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"></svg>`

// ------------------------------------------------------------- expanded box
const PANEL_H = 150 // short enough that the panels and the usual row fit the band
const PLAN_W = 262
const CTX_W = 340
const SLICE = ['#4f8ef7', '#f2783a', '#14b88a', '#e8b221', '#ec4d9a', '#9b6cf2', '#3fc1d6', '#c7d34a']

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function fmtTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(Math.round(n))
}

function resetsIn(iso: string | null, now: number): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - now
  if (!(ms > 0)) return 'resets soon'
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  if (h >= 24) return `resets in ${Math.floor(h / 24)}d ${h % 24}h`
  return `resets in ${h}h ${m}m`
}

// The 5-hour and weekly windows: a big percentage, a bar and when it resets.
function planPanel(lim: Limits, now: number): string {
  const block = (y: number, label: string, pct: number | null, resets: string | null) => {
    if (pct === null) {
      return (
        `<text x="16" y="${y}" font-family="monospace" font-size="11" fill="#a8a6a0">${label}</text>` +
        `<text x="16" y="${y + 20}" font-family="monospace" font-size="11" fill="#6e6c66">no reading yet</text>`
      )
    }
    const p = Math.max(0, Math.min(100, pct))
    const bw = PLAN_W - 32
    const fw = p > 0 ? Math.max(6, (bw * p) / 100) : 0
    const hot = p >= 85
    return (
      `<text x="16" y="${y}" font-family="monospace" font-size="11" fill="#a8a6a0">${label}</text>` +
      `<text x="${PLAN_W - 16}" y="${y + 2}" text-anchor="end" font-family="monospace" font-size="17" font-weight="bold" fill="${hot ? '#ff8a24' : '#f0efe9'}">${Math.round(p)}%</text>` +
      `<rect x="16" y="${y + 10}" width="${bw}" height="7" rx="3.5" fill="#333331" stroke="#4a4a47" stroke-width="0.8"/>` +
      (fw > 0 ? `<rect x="16" y="${y + 10}" width="${n1(fw)}" height="7" rx="3.5" fill="url(#pf${hot ? 'h' : 'n'})"/>` : '') +
      `<text x="16" y="${y + 31}" font-family="monospace" font-size="10" fill="#7d7b75">${resetsIn(resets, now)}</text>`
    )
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PLAN_W} ${PANEL_H}" width="${PLAN_W}" height="${PANEL_H}">` +
    `<defs><linearGradient id="pfn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d97757"/><stop offset="1" stop-color="#ff9d6a"/></linearGradient>` +
    `<linearGradient id="pfh" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#e8590c"/><stop offset="1" stop-color="#ff8a24"/></linearGradient></defs>` +
    `<rect x="0.5" y="0.5" width="${PLAN_W - 1}" height="${PANEL_H - 1}" rx="0" fill="#262624" stroke="#3a3a37"/>` +
    `<text x="16" y="22" font-family="sans-serif" font-size="13" font-weight="bold" fill="#f0efe9">Plan usage</text>` +
    (lim.isStale ? `<text x="${PLAN_W - 16}" y="22" text-anchor="end" font-family="monospace" font-size="10" fill="#6e6c66">last seen</text>` : '') +
    block(50, '5-hour window', lim.five, lim.fiveResets) +
    block(100, 'Weekly', lim.week, lim.weekResets) +
    `</svg>`
  )
}

function slicePath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    return `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`
  }
  const x0 = cx + r * Math.sin(a0)
  const y0 = cy - r * Math.cos(a0)
  const x1 = cx + r * Math.sin(a1)
  const y1 = cy - r * Math.cos(a1)
  const large = a1 - a0 > Math.PI ? 1 : 0
  return `M ${cx} ${cy} L ${n1(x0)} ${n1(y0)} A ${r} ${r} 0 ${large} 1 ${n1(x1)} ${n1(y1)} Z`
}

// The context window as a pie chart, with a legend of what fills it.
function contextPanel(d: ContextDetail | null, percent: number | null): string {
  const head =
    `<rect x="0.5" y="0.5" width="${CTX_W - 1}" height="${PANEL_H - 1}" rx="0" fill="#262624" stroke="#3a3a37"/>` +
    `<text x="16" y="22" font-family="sans-serif" font-size="13" font-weight="bold" fill="#f0efe9">Context</text>`
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CTX_W} ${PANEL_H}" width="${CTX_W}" height="${PANEL_H}">`
  if (!d || d.max <= 0) {
    return (
      open + head +
      `<text x="16" y="52" font-family="monospace" font-size="12" fill="#a8a6a0">${percent === null ? 'Measuring...' : `${Math.round(percent)}% used`}</text></svg>`
    )
  }
  const used = Math.round((d.total / d.max) * 100)
  let colorAt = 0
  const rows = d.rows.map(row => ({
    ...row,
    color: row.kind === 'free' ? '#3a3a38' : row.kind === 'buffer' ? '#55534e' : SLICE[colorAt++ % SLICE.length] ?? '#888',
  }))
  const sum = rows.reduce((a, row) => a + row.tokens, 0) || 1
  const cx = 68
  const cy = 86
  const rad = 50
  let a = 0
  let pie = ''
  for (const row of rows) {
    const da = (row.tokens / sum) * Math.PI * 2
    if (da > 0.002) pie += `<path d="${slicePath(cx, cy, rad, a, a + da)}" fill="${row.color}" stroke="#262624" stroke-width="1"/>`
    a += da
  }
  pie += `<circle cx="${cx}" cy="${cy}" r="${rad * 0.42}" fill="#262624"/>` +
    `<text x="${cx}" y="${cy + 5}" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="#f0efe9">${used}%</text>`
  const shown = rows.slice(0, 8)
  const legend = shown
    .map((row, i) => {
      const y = 48 + i * 13
      const name = row.name.length > 22 ? `${row.name.slice(0, 21)}…` : row.name
      return (
        `<rect x="138" y="${y - 8}" width="9" height="9" rx="2" fill="${row.color}"/>` +
        `<text x="153" y="${y}" font-family="sans-serif" font-size="10" fill="#d6d4cc">${esc(name)}</text>` +
        `<text x="${CTX_W - 62}" y="${y}" text-anchor="end" font-family="monospace" font-size="10" fill="#a8a6a0">${fmtTokens(row.tokens)}</text>` +
        `<text x="${CTX_W - 16}" y="${y}" text-anchor="end" font-family="monospace" font-size="10" fill="#a8a6a0">${((row.tokens / d.max) * 100).toFixed(1)}%</text>`
      )
    })
    .join('')
  return (
    open + head +
    `<text x="${CTX_W - 16}" y="22" text-anchor="end" font-family="monospace" font-size="11" fill="#a8a6a0">${used}% used  ${fmtTokens(d.total)} / ${fmtTokens(d.max)}</text>` +
    pie + legend + `</svg>`
  )
}

// ----------------------------------------------------------------- task page
// Pixel arrows that switch between the expanded box's pages.
// The expand button's pixel chevron (same 4px pixels), turned sideways, in orange.
const ARROW = '#ff6a1f'
function arrowSvg(isRight: boolean): string {
  const left = ['..X', '.X.', 'X..', '.X.', '..X']
  const rows = isRight ? left.map(r => r.split('').reverse().join('')) : left
  const px = 4
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BTN_W} ${BTN_H}" width="${BTN_W}" height="${BTN_H}" shape-rendering="crispEdges">` +
    pixels(rows, px, Math.round((BTN_W - 3 * px) / 2), Math.round((BTN_H - 5 * px) / 2), { X: ARROW }) +
    `</svg>`
  )
}

// Fold one update_plan call (a new list, or advance / done / start) into the steps.
function applyPlan(list: TaskStep[], i: Record<string, unknown>): TaskStep[] {
  let out = list
  if (Array.isArray(i.items)) {
    out = (i.items as TaskStep[]).map(s => ({ content: String(s.content), status: String(s.status) }))
  }
  if (i.advance === true) {
    const cur = out.findIndex(s => s.status === 'in_progress')
    out = out.map((s, k) => (k === cur ? { ...s, status: 'completed' } : s))
    const next = out.findIndex(s => s.status === 'pending')
    out = out.map((s, k) => (k === next ? { ...s, status: 'in_progress' } : s))
  }
  if (Array.isArray(i.done)) {
    const idx = (i.done as number[]).map(n => n - 1)
    out = out.map((s, k) => (idx.includes(k) ? { ...s, status: 'completed' } : s))
  }
  if (typeof i.start === 'number') {
    out = out.map((s, k) => (k === (i.start as number) - 1 ? { ...s, status: 'in_progress' } : s))
  }
  return out
}

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t)

// The task as a name, one progress bar with its percentage, and the steps.
function taskPanel(list: TaskStep[], now: string | null, width: number): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${PANEL_H}" width="${width}" height="${PANEL_H}">`
  const chars = Math.floor((width - 40) / 6.2)
  const head =
    `<defs><linearGradient id="tfn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d97757"/><stop offset="1" stop-color="#ff9d6a"/></linearGradient></defs>` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${PANEL_H - 1}" rx="0" fill="#262624" stroke="#3a3a37"/>`
  if (list.length === 0) {
    return (
      open + head +
      `<text x="16" y="22" font-family="sans-serif" font-size="13" font-weight="bold" fill="#f0efe9">Task</text>` +
      `<text x="16" y="52" font-family="monospace" font-size="12" fill="#a8a6a0">No task running.</text></svg>`
    )
  }
  const done = list.filter(s => s.status === 'completed').length
  const pct = Math.round((done / list.length) * 100)
  const cur = list.findIndex(s => s.status === 'in_progress')
  const name = cur >= 0 ? list[cur]!.content : done === list.length ? 'All done' : 'Waiting'
  const bw = width - 32 - 70
  const fw = pct > 0 ? Math.max(8, (bw * pct) / 100) : 0
  const focus = cur >= 0 ? cur : Math.min(done, list.length - 1)
  const start = Math.max(0, Math.min(focus - 1, list.length - 4))
  const rows = list.slice(start, start + 4).map((s, i) => {
    const y = 84 + i * 14
    const mark = s.status === 'completed' ? '✓' : s.status === 'in_progress' ? '▶' : '○'
    const fill = s.status === 'completed' ? '#7bd88f' : s.status === 'in_progress' ? '#ff9d6a' : '#6e6c66'
    const text = s.status === 'completed' ? '#8a8882' : s.status === 'in_progress' ? '#f0efe9' : '#a8a6a0'
    return (
      `<text x="16" y="${y}" font-family="monospace" font-size="10" fill="${fill}">${mark}</text>` +
      `<text x="30" y="${y}" font-family="sans-serif" font-size="11" fill="${text}">${esc(cut(s.content, chars))}</text>`
    )
  })
  return (
    open + head +
    `<text x="16" y="22" font-family="sans-serif" font-size="13" font-weight="bold" fill="#f0efe9">Task: ${esc(cut(name, chars - 8))}</text>` +
    `<text x="${width - 16}" y="24" text-anchor="end" font-family="monospace" font-size="10" fill="#7d7b75">${done}/${list.length} steps</text>` +
    `<rect x="16" y="40" width="${bw}" height="12" rx="6" fill="#333331" stroke="#4a4a47" stroke-width="0.8"/>` +
    (fw > 0 ? `<rect x="16" y="40" width="${n1(fw)}" height="12" rx="6" fill="url(#tfn)"/>` : '') +
    `<text x="${width - 16}" y="53" text-anchor="end" font-family="monospace" font-size="20" font-weight="bold" fill="#f0efe9">${pct}%</text>` +
    rows.join('') +
    (now ? `<text x="16" y="144" font-family="monospace" font-size="10" fill="#7d7b75">running: ${esc(cut(now, chars - 9))}</text>` : '') +
    `</svg>`
  )
}

const BW = 130
// The bars give way before they would overlap the status (widths in code-font
// columns, about 8px each): the mascot, one bar, the status and the button need
// about 590px (~74 columns); a second bar another ~150px (~92 columns).
const USAGE_COLUMNS = 74
const WEEKLY_COLUMNS = 92

// A thin orange usage bar with a label above it; a highlight slides along the fill.
function usageBar(u: Usage): string {
  const pct = Math.max(0, Math.min(100, u.percent))
  const fw = pct > 0 ? Math.max(5, (BW * pct) / 100) : 0
  const hot = pct >= 85
  const a = hot ? '#e8590c' : '#d97757'
  const b = hot ? '#ff8a24' : '#ff9d6a'
  const ty = IH / 2 + 1 // top of the track
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BW} ${IH}" width="${BW}" height="${IH}">` +
    `<defs><linearGradient id="uf" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>` +
    `<clipPath id="uc"><rect x="0" y="${ty}" width="${n1(fw)}" height="6" rx="3"/></clipPath></defs>` +
    `<text x="0" y="${ty - 6}" font-family="monospace" font-size="9" fill="#a8a6a0">${u.label} ${Math.round(pct)}%</text>` +
    `<rect x="0.5" y="${ty + 0.5}" width="${BW - 1}" height="5" rx="2.5" fill="#333331" stroke="#4a4a47" stroke-width="0.8"/>` +
    (fw > 0
      ? `<rect x="0" y="${ty}" width="${n1(fw)}" height="6" rx="3" fill="url(#uf)"/>` +
        `<rect x="-14" y="${ty}" width="14" height="6" fill="#ffffff" opacity="0.28" clip-path="url(#uc)"><animate attributeName="x" values="-14;${n1(fw)}" dur="2.4s" repeatCount="indefinite"/></rect>`
      : '') +
    `</svg>`
  )
}

// ------------------------------------------------------------------ status
const LINES_IDLE = [
  "Hi! Let's build something.",
  'Hey, what are we making?',
  'Ready when you are.',
  "Got an idea? Let's code it.",
  'What shall we build next?',
]
const LINES_CODE = [
  'Building something cool...',
  'Writing the code...',
  'Squashing bugs...',
  'Almost there, hang tight...',
  'Making it work...',
]
const SW = 220
const CHAR_W = 6.4 // each character's advance, pinned with textLength
const TEXT_X = 30

// One line typed out letter by letter, held, then erased, inside its own slot of
// the loop: a clip that grows a character at a time, and a cursor riding its edge.
function typedLine(line: string, k: number, slot: [number, number], total: number, coding: boolean, cy: number, accent: string): string {
  const typeS = coding ? 0.045 : 0.07
  const delS = 0.03
  const holdS = coding ? 1.1 : 1.8
  const n = line.length
  const [s0, s1] = slot
  const times: number[] = [0]
  const widths: number[] = [0]
  const push = (t: number, w: number) => {
    if (t > (times[times.length - 1] ?? 0) + 1e-6 && t < total) {
      times.push(t)
      widths.push(w)
    }
  }
  push(s0, 0)
  for (let i = 1; i <= n; i++) push(s0 + i * typeS, i * CHAR_W)
  const erase = s0 + n * typeS + holdS
  for (let j = 1; j <= n; j++) push(erase + j * delS, (n - j) * CHAR_W)
  times.push(total)
  widths.push(0)
  const kt = times.map(t => (t / total).toFixed(5)).join(';')
  const wv = widths.map(w => n1(w)).join(';')
  const xv = widths.map(w => n1(TEXT_X + w + 1)).join(';')
  const on = (t: number) => t >= s0 && t < s1
  const visTimes = [0, s0, s1].filter((t, i, a) => i === 0 || (t > (a[i - 1] ?? 0) && t < total))
  const vis = `<animate attributeName="visibility" calcMode="discrete" values="${visTimes.map(t => (on(t) ? 'visible' : 'hidden')).join(';')}" keyTimes="${visTimes.map(t => (t / total).toFixed(5)).join(';')}" dur="${total}s" repeatCount="indefinite"/>`
  return (
    `<clipPath id="tc${coding ? "c" : "i"}${k}"><rect x="${TEXT_X}" y="0" width="0" height="${IH}">` +
    `<animate attributeName="width" calcMode="discrete" values="${wv}" keyTimes="${kt}" dur="${total}s" repeatCount="indefinite"/></rect></clipPath>` +
    `<g visibility="${on(0) ? 'visible' : 'hidden'}">${vis}` +
    `<text x="${TEXT_X}" y="${n1(cy + 4)}" font-family="monospace" font-size="11" fill="${accent}" textLength="${n1(n * CHAR_W)}" lengthAdjust="spacingAndGlyphs" clip-path="url(#tc${coding ? "c" : "i"}${k})">${line}</text>` +
    `<rect x="${TEXT_X + 1}" y="${n1(cy - 6)}" width="1.6" height="12" fill="${accent}">` +
    `<animate attributeName="x" calcMode="discrete" values="${xv}" keyTimes="${kt}" dur="${total}s" repeatCount="indefinite"/>` +
    `<animate attributeName="opacity" calcMode="discrete" values="1;0" keyTimes="0;0.5" dur="0.9s" repeatCount="indefinite"/></rect>` +
    `</g>`
  )
}

// The right-hand status: a breathing, turning asterisk like Claude Code's
// spinner and a greeting typed out with a blinking cursor. Orange when idle,
// red neon when coding. It animates itself (SMIL): drawn once, never flickers.
function status(coding: boolean): string {
  const accent = coding ? '#ff2a44' : '#d97757'
  const lines = coding ? LINES_CODE : LINES_IDLE
  const typeS = coding ? 0.045 : 0.07
  const slotS = (line: string) => line.length * (typeS + 0.03) + (coding ? 1.1 : 1.8) + 0.5
  const slots: [number, number][] = []
  let at = 0
  for (const line of lines) {
    slots.push([at, at + slotS(line)])
    at += slotS(line)
  }
  const total = at
  const cy = IH / 2
  let spokes = ''
  for (let i = 0; i < 6; i++) {
    const a = (i * 60 * Math.PI) / 180
    spokes += `<line x1="0" y1="0" x2="${n1(6.5 * Math.cos(a))}" y2="${n1(6.5 * Math.sin(a))}" stroke="${accent}" stroke-width="2.4" stroke-linecap="round"/>`
  }
  const spinner =
    `<g transform="translate(14 ${cy})"><g>` +
    `<animateTransform attributeName="transform" type="scale" values="0.8;1.3;0.8" dur="${coding ? 0.7 : 2.4}s" repeatCount="indefinite"/>` +
    `<g><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="${coding ? 0.9 : 4.5}s" repeatCount="indefinite"/>${spokes}</g></g></g>`
  const typed = lines.map((line, k) => typedLine(line, k, slots[k] ?? [0, total], total, coding, cy, accent)).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SW} ${IH}" width="${SW}" height="${IH}">` +
    spinner +
    typed +
    `</svg>`
  )
}

// ------------------------------------------------------------------ the picture
function svg(coding: boolean): string {
  return coding ? CODING_SVG : IDLE_SVG
}

// Built once, after everything it draws with is defined.
const CODING_SVG = codingLoopSvg()

// ------------------------------------------------------------------- the mod
let timer: { cancel: () => void } | undefined

// The frame clock runs only while Claude is coding. Idle needs none: the idle
// picture, the spinner and the usage bar all animate themselves.
function retick($: EngineInterface, ms: number) {
  timer?.cancel()
  timer = $.clock.every(ms, () => {
    void update($, frame, n => n + 1)
  })
}

// The context breakdown, estimated locally (no request is sent).
async function refreshDetail($: EngineInterface) {
  try {
    const u = await $.session.usage({ breakdown: 'summary' })
    const b = u.context.breakdown
    if (b) {
      const d = detailOf(b)
      await update($, detail, () => d)
    }
  } catch {
    // no breakdown yet: the box says it is measuring
  }
}

function stopTick() {
  timer?.cancel()
  timer = undefined
}

export const register: Register = on => {
  const isMain = (e: object) => !(e as { agentId?: string }).agentId

  on('session.start', async ($, e, next) => {
    await update($, isCoding, () => false)
    stopTick()
    try {
      const fresh = limitsOf(await $.session.usage())
      const figures =
        fresh.five === null && fresh.week === null
          ? remembered(await $.store.get('lastPlan'), await $.clock.now(), fresh.context) ?? fresh
          : fresh
      await update($, limits, () => figures)
    } catch {
      // no reading yet: the bar waits for the first session.measure
    }
    const saved = await $.store.get('isHidden')
    if (typeof saved === 'boolean') {
      await update($, isHidden, () => saved)
    }
    await $.command.register({
      name: 'mascot',
      description: 'Show or hide the pixel mascot above the prompt',
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const fresh = limitsOf(e)
    if (fresh.five !== null || fresh.week !== null) {
      await $.store.set('lastPlan', fresh)
      await update($, limits, () => fresh)
    } else {
      // no plan reading in this one: keep any remembered figures, refresh context
      await update($, limits, old => ({ ...old, context: fresh.context }))
    }

    return next(e)
  })

  // The mascot codes from the moment a turn begins until it ends.
  on('turn.start', async ($, e, next) => {
    if (isMain(e)) {
      await update($, isCoding, () => true)
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (isMain(e)) {
      await update($, isCoding, () => false)
      stopTick()
      if (await read($, isOpen)) await refreshDetail($)
    }

    return next(e)
  })


  // A click on the peeking mascot (its invisible Client layer) shows it again.
  on('ui.message', async ($, e, next) => {
    const data = e.data as { click?: unknown; hover?: unknown } | null
    if (e.element === 'sleep-click' && data && typeof data.hover === 'boolean') {
      // the pointer on the sleeping mascot wakes it; off, it nods off again
      const awake = data.hover
      await update($, isAwake, () => awake)
      return next(e)
    }
    if (!data || data.click !== true) {
      return next(e)
    }
    if (e.element === 'sleep-click') {
      // the sleeping mascot: bring it back
      await update($, isAwake, () => false)
      await update($, isHidden, () => false)
      await $.store.set('isHidden', false)
    } else if (e.element === 'more-click') {
      // the pixel chevron: open or close the usage box
      const willOpen = !(await read($, isOpen))
      await update($, isOpen, () => willOpen)
      if (willOpen) await refreshDetail($)
    } else if (e.element === 'prev-click' || e.element === 'next-click') {
      // the orange arrows: switch between the task page and the usage page
      await update($, page, p => (p === 0 ? 1 : 0))
    } else if (e.element === 'door-click' && !(await read($, isLeaving))) {
      // the door: the mascot walks out, then only its peeking head is left
      await update($, isOpen, () => false)
      await update($, isLeaving, () => true)
      $.clock.after(LEAVE_MS, () => {
        void update($, isLeaving, () => false)
        void update($, isHidden, () => true)
        void $.store.set('isHidden', true)
      })
    }

    return next(e)
  })

  // Follow the task: the plan tool's calls give the steps; any other tool call
  // is what is running right now.
  const active = new Map<string, string>()
  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    if (e.tool === 'mcp__ccd_turn__update_plan') {
      await update($, steps, list => applyPlan(list, input))
      return next(e)
    }
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const what = text(input.description) ?? text(input.command) ?? text(input.file_path) ?? text(input.pattern)
    const name = e.tool.replace(/^mcp__/, '').replace(/__/g, ' / ')
    active.set(e.tool_use_id, (what ? `${name}: ${what}` : name).replace(/\s+/g, ' ').slice(0, 90))
    await update($, running, () => [...active.values()].pop() ?? null)
    try {
      return await next(e)
    } finally {
      active.delete(e.tool_use_id)
      await update($, running, () => [...active.values()].pop() ?? null)
    }
  }).catch(($, e, next) => next(e)) // never let the progress display block a tool call

  on('command.run', { command: 'mascot' }, async $ => {
    const now = !(await read($, isHidden))
    await update($, isHidden, () => now)
    await $.store.set('isHidden', now)

    return { text: now ? 'Mascot hidden.' : 'Mascot shown.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : undefined // the terminal draws text art
    const Client = 'Client' in els ? els.Client : undefined
    const open = await read($, isOpen)
    const leaving = await read($, isLeaving)
    const hidden = await read($, isHidden)
    const coding = e.props.isWorking || (await read($, isCoding))
    const lim = await read($, limits)
    const columns = e.viewport?.columns ?? e.props.bodyColumns
    const bars: Usage[] =
      columns < USAGE_COLUMNS
        ? [] // too narrow: hide the usage rather than overlap the status
        : [
            lim.five !== null
              ? { label: '5h usage', percent: lim.five }
              : { label: 'context', percent: lim.context ?? 0 },
            ...(lim.week !== null && columns >= WEEKLY_COLUMNS ? [{ label: 'weekly', percent: lim.week }] : []),
          ]

    const clickable = (key: string, source: string, alt: string, picW: number, picH: number, cellsW = BTN_CELLS_W) =>
      Svg ? (
        <Box key={`${key}-box`} position="relative">
          {/* a plain image, not an interactive frame, so nothing under the click layer can take the click */}
          <Svg source={source} alt={alt} width={picW} height={picH} />
          {Client ? (
            <Box position="absolute" top={0} left={0}>
              <Client key={key} module="./clicker.tsx" width={cellsW} height={BTN_CELLS_H} />
            </Box>
          ) : null}
        </Box>
      ) : null

    const setHidden = async (value: boolean) => {
      await update($, isHidden, () => value)
      await $.store.set('isHidden', value)
    }

    if (hidden) {
      if (!Svg) {
        return next(e)
      }
      const awake = await read($, isAwake)
      return (
        <Box key="sleep-row" flexDirection="row" justifyContent="flex-end" alignItems="center" width="100%">
          {clickable(
            'sleep-click',
            awake ? AWAKE_SVG : SLEEP_SVG,
            awake ? 'The mascot woke up (click to bring it back)' : 'The mascot is asleep (hover to wake it)',
            SLEEP_W,
            IH,
            SLEEP_CELLS_W,
          )}
        </Box>
      )
    }

    const row = (
      <Box
        key="mascot"
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        width="100%"
      >
        <Box flexDirection="row" alignItems="center" gap={2}>
          {Svg ? (
            <Box key="mascot-hit" position="relative">
              <Svg
                source={leaving ? BLANK_MASCOT : svg(coding)}
                alt={
                  leaving
                    ? 'The mascot has walked to the door'
                    : coding
                      ? 'Claude Code mascot coding, wreathed in red neon flames and lightning'
                      : 'Claude Code mascot, idle'
                }
                width={W}
                height={H}
              />
            </Box>
          ) : (
            <Text color={coding ? '#ff3355' : BODY}>
              {coding ? '⚡🔥 ▐▛███▜▌ 🔥⚡' : '▐▛███▜▌'}
            </Text>
          )}
          {Svg
            ? bars.map(bar => (
                <Svg
                  key={bar.label}
                  source={usageBar(bar)}
                  isInteractive
                  alt={`${bar.label} ${Math.round(bar.percent)} percent`}
                  width={BW}
                  height={IH}
                />
              ))
            : null}
        </Box>
        <Box flexDirection="row" alignItems="center" gap={1}>
          {clickable('more-click', chevronSvg(open), open ? 'Close usage details' : 'Open usage details', BTN_W, BTN_H)}
          {Svg ? (
            <Svg
              source={status(coding)}
              isInteractive
              alt={coding ? 'Claude is coding' : 'Claude is idle'}
              width={SW}
              height={IH}
            />
          ) : null}
          {Svg
            ? leaving
              ? <Svg key="leaving" source={LEAVING_SVG} isInteractive alt="The mascot walks out through the door" width={LEAVE_W} height={IH} />
              : clickable('door-click', doorSvg(), 'Door: send the mascot out', BTN_W, BTN_H)
            : <Button key="hide" label="hide" onPress={() => setHidden(true)} />}
        </Box>
      </Box>
    )

    if (!open || !Svg) {
      return row
    }

    // Expanded: plan usage and a context pie chart above the usual row.
    const now = await $.clock.now()
    const det = await read($, detail)
    const side = columns >= 92 // panels side by side, the arrows beside them
    const onTask = (await read($, page)) === 0
    const list = await read($, steps)
    const doing = await read($, running)
    const doneCount = list.filter(s => s.status === 'completed').length
    const taskW = side ? PLAN_W + CTX_W + 16 : CTX_W
    return (
      <Box key="expanded" flexDirection="column" width="100%" gap={1}>
        <Box flexDirection="row" gap={1} justifyContent="center" alignItems="center">
          {clickable('prev-click', arrowSvg(false), 'Previous page', BTN_W, BTN_H)}
          {onTask ? (
            <Svg
              source={taskPanel(list, doing, taskW)}
              isInteractive
              alt={list.length === 0 ? 'No task running' : `Task progress: ${doneCount} of ${list.length} steps done`}
              width={taskW}
              height={PANEL_H}
            />
          ) : (
            <Box flexDirection={side ? 'row' : 'column'} gap={2} justifyContent="center" alignItems="center">
              <Svg
                source={planPanel(lim, now)}
                isInteractive
                alt={`Plan usage: 5-hour ${lim.five === null ? 'no reading' : `${Math.round(lim.five)} percent`}, weekly ${lim.week === null ? 'no reading' : `${Math.round(lim.week)} percent`}`}
                width={PLAN_W}
                height={PANEL_H}
              />
              <Svg
                source={contextPanel(det, lim.context)}
                isInteractive
                alt={`Context usage ${det ? Math.round((det.total / det.max) * 100) : Math.round(lim.context ?? 0)} percent`}
                width={CTX_W}
                height={PANEL_H}
              />
            </Box>
          )}
          {clickable('next-click', arrowSvg(true), 'Next page', BTN_W, BTN_H)}
        </Box>
        {row}
      </Box>
    )
  })
}
