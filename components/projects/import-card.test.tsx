import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { resetNimbusExtension } from "./nimbus-extension"
import { ImportCard } from "./import-card"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/features/downloads/actions", () => ({
  importFromUrlAction: vi.fn(),
}))
vi.mock("@/features/relay/actions", () => ({
  relayTokenAction: vi.fn().mockResolvedValue({
    ok: true,
    value: { token: "tok" },
  }),
}))
vi.mock("./project-uploader", () => ({
  ACCEPT: [],
  UploadProgress: () => null,
  useRecordingUpload: () => ({ progress: null }),
}))

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"

const extension = {
  chromeUrl: "https://chrome.example/nimbus",
  firefoxUrl: undefined,
}

function renderCard(
  props: Partial<React.ComponentProps<typeof ImportCard>> = {}
) {
  return render(
    <ImportCard
      maxBytes={1024}
      defaults={{ language: "en", selectorMode: "heuristic" }}
      claudeAvailable={false}
      extension={extension}
      {...props}
    />
  )
}

async function paste(url: string) {
  await userEvent.type(screen.getByLabelText("Paste a video link"), url)
}

async function missing() {
  await vi.waitFor(() => expect(window.postMessage).toHaveBeenCalled())
  act(() => {
    vi.advanceTimersByTime(1500)
  })
}

beforeEach(() => {
  resetNimbusExtension()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(window, "postMessage").mockImplementation(() => {})
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME_UA)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("ImportCard extension prompt", () => {
  it("shows the install prompt for a YouTube link without the extension", async () => {
    renderCard()
    await paste("https://www.youtube.com/watch?v=abc")
    await missing()
    expect(
      screen.getByText(/Install the Nimbus extension to import from YouTube/)
    ).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Chrome" })).toHaveAttribute(
      "href",
      extension.chromeUrl
    )
    expect(screen.queryByRole("link", { name: "Firefox" })).toBeNull()
  })

  it("hides it once connected", async () => {
    renderCard()
    await paste("https://www.youtube.com/watch?v=abc")
    await missing()
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { source: "nimbus-extension", type: "nimbus:paired", ok: true },
          origin: window.location.origin,
          source: window,
        })
      )
    })
    expect(screen.queryByText(/Install the Nimbus extension/)).toBeNull()
  })

  it("hides it for a Twitch link", async () => {
    renderCard()
    await paste("https://www.twitch.tv/videos/123")
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.queryByText(/Install the Nimbus extension/)).toBeNull()
  })

  it("hides it when the instance does not relay", async () => {
    renderCard({ extension: undefined })
    await paste("https://www.youtube.com/watch?v=abc")
    expect(screen.queryByText(/Install the Nimbus extension/)).toBeNull()
  })

  it("points unsupported browsers to Chrome, Firefox or an upload", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"
    )
    renderCard()
    await paste("https://youtu.be/abc")
    expect(
      await screen.findByText(
        "Import YouTube links from Chrome or Firefox, or upload the file"
      )
    ).toBeInTheDocument()
  })
})
