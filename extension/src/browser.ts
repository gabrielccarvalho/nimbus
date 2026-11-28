type MessageSender = { id?: string; url?: string }

type ExtensionApi = {
  runtime: {
    id: string
    sendMessage(message: unknown): Promise<unknown>
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response: unknown) => void
        ) => boolean
      ): void
    }
  }
  storage?: {
    session?: {
      get(key: string): Promise<Record<string, unknown>>
      set(items: Record<string, unknown>): Promise<void>
    }
  }
  alarms: {
    create(name: string, info: { periodInMinutes: number }): unknown
    clear(name: string): unknown
    onAlarm: { addListener(listener: (alarm: { name: string }) => void): void }
  }
}

const scope = globalThis as { browser?: ExtensionApi; chrome?: ExtensionApi }

export const api = (scope.browser ?? scope.chrome)!
