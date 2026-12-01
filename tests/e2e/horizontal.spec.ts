import { execFileSync } from "node:child_process"

import { expect, test } from "@playwright/test"

import { expectNoSeriousA11yViolations } from "./utils/axe"

function seedHorizontal(...flags: string[]) {
  const out = execFileSync(
    "pnpm",
    [
      "exec",
      "tsx",
      "--conditions=react-server",
      "tests/e2e/seed-horizontal.ts",
      ...flags,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        DATA_DIR: process.env.E2E_DATA_DIR,
      },
    }
  )
  return JSON.parse(out.trim().split("\n").pop()!) as {
    projectId: string
    clipId: string
  }
}

test("approve and render a horizontal clip", async ({ page }) => {
  test.setTimeout(180_000)
  const { projectId, clipId } = seedHorizontal()
  await page.goto(`/projects/${projectId}/clips/${clipId}`)
  await expect(
    page.getByRole("group", { name: "Shots" }).getByRole("button")
  ).toHaveCount(3)
  await page.keyboard.press("}")
  await expect(page.getByRole("region", { name: "Shot" })).toContainText(
    "gameplay-4x3.mp4"
  )
  await expect(page.getByTestId("save-state")).toHaveText("Saved")
  const decision = page.getByRole("group", { name: "Review decision" })
  await expect(
    decision.getByRole("button", { name: "Approve" })
  ).toHaveAttribute("aria-pressed", "false")
  await page.keyboard.press("a")
  await expect(
    decision.getByRole("button", { name: "Approved" })
  ).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Render", exact: true }).click()
  await expect(async () => {
    await page.reload()
    await expect(page.getByRole("main").getByTestId("clip-status")).toHaveText(
      "Rendered",
      { timeout: 2_000 }
    )
  }).toPass({ timeout: 120_000, intervals: [1_000, 2_000, 3_000] })
  await expectNoSeriousA11yViolations(page)
})

test("opens an AI video in review on its draft in the clip editor", async ({
  page,
}) => {
  const { projectId, clipId } = seedHorizontal("--ai")
  await page.goto(`/ai/${projectId}`)
  await expect(page).toHaveURL(`/projects/${projectId}/clips/${clipId}`)
  await expect(
    page.getByRole("group", { name: "Shots" }).getByRole("button")
  ).toHaveCount(3)
})
