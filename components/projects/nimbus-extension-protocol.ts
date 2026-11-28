// The page re-sends `nimbus:pending` with `pending: true` every 60 s while a
// YouTube import of the viewer is queued or running, and sends `pending: false`
// once when it ends. The extension keeps polling while it heard `pending: true`
// within the last 2 minutes or the server's last answer was pending.
export type PageToExtension =
  | { source: "nimbus-page"; type: "nimbus:pair"; token: string }
  | { source: "nimbus-page"; type: "nimbus:pending"; pending: boolean }

export type ExtensionToPage =
  | { source: "nimbus-extension"; type: "nimbus:paired"; ok: true }
  | { source: "nimbus-extension"; type: "nimbus:hello" }
