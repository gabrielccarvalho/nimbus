import { expect, test } from "@playwright/test"

import { expectNoSeriousA11yViolations } from "./utils/axe"
import { removeYouTubeChannel, seedYouTubeChannel } from "./utils/youtube"

const EDIT = "GTA 6 ends with a twist nobody saw coming, and here is why."

test.beforeAll(seedYouTubeChannel)
test.afterAll(removeYouTubeChannel)

test("researches, scripts and voices an AI video", async ({ page }) => {
  test.setTimeout(180_000)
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
  await expect(voice).toHaveText(/Darian/)
  const voiceSaved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.request().postData()?.includes('"elara"') === true
  )
  await voice.click()
  await page.getByRole("option", { name: /Elara/ }).click()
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
  await expect(voice).toHaveText(/Elara/)
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /^Go/ }).click()

  await expect(
    page.locator("main").getByText("Assembling the video failed")
  ).toBeVisible({ timeout: 120_000 })
  await expect(
    page.getByText(/Assembling the video isn't built yet/)
  ).toBeVisible()
  await page.reload()
  await expect(page.getByLabel("Narration").first()).toHaveValue(EDIT)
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

  await dock
    .getByRole("group", { name: "Footage" })
    .getByRole("button", { name: "Shot 1", exact: true })
    .click()
  const footage = page.getByRole("region", { name: "Footage" })
  const chosen = footage.locator("[data-slot=shot-chosen]").first()
  await expect(
    chosen.getByText(/Pexels licence|Generated illustration/)
  ).toBeVisible()
  const shotMedia = chosen.locator("video, img")
  const before = (await shotMedia.getAttribute("src"))!
  expect((await page.request.get(before.split("#")[0]!)).ok()).toBe(true)
  await footage.getByRole("button", { name: "Use this" }).first().click()
  await expect(shotMedia).not.toHaveAttribute("src", before)
  const after = await shotMedia.getAttribute("src")
  await page.reload()
  await expect(
    page
      .getByRole("region", { name: "Footage" })
      .locator("[data-slot=shot-chosen]")
      .first()
      .locator("video, img")
  ).toHaveAttribute("src", after!)
  await expectNoSeriousA11yViolations(page)
  await page.goto("/settings/workspace/plan")
  await expect(page.getByText("1 of 1 left this month")).toBeVisible()
})
