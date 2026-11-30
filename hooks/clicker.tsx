import type { ClientModule } from 'claude-code'

// An invisible layer laid over a picture: it draws nothing and tells the mod
// when the picture is clicked, and when the pointer comes onto it or leaves.
// A press counts at once; a release counts only when its press never arrived,
// so each click is told exactly once.
const Clicker: ClientModule<null, true> = (_props, surface) => {
  const { Box } = surface.elements
  if (surface.state === undefined) {
    let pressed = false
    surface.onPointer(e => {
      if (e.type === 'enter') {
        surface.post({ hover: true })
        return
      }
      if (e.type === 'leave') {
        surface.post({ hover: false })
        return
      }
      if ((e.button ?? 'left') !== 'left') return
      if (e.type === 'down') {
        pressed = true
        surface.post({ click: true })
      } else if (e.type === 'up') {
        if (!pressed) surface.post({ click: true })
        pressed = false
      }
    })
    surface.setState(true)
  }
  // fill the whole region the mod gave it, so every part of it takes clicks
  return <Box width={surface.columns} height={surface.rows} />
}

export default Clicker
