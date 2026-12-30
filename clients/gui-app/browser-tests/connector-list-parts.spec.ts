import { expect, test, type Page } from "@playwright/test";
import {
  CUSTOM,
  addTab,
  buttonIn,
  connectByKeyboard,
  connector,
  expectFocusIn,
  expectOpen,
  heading,
  hold,
  ids,
  item,
  open,
  ready,
  refuse,
  region,
  release,
  rows,
  search,
  tiles,
  yoursTab,
} from "./support/connector-list.ts";
import { fixture, settledLayer } from "./support/fixtures.ts";

/** Chooses `name` in the connector's ⋯ and confirms what it asks. */
async function end(
  page: Page,
  id: string,
  more: string,
  name: "Disconnect" | "Remove",
): Promise<void> {
  await buttonIn(page, id, `More for ${more}`).press("Enter");
  // Slack's own item also says whom it disconnects.
  await item(page, id === "slack" ? `${name} for Acme Team` : name).press(
    "Enter",
  );
  await page
    .getByRole("dialog")
    .or(page.getByRole("alertdialog"))
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .press("Enter");
}

test("closing Tools gives focus back to the row's ⋯", async ({ page }) => {
  await open(page, "settled");
  const more = buttonIn(page, "slack", "More for Slack");
  await more.press("Enter");
  await expect(item(page, "Tools")).toBeFocused();

  await page.keyboard.press("Enter");
  await page.mouse.move(0, 0);
  const close = connector(page, "slack").getByRole("button", {
    name: /^Close/,
  });
  await expect(connector(page, "slack").locator(":focus")).toHaveCount(1);
  await expect(more).not.toBeFocused();
  await close.first().press("Enter");

  await expect(more).toBeFocused();
});

test("the bots button opens and closes the list under its row, and keeps the focus", async ({
  page,
}) => {
  await open(page, "settled");
  const bots = buttonIn(page, "slack", "3 bots");
  const first = buttonIn(page, "slack", "Edit Release bot");

  await bots.press("Enter");

  await expect(first).toBeVisible();
  await expect(bots).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(first).toHaveCount(0);
  await expect(bots).toBeFocused();
});

test("closing a dialog gives focus back to what opened it", async ({
  page,
}) => {
  await open(page, "customs");
  const more = buttonIn(page, `${CUSTOM}1`, "More for Acme");
  await more.press("Enter");
  await expect(item(page, "Edit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  const add = page.getByRole("button", { name: "Add custom", exact: true });
  await add.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
});

for (const name of ["Edit", "Disconnect for Acme Team", "Remove"] as const) {
  test(`closing ${name} brings the row it came from back into sight`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await open(page, "twelve");
    // Found by its markup: behind a dialog the row has no role to find it by.
    const more = connector(page, `${CUSTOM}1`).locator("[data-connector-menu]");
    await more.press("Enter");
    await item(page, name).press("Enter");
    const dialog = page.locator("[role=dialog], [role=alertdialog]");
    await settledLayer(page, dialog);
    // Behind the dialog, the row ends up out of sight.
    await more.evaluate((button) => {
      const main = button.closest("main");
      if (main === null) return;
      const high = button.getBoundingClientRect().top < main.clientHeight / 2;
      main.scrollTop = high ? main.scrollHeight : 0;
    });
    await expect(more).not.toBeInViewport();

    if (name === "Edit") await page.keyboard.press("Escape");
    else
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await expect(more).toBeFocused();
    await expect(more).toBeInViewport({ ratio: 1 });
  });
}

test("a Connect that ends after the person scrolled away scrolls nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await open(page, "twelve");
  await addTab(page).click();
  await connectByKeyboard(page, "gitlab", "GitLab");
  const pane = page.locator("main");
  await pane.hover();
  await page.mouse.wheel(0, 2000);
  await expect(connector(page, "gitlab")).not.toBeInViewport();

  await page.evaluate(() => {
    window.__connectorList?.finish("gitlab", "Acme", 1);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(connector(page, "gitlab")).toContainText("Connected");
  // Focus stayed with the connector, and the page did not go after it.
  await expect(connector(page, "gitlab").locator("button:focus")).toHaveCount(
    1,
  );
  await expect(connector(page, "gitlab")).not.toBeInViewport();
});

for (const answered of ["at once", "late"]) {
  test(`a service that takes no sign-in, answered ${answered}, opens your connectors on its row`, async ({
    page,
  }) => {
    await open(page, "one");
    await addTab(page).click();
    if (answered === "late") await hold(page, "POST mcp-servers");

    await buttonIn(page, "hugging-face", "Connect Hugging Face").press("Enter");

    await expectOpen(page, "yours");
    if (answered === "late") await release(page);
    await expect(rows(page).and(connector(page, "hugging-face"))).toBeVisible();
    await expect(connector(page, "hugging-face").locator(":focus")).toHaveCount(
      1,
    );
  });
}

test("disconnecting the last service keeps the chosen category", async ({
  page,
}) => {
  await open(page, "slackOnly");
  await addTab(page).click();
  const data = region(page).getByRole("button", { name: "Data", exact: true });
  await data.click();
  await yoursTab(page).click();

  await end(page, "slack", "Slack", "Disconnect");

  await expect(heading(page, /^Add a connector/)).toBeFocused();
  await expect(data).toHaveAttribute("aria-pressed", "true");
});

test("pressing the switch before a saved key's row is read leaves everything", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page, "one");
  await addTab(page).click();
  await buttonIn(page, "square", "Connect Square").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "API key" }).fill("a-square-key");
  await hold(page, "GET mcp-servers");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await finishDialog(page, /^Square connected/);
  await yoursTab(page).click();
  await addTab(page).click();
  const pane = page.locator("main");
  await pane.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => pane.evaluate((main) => main.scrollTop)).toBe(300);

  await release(page);

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 2");
  await expectOpen(page, "add");
  await expect(addTab(page)).toBeFocused();
  expect(await pane.evaluate((main) => main.scrollTop)).toBe(300);
});

for (const { from, query, kept } of [
  { from: "Add custom", query: "foo", kept: "" },
  { from: "Add custom", query: "mcp.example", kept: "mcp.example" },
  { from: "as custom", query: "https://mcp.example.test/tools", kept: "" },
]) {
  test(`adding from ${from} while searching "${query}" focuses the new row`, async ({
    page,
  }) => {
    await open(page, "twelve");
    await search(page).fill(query);
    await page.getByRole("button", { name: new RegExp(from) }).click();
    const dialog = page.getByRole("dialog");
    const address = dialog.getByRole("textbox", { name: "Address or command" });
    await address.fill("https://mcp.example.test/tools");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();

    await finishDialog(page, /connected/);

    await expect(search(page)).toHaveValue(kept);
    const added = connector(page, `${CUSTOM}4`);
    await expect(added.locator(":focus")).toHaveCount(1);
    await expect(added).toBeInViewport({ ratio: 1 });
  });
}

for (const { query, kept } of [
  { query: "Acme files", kept: "" },
  { query: "Acme", kept: "Acme" },
]) {
  test(`renaming while searching "${query}" focuses the renamed row`, async ({
    page,
  }) => {
    await open(page, "twelve");
    await search(page).fill(query);
    await buttonIn(page, `${CUSTOM}3`, "More for Acme files").press("Enter");
    await item(page, "Edit").press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Zed reports");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();

    await finishDialog(page, /./);

    await expect(search(page)).toHaveValue(kept);
    await expect(connector(page, `${CUSTOM}3`).locator(":focus")).toHaveCount(
      1,
    );
  });
}

/** The count the switch, or a lone heading, gives a part. */
async function expectCounts(page: Page, yours: number): Promise<void> {
  await expect(rows(page)).toHaveCount(yours);
  await expect(yoursTab(page)).toHaveAccessibleName(
    `Your connectors ${String(yours)}`,
  );
  const toAdd = await tiles(page).count();
  await expect(addTab(page)).toHaveAccessibleName(
    `Add a connector ${String(toAdd)}`,
  );
}

test("opens on your connectors, counting both parts whole", async ({
  page,
}) => {
  await open(page, "twelve");

  await expectOpen(page, "yours");
  await expectCounts(page, 12);
  await expect(connector(page, "gitlab")).toBeHidden();
  await expect(page.getByRole("group", { name: "Category" })).toHaveCount(0);

  const whole = await addTab(page).textContent();
  await addTab(page).click();
  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(addTab(page)).toHaveText(whole ?? "");
});

test("opens on your connectors when a webhook is the only one", async ({
  page,
}) => {
  await open(page, "webhooks");

  await expectOpen(page, "yours");
  await expectCounts(page, 1);
  await expect(connector(page, "webhook")).toContainText("1 bot");
  expect(await ids(tiles(page))).not.toContain("webhook");
});

test("with nothing of one's own, those to add show alone", async ({ page }) => {
  await open(page, "empty");

  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeVisible();
  await expect(heading(page, /^Your connectors/)).toHaveCount(0);
  const whole = await heading(page, /^Add a connector/).textContent();

  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toHaveText(whole ?? "");
});

for (const [scene, when] of [
  ["all", "nothing is left to add"],
  ["unreadServices", "the services can't be read"],
]) {
  test(`your connectors show alone when ${when}`, async ({ page }) => {
    await open(page, scene);

    await expect(heading(page, /^Your connectors/)).toBeVisible();
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(heading(page, /^Add a connector/)).toHaveCount(0);
    await expect(rows(page).first()).toBeVisible();
    await expect(heading(page, /^Your connectors/)).toHaveText(
      `Your connectors ${String(await rows(page).count())}`,
    );
  });
}

test("the switch steps aside for a search and comes back as it was", async ({
  page,
}) => {
  await open(page, "settled");
  await addTab(page).click();

  await search(page).fill("git");

  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  await expect(heading(page, /^Your connectors/)).toHaveText(
    "Your connectors 1",
  );
  await expect(heading(page, /^Add a connector/)).toHaveText(
    "Add a connector 1",
  );
  await expect(connector(page, "github")).toBeVisible();
  await expect(connector(page, "gitlab")).toBeVisible();

  await search(page).fill("");

  await expectOpen(page, "add");
  await expectCounts(page, 6);
});

test("the switch is a tab list the arrow keys move along", async ({ page }) => {
  await open(page, "settled");
  await expect(
    page.getByRole("tabpanel", { name: /^Your connectors/ }),
  ).toBeVisible();

  await yoursTab(page).focus();
  await page.keyboard.press("ArrowRight");

  await expect(addTab(page)).toBeFocused();
  await expectOpen(page, "add");
  await expect(
    page.getByRole("tabpanel", { name: /^Add a connector/ }),
  ).toBeVisible();
  await expect(page.getByRole("tabpanel")).toHaveCount(1);

  // One stop: Tab leaves the switch, and Shift+Tab comes back to the open tab.
  await page.keyboard.press("Tab");
  await expect(page.locator("[role=tablist] :focus")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(addTab(page)).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(yoursTab(page)).toBeFocused();
  await expectOpen(page, "yours");
});

test("a pressed tile opens your connectors on its row", async ({ page }) => {
  await open(page, "settled");
  await addTab(page).click();

  await connectByKeyboard(page, "linear", "Linear");

  await expectOpen(page, "yours");
  await expectFocusIn(page, "linear");
  await expect(connector(page, "linear")).toBeInViewport();
});

for (const [address, how] of [
  ["https://none.example/mcp", "with no sign-in"],
  ["https://oauth.example/mcp", "that signs in in the browser"],
]) {
  test(`saving a custom connector ${how} opens your connectors`, async ({
    page,
  }) => {
    await open(page, "settled");
    await addTab(page).click();
    await page.getByRole("button", { name: "Add custom", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Address or command").fill(address);
    await dialog.getByLabel("Address or command").press("Tab");
    await dialog.getByLabel("Name", { exact: true }).fill("Widgets");

    await dialog.getByRole("button", { name: /^(Add|Connect)$/ }).click();

    // A browser sign-in leaves for the browser; a save ends with a dialog.
    if (address.includes("oauth"))
      await expect(dialog.getByRole("status")).toContainText(
        "Finish connecting in your browser",
      );
    else await finishDialog(page, /connected/);
    // The dialog still holds the page, so the tab is read without its role.
    await expect(page.locator("[role=tab][aria-selected=true]")).toContainText(
      "Your connectors",
    );
    await expect(connector(page, `${CUSTOM}3`)).toBeVisible();
    if (address.includes("oauth"))
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
}

/** A save ends with a dialog that says so; the person closes it with Done. */
async function finishDialog(page: Page, title: RegExp): Promise<void> {
  const done = page.getByRole("dialog", { name: title });
  await expect(done).toBeVisible();
  await done.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("saving a key opens your connectors", async ({ page }) => {
  await open(page, "settled");
  await addTab(page).click();
  await buttonIn(page, "square", "Connect Square").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "API key" }).fill("a-square-key");

  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await finishDialog(page, /^Square connected/);
  await expectOpen(page, "yours");
  await expect(rows(page).and(connector(page, "square"))).toBeVisible();
  await expect(
    connector(page, "square").locator("button:focus"),
  ).toBeInViewport({ ratio: 1 });
});

test("cancelling a key returns to a tile the press did not focus", async ({
  page,
}) => {
  await open(page, "empty");
  const tile = buttonIn(page, "square", "Connect Square");
  // WebKit does not focus a button that is clicked.
  await tile.dispatchEvent("pointerdown");
  await tile.dispatchEvent("click");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.evaluate(async () => {
    window.__connectorList?.connect("notion");
    await window.__connectorList?.rereadPage();
  });
  // The dialog still holds the page, so the tab is read without its role.
  await expect(page.locator("[role=tab]").first()).toContainText("1");

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await expect(tile).toBeFocused();
});

test("cancelling a key found by a search returns to its tile in sight", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page, "settled");
  await addTab(page).click();
  await region(page).getByRole("button", { name: "Data", exact: true }).click();
  await search(page).fill("square");
  const tile = buttonIn(page, "square", "Connect Square");
  await tile.click();

  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();

  await expect(search(page)).toHaveValue("square");
  await expect(tile).toBeFocused();
  await expect(tile).toBeInViewport({ ratio: 1 });
});

/** Begins to connect Sentry, then opens the page again as `back` ended it. */
async function comeBack(
  page: Page,
  scene: string,
  back: "connected" | "refused",
): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}&back=waiting`);
  await ready(page);
  if ((await addTab(page).count()) > 0) await addTab(page).click();
  await connectByKeyboard(page, "sentry", "Sentry");
  await expect
    .poll(() =>
      page.evaluate(() => window.__connectorList?.attempts().length ?? 0),
    )
    .toBe(1);
  await page.goto(`${fixture("connector-list")}?scene=${scene}&back=${back}`);
  await ready(page);
}

test("coming back from a sign-in opens your connectors", async ({ page }) => {
  await comeBack(page, "empty", "connected");

  await expect(buttonIn(page, "sentry", "More for Sentry")).toBeVisible();
  await expectOpen(page, "yours");
});

test("a sign-in that didn't connect opens on your connectors", async ({
  page,
}) => {
  await comeBack(page, "one", "refused");

  await expect(buttonIn(page, "sentry", "Dismiss")).toBeVisible();
  await expectOpen(page, "yours");
});

for (const [gesture, give] of [
  [
    "a failed Connect is dismissed",
    async (page: Page) => {
      await refuse(page);
      await buttonIn(page, "sentry", "Dismiss").press("Enter");
    },
  ],
  [
    "a Connect is cancelled",
    async (page: Page) => {
      await buttonIn(page, "sentry", "Cancel").press("Enter");
    },
  ],
] as const) {
  test(`when ${gesture}, its tile is shown again with focus`, async ({
    page,
  }) => {
    await open(page, "one");
    await addTab(page).click();
    await connectByKeyboard(page, "sentry", "Sentry");

    await give(page);

    await expect(buttonIn(page, "sentry", "Connect Sentry")).toBeFocused();
    await expectOpen(page, "add");
  });
}

for (const [connector_, category] of [
  ["outside", "All"],
  ["inside", "Data"],
] as const) {
  test(`cancelling a searched Connect ${connector_} the category leaves ${category} chosen`, async ({
    page,
  }) => {
    const [id, name] =
      connector_ === "outside"
        ? ["gitlab", "GitLab"]
        : ["supabase", "Supabase"];
    await open(page, "one");
    await addTab(page).click();
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await search(page).fill(name);
    await connectByKeyboard(page, id, name);

    await buttonIn(page, id, "Cancel").press("Enter");

    await expect(buttonIn(page, id, `Connect ${name}`)).toBeFocused();
    await expectOpen(page, "add");
    await expect(
      page.getByRole("button", { name: category, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  });
}

test("a person's press stays when the Connect they left ends", async ({
  page,
}) => {
  await open(page, "one");
  await addTab(page).click();
  await connectByKeyboard(page, "slack", "Slack");
  await addTab(page).click();

  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 2");
  await expect(region(page).locator("+ [role=status]")).toContainText("Slack");
  await expect(buttonIn(page, "slack", "More for Slack")).toHaveCount(0);
  await expectOpen(page, "add");
});

test("a Connect that ends while a search hides its row is still announced", async ({
  page,
}) => {
  await open(page, "one");
  await addTab(page).click();
  await connectByKeyboard(page, "slack", "Slack");
  await search(page).fill("linear");
  await expect(connector(page, "slack")).toHaveCount(0);

  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(region(page).locator("+ [role=status]")).toHaveText(
    "Slack: Connected · Acme",
  );
  await expect(connector(page, "slack")).toHaveCount(0);
});

test("a connector that appears by itself leaves those to add open", async ({
  page,
}) => {
  await open(page, "empty");

  await page.evaluate(async () => {
    window.__connectorList?.connect("notion");
    await window.__connectorList?.rereadPage();
  });

  await expectOpen(page, "add");
  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 1");
});

test("disconnecting with others left goes to your connectors' tab", async ({
  page,
}) => {
  await open(page, "settled");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 5");
  await expectOpen(page, "yours");
  await expect(yoursTab(page)).toBeFocused();
});

test("disconnecting the last one leaves those to add, on its tile", async ({
  page,
}) => {
  await open(page, "slackOnly");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(buttonIn(page, "slack", "Connect Slack")).toBeFocused();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeVisible();
});

test("removing the last custom connector goes to the Add heading", async ({
  page,
}) => {
  await open(page, "customOnly");

  await end(page, `${CUSTOM}1`, "Acme files", "Remove");

  await expect(rows(page)).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeFocused();
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

test("disconnecting during a search goes to the tile found", async ({
  page,
}) => {
  await open(page, "settled");
  await search(page).fill("slack");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(buttonIn(page, "slack", "Connect Slack")).toBeFocused();
});
