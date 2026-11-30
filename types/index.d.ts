declare module 'claude-code' {
  interface PluginState {
    'clawd-mascot': {
      isHidden: boolean
      isCoding: boolean
      frame: number
      limits: { five: number | null; week: number | null; context: number | null }
    }
  }
}
