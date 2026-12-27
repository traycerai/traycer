import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

const CUSTOM = "server:44444444-0000-4000-8000-00000000000";

const connector = (page: Page, id: string): Locator =>
  page.locator(`li[data-connector="${id}"]`);

const connectorSearch = (page: Page): Locator =>
  page.getByRole("searchbox", { name: "Search connectors" });

const settingsSearch = (page: Page): Locator =>
  page.getByRole("combobox", { name: "Search settings" });

async function openConnectors(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await expect(connectorSearch(page)).toBeVisible({ timeout: 30_000 });
}

async function openSettings(page: Page, scene: string): Promise<void> {
  await page.goto(
    `${fixture("connector-settings-search")}?scene=${scene}&environment=Studio`,
  );
  await expect(settingsSearch(page)).toBeVisible({ timeout: 30_000 });
}

test("Notoin offers a clickable Notion correction and focuses the search", async ({
  page,
}) => {
  await openConnectors(page, "settled");
  const search = connectorSearch(page);
  await search.fill("Notoin");

  const suggestion = page.getByRole("button", {
    name: "Did you mean Notion?",
    exact: true,
  });
  await expect(suggestion).toBeVisible();
  await suggestion.click();

  await expect(search).toHaveValue("Notion");
  await expect(search).toBeFocused();
  await expect(connector(page, "notion")).toBeVisible();
});

test("unrelated connector text has no suggestion or duplicate custom action", async ({
  page,
}) => {
  await openConnectors(page, "settled");
  await connectorSearch(page).fill("unrelated words");

  await expect(
    page.getByRole("status").filter({ hasText: "No matches" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Did you mean/u })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Add “unrelated words” as custom" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add custom", exact: true }),
  ).toBeVisible();
});

test("plain text and a typo open an empty custom connector form", async ({
  page,
}) => {
  await openConnectors(page, "settled");
  const search = connectorSearch(page);

  for (const query of ["ordinary words", "Notoin"]) {
    await search.fill(query);
    await page.getByRole("button", { name: "Add custom", exact: true }).click();
    const dialog = page.getByRole("dialog").filter({
      has: page.getByRole("heading", {
        name: "Add custom connector",
        exact: true,
      }),
    });
    await expect(
      dialog.getByRole("heading", { name: "Add custom connector" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "Address or command" }),
    ).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

for (const { seed, expected } of [
  {
    seed: "https://mcp.example.test/tools",
    expected: "https://mcp.example.test/tools",
  },
  { seed: "mcp.example", expected: "https://mcp.example" },
  { seed: "npx @acme/mcp-server", expected: "npx @acme/mcp-server" },
  { seed: "uvx acme-mcp", expected: "uvx acme-mcp" },
  { seed: "./bin/acme-mcp", expected: "./bin/acme-mcp" },
]) {
  test(`Add custom pre-fills an address or command: ${seed}`, async ({
    page,
  }) => {
    await openConnectors(page, "settled");
    await connectorSearch(page).fill(seed);
    await page.getByRole("button", { name: "Add custom", exact: true }).click();

    const dialog = page.getByRole("dialog").filter({
      has: page.getByRole("heading", {
        name: "Add custom connector",
        exact: true,
      }),
    });
    await expect(
      dialog.getByRole("textbox", { name: "Address or command" }),
    ).toHaveValue(expected);
  });
}

for (const width of [390, 1280]) {
  for (const target of [
    {
      scene: "settled",
      name: "GitHub",
      key: "github",
      kind: "connected",
      open: "keyboard",
    },
    {
      scene: "one",
      name: "Square",
      key: "square",
      kind: "offered",
      open: "mouse",
    },
    {
      scene: "customs",
      name: "Acme",
      key: `${CUSTOM}1`,
      kind: "connected custom",
      open: "keyboard",
    },
  ] as const) {
    test(`Settings search opens and marks exact ${target.kind} connector ${target.name} at ${String(width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openSettings(page, target.scene);
      const search = settingsSearch(page);

      await search.fill(target.name);
      const results = page.getByRole("listbox", {
        name: "Settings search results",
      });
      const firstResult = results.getByRole("option").first();
      await expect(firstResult.locator(":scope > span").first()).toHaveText(
        target.name,
      );
      await expect(firstResult).toHaveAttribute("aria-selected", "true");
      if (target.open === "mouse") await firstResult.click();
      else await search.press("Enter");

      const destination = connector(page, target.key);
      await expect(destination).toBeVisible();
      await expect(destination).toHaveAttribute(
        "data-settings-anchor-flash",
        "true",
      );
      await expect(destination).toBeInViewport();
    });
  }
}

test("Settings search has no connector results for a local pick", async ({
  page,
}) => {
  await openSettings(page, "settled&localPick=1");
  const search = settingsSearch(page);
  await search.fill("GitHub");

  const results = page.getByRole("listbox", {
    name: "Settings search results",
  });
  await expect(results).toBeVisible();
  await expect(
    results.locator('[data-testid^="settings-search-result-mcp-servers"]'),
  ).toHaveCount(0);
});

test("the Connectors page result remains while connector data is pending", async ({
  page,
}) => {
  await openSettings(page, "settled&holdMcpServers=1");
  const search = settingsSearch(page);
  await search.fill("Connectors");
  await expect
    .poll(() => page.evaluate("window.__connectorList?.heldCount() ?? 0"))
    .toBeGreaterThan(0);
  const result = page
    .getByRole("listbox", { name: "Settings search results" })
    .locator('[data-testid^="settings-search-result-mcp-servers"]');
  await expect(result).toBeVisible();
  await expect(result.locator(":scope > span").first()).toHaveText(
    "Connectors",
  );
  await page.evaluate("window.__connectorList?.release()");
});
<<<<<<< c4e73d1c97e147505e047038178158887a844a0f

test("a long environment name leaves the typed search readable beside Add custom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 820 });
  await page.goto(
    fixture("connector-settings-dialog") +
      "?scene=settled&environment=Team-design-27dec",
  );
  const field = connectorSearch(page);
  await field.fill("connproof-685-remove");
  const environment = page.getByText(/in Team-design-27dec/).first();
  await expect(environment).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const title = page.getByRole("heading", { name: "Connectors", exact: true });
  const add = page.getByRole("button", { name: "Add custom", exact: true });
  const input = await boxOf(field);
  for (const item of [title, add]) {
    const rect = await boxOf(item);
    expect(Math.abs(rect.y - input.y)).toBeLessThan(8);
  }
  expect(
    await field.evaluate((input) => input.scrollWidth - input.clientWidth),
  ).toBeLessThanOrEqual(1);

  // The environment still belongs under the title, even when a wide
  // window could fit all four items on one line.
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    const heading = await boxOf(title);
    const scope = await boxOf(environment);
    expect(scope.y).toBeGreaterThanOrEqual(heading.y + heading.height - 1);
    expect(scope.x).toBeCloseTo(heading.x, 0);
  }
});
||||||| a4dc1f293566
=======

/** In one frame: the window can still be moving after it opens or is resized. */
async function boxesTogether(page: Page, locators: readonly Locator[]) {
  const nodes = await Promise.all(
    locators.map((locator) => locator.elementHandle()),
  );
  return page.evaluate(
    (elements) =>
      elements.map((element) => {
        if (element === null) throw new Error("an element is gone");
        const { x, y, height } = element.getBoundingClientRect();
        return { x, y, height };
      }),
    nodes,
  );
}

test("a long environment name leaves the typed search readable beside Add custom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 820 });
  await page.goto(
    fixture("connector-settings-dialog") +
      "?scene=settled&environment=Team-design-27dec",
  );
  const field = connectorSearch(page);
  await field.fill("connproof-685-remove");
  const environment = page.getByText(/in Team-design-27dec/).first();
  await expect(environment).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const title = page.getByRole("heading", { name: "Connectors", exact: true });
  const add = page.getByRole("button", { name: "Add custom", exact: true });
  const [input, ...beside] = await boxesTogether(page, [field, title, add]);
  for (const rect of beside)
    expect(Math.abs(rect.y - input.y)).toBeLessThan(8);
  expect(
    await field.evaluate((input) => input.scrollWidth - input.clientWidth),
  ).toBeLessThanOrEqual(1);

  // The environment still belongs under the title, even when a wide
  // window could fit all four items on one line.
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    const [heading, scope] = await boxesTogether(page, [title, environment]);
    expect(scope.y).toBeGreaterThanOrEqual(heading.y + heading.height - 1);
    expect(scope.x).toBeCloseTo(heading.x, 0);
  }
});
>>>>>>> 537aa327723183562b4ad58330abcf56b1a6bb50
