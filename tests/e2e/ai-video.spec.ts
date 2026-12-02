import { expect, test } from "@playwright/test"

import { draftPartCount } from "./utils/ai"
import { expectNoSeriousA11yViolations } from "./utils/axe"
import { removeYouTubeChannel, seedYouTubeChannel } from "./utils/youtube"

const EDIT = "GTA 6 ends with a twist nobody saw coming, and here is why."

test.beforeAll(seedYouTubeChannel)
test.afterAll(removeYouTubeChannel)

test("runs an AI video from the brief to an approvable draft", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.goto("/")
  await page.getByRole("link", { name: "AI video" }).click()
  await expect(page).toHaveURL("/ai/new")
  await expectNoSeriousA11yViolations(page)
  await page.getByLabel("Topic").fill("GTA 6")
  await page.getByRole("button", { name: /Research/ }).click()

  await expect(page).toHaveURL(/\/ai\/[\w-]+\/research$/)
  await expect(page.getByRole("radio", { name: /Angle/ })).toHaveCount(3, {
    timeout: 30_000,
  })
  await page.keyboard.press("2")
  await expect(page.getByRole("radio", { name: /Angle 2/ })).toBeChecked()
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /Write the script/ }).click()

  await expect(page).toHaveURL(/\/script$/)
  const first = page.getByLabel("Narration").first()
  await expect(first).toBeVisible({ timeout: 30_000 })
  const voice = page.getByRole("combobox", { name: "Narration voice" })
  await expect(voice).toHaveText(/George/)
  const voiceSaved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.request().postData()?.includes('"alice"') === true
  )
  await voice.click()
  await page.getByRole("option", { name: /Alice/ }).click()
  expect((await voiceSaved).ok()).toBe(true)
  const save = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.request().headers()["next-action"] !== undefined &&
      response.request().postData()?.includes(EDIT) === true
  )
  await first.fill(EDIT)
  expect((await save).ok()).toBe(true)
  await expect(page.getByText("Saved")).toBeVisible()
  await page.reload()
  await expect(page.getByLabel("Narration").first()).toHaveValue(EDIT, {
    timeout: 30_000,
  })
  await expect(voice).toHaveText(/Alice/)
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /^Go/ }).click()

  await expect(page).toHaveURL(/\/projects\/[^/]+\/clips\/[^/]+$/, {
    timeout: 120_000,
  })
  const id = new URL(page.url()).pathname.split("/")[2]!
  const draft = page.url()
  await expect(page.getByText(/^AI video · /)).toBeVisible()
  const shotsLane = page.getByRole("group", { name: "Shots" })
  await expect(
    shotsLane.getByRole("button", { name: /^Shot \d+ of/ })
  ).toHaveCount(await draftPartCount(id))
  const voiceLane = page.getByRole("group", { name: "Voice" })
  await expect(
    voiceLane.getByRole("button", { name: "Scene 1", exact: true })
  ).toBeVisible()
  const scene = page.getByRole("region", { name: "Scene" })
  // The editor's first visit compiles in dev, so a click can land before hydration.
  await expect(async () => {
    await voiceLane
      .getByRole("button", { name: "Scene 2", exact: true })
      .click()
    await expect(scene).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 60_000 })
  await expect(
    page.locator("[data-slot=caption-preview-word]").first()
  ).toBeVisible()

  const shot = page.getByRole("region", { name: "Shot" })
  const current = shot.locator("[data-slot=shot-current]")
  await shotsLane.getByRole("button", { name: /^Shot 1 of/ }).click()
  await expect(current.getByText("Creative Commons")).toBeVisible()
  await expect(
    current.getByRole("link", { name: "Fake footage yt-cc-1" })
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=yt-cc-1")
  const useThis = shot.getByRole("button", { name: /^Use this/ })
  for (let i = 0; i < 40 && (await useThis.count()) === 0; i++) {
    const label = await shot.locator(".mono-label").first().innerText()
    await page.keyboard.press("}")
    await expect(shot.locator(".mono-label").first()).not.toHaveText(label)
  }
  await expect(useThis.first()).toHaveAttribute("aria-keyshortcuts", "W")
  const position = (await shot.locator(".mono-label").first().innerText())
    .split("·")[1]!
    .trim()
    .split(" / ")[0]!
  const next = await shot
    .getByRole("listitem")
    .first()
    .locator("[id]")
    .first()
    .innerText()
  const [tier, title] = next.split("\n").filter(Boolean)
  await page.keyboard.press("w")
  const saveState = page.getByTestId("save-state")
  await expect(current).toContainText(title ?? tier!)
  await expect(saveState).toHaveText("Saved", { timeout: 15_000 })
  await page.reload()
  await expect(async () => {
    await shotsLane
      .getByRole("button", { name: new RegExp(`^Shot ${position} of`) })
      .click()
    await expect(shot).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
  await expect(current).toContainText(title ?? tier!)

  await expect(shot.getByText("30 searches left")).toBeVisible()
  await shot.getByRole("button", { name: "Search again" }).click()
  // The editor reloads once the search ends, which clears the selection.
  await expect(async () => {
    if (!(await shot.isVisible())) {
      await shotsLane
        .getByRole("button", { name: new RegExp(`^Shot ${position} of`) })
        .click()
    }
    await expect(shot.getByText("29 searches left")).toBeVisible({
      timeout: 1_000,
    })
    await expect(
      shot.getByRole("button", { name: "Search again" })
    ).toBeEnabled({ timeout: 1_000 })
  }).toPass({ timeout: 90_000 })
  await expect(current).toContainText(title ?? tier!)

  const narration = scene.getByLabel("Narration")
  const scene3 = voiceLane.getByRole("button", { name: "Scene 3", exact: true })
  const scene3Style = (await scene3.getAttribute("style"))!
  await voiceLane.getByRole("button", { name: "Scene 2", exact: true }).click()
  const left = await scene.getByText(/characters left to re-voice$/).innerText()
  const [leftBefore = 0, cap = 0] = left.match(/\d+/g)!.map(Number)
  const revoiced = `${(await narration.inputValue()).trim()} Again.`
  const leftAfter = `${leftBefore - [...revoiced].length} of ${cap} characters left to re-voice`
  await narration.fill(revoiced)
  await scene.getByRole("button", { name: "Re-voice" }).click()
  await expect(async () => {
    if (!(await scene.isVisible())) {
      await voiceLane
        .getByRole("button", { name: "Scene 2", exact: true })
        .click()
    }
    await expect(narration).toHaveValue(revoiced, { timeout: 1_000 })
    await expect(scene.getByText(leftAfter)).toBeVisible({ timeout: 1_000 })
    await expect(narration).not.toHaveAttribute("readonly", { timeout: 1_000 })
  }).toPass({ timeout: 90_000 })
  await expect(scene3).not.toHaveAttribute("style", scene3Style)

  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press("a")
  const approved = page
    .getByRole("group", { name: "Review decision" })
    .getByRole("button", { name: "Approved" })
  await expect(approved).toHaveAttribute("aria-pressed", "true")
  await page.reload()
  await expect(approved).toHaveAttribute("aria-pressed", "true")
  await expectNoSeriousA11yViolations(page)

  await page.getByRole("link", { name: "Back to the script" }).click()
  await expect(page).toHaveURL(`/ai/${id}/script`)
  await expect(page.getByLabel("Narration").first()).toHaveValue(EDIT, {
    timeout: 30_000,
  })
  await expect(page.getByLabel("Narration").nth(1)).toHaveValue(revoiced)
  await expect(voice).toBeDisabled()

  const dock = page.getByRole("region", { name: "Voiceover" })
  await expect(dock).toBeVisible()
  const src = await dock.locator("audio").getAttribute("src")
  const media = await page.request.get(src!)
  expect(media.ok()).toBe(true)
  expect(media.headers()["content-type"]).toBe("audio/mp4")
  await dock.getByRole("button", { name: "Scene 2", exact: true }).click()
  await expect(
    page.getByRole("list", { name: "Scenes" }).getByRole("listitem").nth(1)
  ).toHaveAttribute("data-selected")
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press("Space")
  await expect(dock.getByRole("button", { name: /Pause/ })).toBeVisible()
  await expect(dock.getByText(/^0:0[1-9]/)).toBeVisible({ timeout: 10_000 })
  await page.keyboard.press("Space")
  await expect(dock.getByRole("button", { name: /Play/ })).toBeVisible()

  const scenes = page
    .getByRole("list", { name: "Scenes" })
    .getByRole("listitem")
  // The fake fills scenes 1–22 with footage and photos; the next 40 get cards.
  await scenes.nth(30).click()
  const footage = page.getByRole("region", { name: "Footage" })
  await expect(
    footage
      .locator("[data-slot=shot-chosen]")
      .first()
      .getByText("Designed card")
  ).toHaveAttribute("data-tone", "pink")
  await expect(
    footage.getByText(/^Designed by Claude from the script/).first()
  ).toBeVisible()
  await expect(footage.getByText("YouTube footage pending")).toHaveCount(0)
  await scenes.last().click()
  await expect(
    footage.getByText(/^(Image or card|Designed card|Title card)$/).first()
  ).toBeVisible()
  await expect(
    footage
      .getByText(
        /Pixabay licence|Wikimedia Commons|Designed by Claude|No footage matched/
      )
      .first()
  ).toBeVisible()
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /^Review the draft/ }).click()
  await expect(page).toHaveURL(draft)

  await page.goto("/settings/workspace/plan")
  await expect(page.getByText("0 of 1 left this month")).toBeVisible()
})
