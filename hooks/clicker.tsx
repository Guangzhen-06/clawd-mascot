import type { ClientModule } from 'claude-code'

// An invisible layer laid over a picture: it draws nothing and tells the mod
// when the picture is clicked (the peeking mascot, to bring the mascot back).
const Clicker: ClientModule<null, true> = (_props, surface) => {
  const { Box } = surface.elements
  if (surface.state === undefined) {
    surface.onPointer(e => {
      // on press, not release: a release can land off the picture and be lost
      if (e.type === 'down' && (e.button ?? 'left') === 'left') {
        surface.post({ click: true })
      }
    })
    surface.setState(true)
  }
  return <Box />
}

export default Clicker
