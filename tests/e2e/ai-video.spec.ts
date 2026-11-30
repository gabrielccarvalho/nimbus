import { expect, test } from "@playwright/test"

import { expectNoSeriousA11yViolations } from "./utils/axe"
import { removeYouTubeChannel, seedYouTubeChannel } from "./utils/youtube"

const EDIT = "GTA 6 ends with a twist nobody saw coming, and here is why."

test.beforeAll(seedYouTubeChannel)
test.afterAll(removeYouTubeChannel)

test("researches, scripts and sends an AI video to voicing", async ({
  page,
}) => {
  test.setTimeout(120_000)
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
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /^Go/ }).click()

  await expect(page.locator("main").getByText("Voicing failed")).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText(/Voicing isn't built yet/)).toBeVisible()
  await page.reload()
  await expect(page.getByLabel("Narration").first()).toHaveValue(EDIT)
  await page.goto("/settings/workspace/plan")
  await expect(page.getByText("1 of 1 left this month")).toBeVisible()
})
