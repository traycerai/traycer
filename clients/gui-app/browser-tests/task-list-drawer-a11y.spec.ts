import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// In the phone's drawer a task row's state sits inside its card opener, whose
// own name is "Show its card": Chromium leaves the words inside out of that
// name. What a screen reader is given for each opener is read here from
// Chromium's own accessibility tree, not a library's reckoning of it: every
// state a person sees on a row is the opener's description, once.

test.use({ viewport: { width: 420, height: 800 }, deviceScaleFactor: 1 });

const DRAWER = `${fixture("side-tab-strip")}?edge=left&drawer=1`;

interface Announced {
  readonly name: string;
  readonly description: string;
}

/** Each card opener, by its row's tab test id, as Chromium announces it. */
async function openersAsAnnounced(
  page: Page,
): Promise<Readonly<Record<string, Announced>>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("Accessibility.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodes } = await cdp.send("Accessibility.queryAXTree", {
    nodeId: root.nodeId,
    role: "button",
    accessibleName: "Show its card",
  });
  const announced: Record<string, Announced> = {};
  for (const node of nodes) {
    if (node.backendDOMNodeId === undefined) continue;
    const { object } = await cdp.send("DOM.resolveNode", {
      backendNodeId: node.backendDOMNodeId,
    });
    if (object.objectId === undefined) continue;
    const { result } = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration:
        "function () { const tab = this.closest('[role=tab]'); return tab === null ? null : tab.getAttribute('data-testid'); }",
      returnByValue: true,
    });
    const tabId: unknown = result.value;
    if (typeof tabId !== "string") continue;
    announced[tabId] = {
      name: String(node.name?.value ?? ""),
      description: String(node.description?.value ?? ""),
    };
  }
  await cdp.detach();
  return announced;
}

test("each card opener keeps its name and is described by the state its row shows: the Failed chip, unselected or selected, and nothing for a bare time", async ({
  page,
}) => {
  await page.goto(DRAWER);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
  const delta = page.getByTestId("tab-epic-fixture-delta");
  // The list is narrow: the label is the chip or, folded, the failure icon.
  await expect(
    delta
      .getByTestId("side-tab-failed-chip")
      .or(delta.getByTestId("task-row-failed-glyph")),
  ).toBeVisible();
  await expect(delta).toHaveAttribute("aria-selected", "false");

  const unselected = await openersAsAnnounced(page);
  expect(Object.keys(unselected).length).toBeGreaterThan(1);
  for (const opener of Object.values(unselected)) {
    expect(opener.name).toBe("Show its card");
  }
  expect(unselected["tab-epic-fixture-delta"]?.description).toBe("Failed");
  // An unselected row that shows only its time says no state.
  expect(unselected["tab-epic-fixture-zeta"]?.description).toBe("");

  await page.evaluate('window.__sideTabStripProbe.activate("fixture-delta")');
  await expect(delta).toHaveAttribute("aria-selected", "true");
  // The selected row has its panel toggle beside the marks, so its Failed
  // label folds to the failure icon, which keeps the word for the opener.
  await expect(delta.getByTestId("task-row-failed-glyph")).toBeVisible();
  await nextFrames(page, 2);

  const selected = await openersAsAnnounced(page);
  expect(selected["tab-epic-fixture-delta"]).toEqual({
    name: "Show its card",
    description: "Failed",
  });
});
