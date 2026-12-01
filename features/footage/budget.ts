export type Budget = {
  take(): boolean
  readonly used: number
  readonly left: number
}

export function createBudget(limit: number): Budget {
  let used = 0
  return {
    take() {
      if (used >= limit) return false
      used++
      return true
    },
    get used() {
      return used
    },
    get left() {
      return limit - used
    },
  }
}
