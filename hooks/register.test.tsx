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

test('desktop draws the mascot and a working toggle', async ($, on) => {
  mock.store(on)
  const idle = await $.ui.mount(band('desktop', false) as never)
  const idleSvg = await idle.find({ type: 'Svg' })
  expect(idleSvg).toBeDefined()
  await idle.unmount()

  const busy = await $.ui.mount(band('desktop', true) as never)
  expect(await busy.find({ type: 'Svg' })).toBeDefined()
  await busy.press({ key: 'hide' })
  // hidden: only the small peeking mascot is left, no buttons
  const peek = (await busy.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))
  expect(peek).toEqual(['Mascot peeking over the chat box (click to show it)'])
  expect(await busy.find({ type: 'Button' })).toBeUndefined()
  // clicking it brings the mascot back
  await (busy as unknown as { pointer: (e: { type: 'up'; x: number; y: number; button: 'left' }) => Promise<void> }).pointer({ type: 'up', x: 1, y: 0, button: 'left' })
  expect(await busy.find({ key: 'hide' })).toBeDefined()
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

test('the usage button opens the box, and again closes it', async ($, on) => {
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
    press: (q: { key: string }) => Promise<void>
    findAll: (q: { type: 'Svg' }) => Promise<unknown[]>
    unmount: () => Promise<void>
  }
  const ui = (await $.ui.mount(wide)) as unknown as Drawing
  const alts = async () =>
    (await ui.findAll({ type: 'Svg' })).map(el => String((el as { props?: { alt?: string } }).props?.alt))

  expect((await alts()).some(a => a.startsWith('Plan usage'))).toBe(false)
  await ui.press({ key: 'details' })
  const opened = await alts()
  expect(opened.some(a => a.startsWith('Plan usage: 5-hour 13 percent, weekly 33 percent'))).toBe(true)
  expect(opened.some(a => a.startsWith('Context usage'))).toBe(true)

  await ui.press({ key: 'details' })
  expect((await alts()).some(a => a.startsWith('Plan usage'))).toBe(false)
  await ui.unmount()
})

test('terminal falls back to text art', async $ => {
  const ui = await $.ui.mount(band('terminal', true) as never)
  expect(await ui.find({ key: 'hide' })).toBeDefined()
  await ui.unmount()
})
