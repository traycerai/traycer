import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";

// A task whose only chats are a teammate's, none labelled yet by their
// computer: one top-level chat and 46 under it, 44 of them archived. The
// fixture is the real Bots tab with no bot of the viewer's own.
// The claims: the Bots heading counts the one chat, and its row says "Not
// updated yet".

interface TeammateUnlabelledProbe {
  readonly ready: true;
}

declare global {
  interface Window {
    __teammateUnlabelledProbe?: TeammateUnlabelledProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-panel-teammate-unlabelled"),
  ready: "window.__teammateUnlabelledProbe?.ready === true",
  errorsGlobal: null,
});

test("the Bots heading counts the one chat, and its row says Not updated yet", async () => {
  const page = getPage();
  const bots = page.getByTestId("task-panel-bots");

  await expect(bots.getByTestId("task-panel-teammate-bot-row")).toHaveCount(1);
  await expect(bots.getByTestId("task-panel-bot-row")).toHaveCount(0);
  // The heading sits above the list region, beside it in the tab.
  await expect(
    page.getByText("Bots", { exact: true }).locator(".."),
  ).toHaveText(/^Bots\s*1$/);
  const row = bots.getByTestId("task-panel-teammate-bot-row");
  await expect(row).toContainText("Planning chat");
  await expect(row.getByTestId("task-panel-not-updated")).toHaveText(
    "Not updated yet",
  );
});
