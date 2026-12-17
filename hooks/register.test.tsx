import { expect, mock, test } from 'claude-code/testing'

const band = (surface: 'desktop' | 'terminal', isWorking: boolean) =>
  ({
    plugin: 'clawd-mascot',
    surface,
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking,
      maxRows: 10,
      bodyColumns: 80,
    },
  }) as const

type Clicks = {
  pointer: (e: { type: 'down'; x: number; y: number; button: 'left'; in?: string }) => Promise<void>
}
const altsOf = async (ui: { findAll: (q: { type: 'Svg' }) => Promise<unknown[]> }) =>
  (await ui.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))

test('the door walks the mascot out; it sleeps, wakes on hover, and comes back on a click', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on, { now: 0 })
  const idle = await $.ui.mount(band('desktop', false) as never)
  const idleSvg = await idle.find({ type: 'Svg' })
  expect(idleSvg).toBeDefined()
  await idle.unmount()

  const busy = await $.ui.mount(band('desktop', true) as never)
  expect(await busy.find({ type: 'Svg' })).toBeDefined()
  expect(await busy.find({ type: 'Button' })).toBeUndefined() // pixel pictures, not buttons
  const clicks = busy as unknown as Clicks
  // the door: the mascot walks out through it...
  await clicks.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'door-click' })
  expect(await altsOf(busy)).toContain('The mascot walks out through the door')
  // ...and once the walk is over it naps where the door was
  await clock.advance(2500)
  expect(await altsOf(busy)).toEqual(['The mascot is asleep (hover to wake it)'])
  // the pointer on it wakes it, off again it nods off
  await clicks.pointer({ type: 'enter', x: 1, y: 0, in: 'sleep-click' } as never)
  expect(await altsOf(busy)).toEqual(['The mascot woke up (click to bring it back)'])
  await clicks.pointer({ type: 'leave', x: 1, y: 0, in: 'sleep-click' } as never)
  expect(await altsOf(busy)).toEqual(['The mascot is asleep (hover to wake it)'])
  // a click brings the mascot back, door and all
  await clicks.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'sleep-click' })
  expect(await altsOf(busy)).toContain('Door: send the mascot out')
  await busy.unmount()
})

test('weekly bar folds first, then all usage, as the band narrows', async ($, on) => {
  mock.store(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({
    context: { window: 200000, tokens: 60000, percent: 30 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42 },
      { kind: 'seven_day', percentUsed: 17 },
    ],
    changed: ['context', 'rateLimits'],
  })
  const at = (bodyColumns: number) =>
    ({ ...band('desktop', false), props: { ...band('desktop', false).props, bodyColumns } }) as never

  const labels = async (ui: { findAll: (q: { type: 'Svg' }) => Promise<unknown[]> }) =>
    (await ui.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))

  const wide = await $.ui.mount(at(105))
  const wideBars = await labels(wide)
  expect(wideBars).toContain('5h usage 42 percent')
  expect(wideBars).toContain('weekly 17 percent')
  await wide.unmount()

  const mid = await $.ui.mount(at(80))
  const midBars = await labels(mid)
  expect(midBars).toContain('5h usage 42 percent')
  expect(midBars).not.toContain('weekly 17 percent')
  await mid.unmount()

  // too narrow: no usage at all, rather than overlapping the status
  const narrow = await $.ui.mount(at(60))
  const narrowBars = await labels(narrow)
  expect(narrowBars.some(l => l.startsWith('5h usage') || l.startsWith('weekly'))).toBe(false)
  expect(narrowBars).toContain('Claude is idle')
  await narrow.unmount()
})

test('the pixel chevron opens the usage box, and again closes it', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: Date.parse('2026-11-30T12:00:00Z') })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({
    context: { window: 1000000, tokens: 670000, percent: 67 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 13, resetsAt: '2026-11-30T14:30:00Z' },
      { kind: 'seven_day', percentUsed: 33, resetsAt: '2026-12-03T09:00:00Z' },
    ],
    changed: ['context', 'rateLimits'],
  })
  const wide = { ...band('desktop', false), props: { ...band('desktop', false).props, bodyColumns: 120 } } as never
  type Drawing = {
    pointer: Clicks['pointer']
    findAll: (q: { type: 'Svg' }) => Promise<unknown[]>
    unmount: () => Promise<void>
  }
  const ui = (await $.ui.mount(wide)) as unknown as Drawing
  const alts = async () =>
    (await ui.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))

  expect((await alts()).some(a => a.startsWith('Plan usage'))).toBe(false)
  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'more-click' })
  const opened = await alts()
  expect(opened.some(a => a.startsWith('Plan usage: 5-hour 13 percent, weekly 33 percent'))).toBe(true)
  expect(opened.some(a => a.startsWith('Context usage'))).toBe(true)

  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'more-click' })
  expect((await alts()).some(a => a.startsWith('Plan usage'))).toBe(false)
  await ui.unmount()
})

test('the orange arrows switch the open box between usage and the task page', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: Date.parse('2026-11-30T12:00:00Z') })
  const wide = { ...band('desktop', false), props: { ...band('desktop', false).props, bodyColumns: 120 } } as never
  type Drawing = {
    pointer: Clicks['pointer']
    findAll: (q: { type: 'Svg' }) => Promise<unknown[]>
    unmount: () => Promise<void>
  }
  const ui = (await $.ui.mount(wide)) as unknown as Drawing
  const alts = async () =>
    (await ui.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))

  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'more-click' })
  expect((await alts()).some(a => a.startsWith('Context usage'))).toBe(true)
  // an arrow turns to the task page, which says so when no plan has been seen
  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'prev-click' })
  const task = await alts()
  expect(task).toContain('No task running')
  expect(task.some(a => a.startsWith('Context usage'))).toBe(false)
  // and the other arrow turns back
  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: 'next-click' })
  expect((await alts()).some(a => a.startsWith('Context usage'))).toBe(true)
  await ui.unmount()
})

test('terminal falls back to text art', async $ => {
  const ui = await $.ui.mount(band('terminal', true) as never)
  expect(await ui.find({ key: 'hide' })).toBeDefined()
  await ui.unmount()
})
