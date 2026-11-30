"use client"

import * as React from "react"

import type { Shortcut } from "./sidebar-account"

type SetShortcuts = (shortcuts: readonly Shortcut[] | undefined) => void

const ShortcutsContext = React.createContext<readonly Shortcut[] | undefined>(
  undefined
)
const SetShortcutsContext = React.createContext<SetShortcuts | null>(null)

export function PageShortcutsProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [shortcuts, setShortcuts] = React.useState<readonly Shortcut[]>()
  return (
    <SetShortcutsContext.Provider value={setShortcuts}>
      <ShortcutsContext.Provider value={shortcuts}>
        {children}
      </ShortcutsContext.Provider>
    </SetShortcutsContext.Provider>
  )
}

export function usePageShortcuts() {
  return React.useContext(ShortcutsContext)
}

export function useSetPageShortcuts(shortcuts: readonly Shortcut[]) {
  const set = React.useContext(SetShortcutsContext)
  React.useEffect(() => {
    set?.(shortcuts)
    return () => set?.(undefined)
  }, [set, shortcuts])
}
