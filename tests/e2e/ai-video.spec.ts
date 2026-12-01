import { expect, test } from "@playwright/test"

import { expectNoSeriousA11yViolations } from "./utils/axe"
import { removeYouTubeChannel, seedYouTubeChannel } from "./utils/youtube"

const EDIT = "GTA 6 ends with a twist nobody saw coming, and here is why."

test.beforeAll(seedYouTubeChannel)
test.afterAll(removeYouTubeChannel)

test("researches, scripts, voices and sources an AI video", async ({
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
  await expect(chosen.getByText("Creative Commons")).toBeVisible()
  await expect(
    chosen.getByRole("link", { name: "Fake footage yt-cc-1" })
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=yt-cc-1")
  await expect(footage.getByText("YouTube footage pending")).toHaveCount(0)
  const shotMedia = chosen.locator("video, img")
  const before = (await shotMedia.getAttribute("src"))!
  expect((await page.request.get(before.split("#")[0]!)).ok()).toBe(true)
  const swapped = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.request().headers()["next-action"] !== undefined
  )
  await footage.getByRole("button", { name: "Use this" }).first().click()
  expect((await swapped).ok()).toBe(true)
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
  const scenes = page
    .getByRole("list", { name: "Scenes" })
    .getByRole("listitem")
  // The fake fills scenes 1–22 with footage and photos; the next 40 get cards.
  await scenes.nth(30).click()
  const carded = page.getByRole("region", { name: "Footage" })
  await expect(
    carded.locator("[data-slot=shot-chosen]").first().getByText("Designed card")
  ).toHaveAttribute("data-tone", "pink")
  await expect(
    carded.getByText(/^Designed by Claude from the script/).first()
  ).toBeVisible()
  await scenes.last().click()
  const lastScene = page.getByRole("region", { name: "Footage" })
  await expect(
    lastScene.getByText(/^(Image or card|Designed card|Title card)$/).first()
  ).toBeVisible()
  await expect(
    lastScene
      .getByText(
        /Pixabay licence|Wikimedia Commons|Designed by Claude|No footage matched/
      )
      .first()
  ).toBeVisible()
  await expectNoSeriousA11yViolations(page)
  await page.goto("/settings/workspace/plan")
  await expect(page.getByText("1 of 1 left this month")).toBeVisible()
})
