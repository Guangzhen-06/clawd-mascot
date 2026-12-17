declare module 'claude-code' {
  interface PluginState {
    'clawd-mascot': {
      isHidden: boolean
      isCoding: boolean
      frame: number
      isOpen: boolean
      isLeaving: boolean
      isAwake: boolean
      plan: {
        five: number | null
        week: number | null
        context: number | null
        fiveResets: string | null
        weekResets: string | null
        isStale: boolean
      }
      page: number
      steps: { content: string; status: string }[]
      running: string | null
      detail: { total: number; max: number; rows: { name: string; tokens: number; kind: string }[] } | null
    }
  }
}
