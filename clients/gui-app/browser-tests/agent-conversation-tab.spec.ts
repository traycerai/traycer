import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

test.describe("read-only agent conversation tab", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("renders the conversation list without a message box", async ({
    page,
  }) => {
    await page.goto(fixture("agent-conversation-tab"));
    const tile = page.getByTestId("agent-conversation-tile");
    await expect(tile).toBeVisible();
    await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
    await expect(page.getByText("Yesterday", { exact: true })).toBeVisible();
    await expect(page.getByText("Today", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
  });

  test("shows an incomplete history loading state without an error", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?loading`);
    await expect(page.getByText("Loading this task's messages…")).toBeVisible();
    await expect(page.getByText(/error|failed/i)).toHaveCount(0);
  });

  test("shows the close notice when one side is gone from the task", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?gone`);
    await expect(
      page.getByText(
        "A bot or thread in this conversation is no longer in the task.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Close" })).toBeVisible();
  });
});
