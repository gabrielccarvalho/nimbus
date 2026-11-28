export type PageToExtension =
  | { source: "nimbus-page"; type: "nimbus:pair"; token: string }
  | { source: "nimbus-page"; type: "nimbus:pending"; pending: boolean }

export type ExtensionToPage =
  | { source: "nimbus-extension"; type: "nimbus:paired"; ok: true }
  | { source: "nimbus-extension"; type: "nimbus:hello" }
