import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { setVoiceAction } from "@/features/ai/actions"

import { VoicePicker } from "./voice-picker"

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/features/ai/actions", () => ({ setVoiceAction: vi.fn() }))

const setVoice = vi.mocked(setVoiceAction)

describe("VoicePicker", () => {
  const user = userEvent.setup()

  beforeEach(() => {
    setVoice.mockReset()
    vi.mocked(toast.error).mockReset()
  })

  it("lists the language's voices with what each sounds like", async () => {
    render(
      <VoicePicker
        projectId="p"
        language="en"
        value="george"
        disabled={false}
      />
    )
    await user.click(screen.getByRole("combobox", { name: "Narration voice" }))
    expect(await screen.findAllByRole("option")).toHaveLength(6)
    expect(
      screen.getByRole("option", { name: "Alice · Clear British educator" })
    ).toBeInTheDocument()
  })

  it("keeps the picked voice once it's saved", async () => {
    setVoice.mockResolvedValue({ ok: true, value: undefined })
    render(
      <VoicePicker
        projectId="p"
        language="en"
        value="george"
        disabled={false}
      />
    )
    await user.click(screen.getByRole("combobox", { name: "Narration voice" }))
    await user.click(await screen.findByRole("option", { name: /Alice/ }))
    await waitFor(() => expect(setVoice).toHaveBeenCalledWith("p", "alice"))
    expect(
      screen.getByRole("combobox", { name: "Narration voice" })
    ).toHaveTextContent("Alice")
  })

  it("reverts and says why when the voice can't change", async () => {
    setVoice.mockResolvedValue({
      ok: false,
      error: {
        code: "CONFLICT",
        message: "The voice can only change before Go or after voicing fails",
      },
    })
    render(
      <VoicePicker
        projectId="p"
        language="en"
        value="george"
        disabled={false}
      />
    )
    await user.click(screen.getByRole("combobox", { name: "Narration voice" }))
    await user.click(await screen.findByRole("option", { name: /Alice/ }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The voice can only change before Go or after voicing fails"
      )
    )
    expect(
      screen.getByRole("combobox", { name: "Narration voice" })
    ).toHaveTextContent("George")
  })

  it("can't be opened while the script is locked", () => {
    render(<VoicePicker projectId="p" language="en" value="george" disabled />)
    expect(
      screen.getByRole("combobox", { name: "Narration voice" })
    ).toBeDisabled()
  })
})
