import { expect, test } from "@playwright/test";
import { installFrameReader } from "./support/painted-frames.ts";
import { centreOf, fixture } from "./support/fixtures.ts";

// Leave room below the trigger so the popover cannot cover the prompt.
test.use({ viewport: { width: 1100, height: 900 } });

for (const setting of ["model", "reasoning", "fast mode"] as const) {
  test(`the new-agent prompt receives the next click after changing ${setting}`, async ({
    page,
  }) => {
    await page.goto(fixture("model-picker-modal-focus"));
    const prompt = page.getByRole("textbox", { name: "Ask Traycer anything" });
    await expect(prompt).toBeVisible();
    const background = page.locator(
      '[data-composer-editor][aria-label="Background chat"]',
    );
    await expect(background).toHaveCount(1);
    expect(
      await background.evaluate(
        (element) => element.closest('[aria-hidden="true"], [inert]') !== null,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: /Sonnet · low/ }).click();
    const picker = page.getByRole("dialog", { name: "Select model" });
    await expect(picker).toBeVisible();
    await expect(picker).toBeInViewport();

    if (setting === "model") {
      await page.getByRole("option", { name: "Haiku" }).click();
      await expect(
        page.getByRole("button", { name: /Haiku · low/ }),
      ).toBeVisible();
    } else if (setting === "reasoning") {
      await page.getByRole("button", { name: "High" }).click();
      await expect(
        page.getByRole("button", { name: /Sonnet · high/ }),
      ).toBeVisible();
    } else {
      await page.getByRole("button", { name: "Fast mode" }).click();
      await expect(
        page.getByRole("button", { name: "Fast mode" }),
      ).toHaveAttribute("aria-pressed", "true");
    }

    const point = await centreOf(prompt);
    await page.mouse.click(point.x, point.y);
    await expect(picker).not.toBeVisible();
    await expect(prompt).toBeFocused();
    await page.keyboard.type("Focus stays in the prompt");
    await expect(prompt).toHaveText("Focus stays in the prompt");
    await page.waitForTimeout(600);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });
}

test("keyboard Speed selection does not commit the active model row", async ({
  page,
}) => {
  await page.goto(`${fixture("model-picker-modal-focus")}?dual-tier=1`);
  await page.getByRole("button", { name: /Sonnet · low/ }).click();
  const picker = page.getByRole("dialog", { name: "Select model" });
  await expect(picker).toBeVisible();

  const speed = page.getByRole("button", { name: /Speed: Standard/ });
  await speed.focus();
  await page.keyboard.press("Enter");
  const ultrafast = page.getByRole("menuitemradio", { name: "Ultrafast" });
  await expect(ultrafast).toBeVisible();
  expect(
    await ultrafast.evaluate(
      (element) => element.closest('[data-slot="popover-content"]') === null,
    ),
  ).toBe(true);
  await page.keyboard.press("End");
  await expect(ultrafast).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("button", { name: /Speed: Ultrafast/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Sonnet · low/ }),
  ).toBeVisible();
  await expect(picker).toBeVisible();
});

test("pointer Speed selection and Escape keep the model picker open", async ({
  page,
}) => {
  await page.goto(`${fixture("model-picker-modal-focus")}?dual-tier=1`);
  await page.getByRole("button", { name: /Sonnet · low/ }).click();
  const picker = page.getByRole("dialog", { name: "Select model" });
  await expect(picker).toBeVisible();

  await page.getByRole("button", { name: /Speed: Standard/ }).click();
  const ultrafast = page.getByRole("menuitemradio", { name: "Ultrafast" });
  await expect(ultrafast).toBeVisible();
  await ultrafast.click();
  await expect(
    page.getByRole("button", { name: /Speed: Ultrafast/ }),
  ).toBeVisible();
  await expect(picker).toBeVisible();
  // The chosen menu fades out before it unmounts, and a click on the trigger
  // meanwhile opens it only for it to close again.
  await expect(ultrafast).not.toBeVisible();

  await page.getByRole("button", { name: /Speed: Ultrafast/ }).click();
  await expect(ultrafast).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ultrafast).not.toBeVisible();
  await expect(picker).toBeVisible();
});

for (const count of [4, 100]) {
  test(`a list of ${String(count)} models shows the selected first row on its first frame`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("model-picker-modal-focus")}?count=${String(count)}&index=0`,
    );
    await installFrameReader(page);
    const firstFrame = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const stop = window.__inEveryFrame((_, final) => {
            const list = document.getElementById("fixture-model-listbox");
            if (!final || !list?.clientHeight) return;
            stop();
            const selected = list.querySelector(
              '[role="option"][aria-selected="true"]',
            );
            resolve(
              !!selected && getComputedStyle(selected).visibility === "visible",
            );
          });
        }),
    );
    await page.getByRole("button", { name: /Test Model/ }).click();
    expect(await firstFrame).toBe(true);
    await expect(page.getByRole("option", { selected: true })).toHaveText(
      "Test Model 001",
    );
  });
}

// Virtuoso reveals the list when the initial scroll can no longer be
// corrected. Hold just the row reports until then, however long the frames take.
function holdRowMeasurements(): () => number {
  const pending: Array<() => void> = [];
  let holding = true;
  const Native = window.ResizeObserver;
  window.ResizeObserver = class extends Native {
    constructor(callback: ResizeObserverCallback) {
      super((entries, observer) => {
        const rows = entries.some(
          ({ target }) =>
            target instanceof HTMLElement &&
            target.dataset.testid === "virtuoso-item-list" &&
            target.children.length > 1,
        );
        if (holding && rows) pending.push(() => callback(entries, observer));
        else callback(entries, observer);
      });
    }
  };
  return () => {
    holding = false;
    for (const deliver of pending) deliver();
    return pending.length;
  };
}

for (const [count, index, scenario] of [
  [12, 7, "normal"],
  [100, 84, "normal"],
  [12, 7, "late"],
  [100, 84, "late"],
  [100, 84, "grouped"],
] as const) {
  const delay = scenario === "normal" ? "" : " with late measurements";
  const headings = scenario === "grouped" ? " and provider headings" : "";
  test(`an overflowing list of ${String(count)} models opens centered on the selected row${delay}${headings}`, async ({
    page,
  }) => {
    const groups = scenario === "grouped" ? "&grouped" : "";
    await page.goto(
      `${fixture("model-picker-modal-focus")}?count=${String(count)}&index=${String(index)}${groups}`,
    );
    // At 95% zoom the smaller viewport can hide a bad heading estimate.
    // Measure this case at full size from the first frame.
    if (scenario === "grouped") {
      await page.addStyleTag({
        content:
          '[data-slot="popover-content"] { animation: none !important; }',
      });
    }
    const held =
      scenario === "normal"
        ? null
        : await page.evaluateHandle(holdRowMeasurements);
    await page.getByRole("button", { name: /Test Model/ }).click();
    const selected = page.getByRole("option", { selected: true });
    await expect(selected).toBeVisible();
    if (held)
      expect(await held.evaluate((release) => release())).toBeGreaterThan(0);
    const distance = await selected.evaluate((option, grouped) => {
      // Virtuoso centers the whole row, including the provider heading.
      const row = grouped ? option.closest("[data-index]") : option;
      if (!row) throw new Error("Expected a model row");
      const list = row.closest('[role="listbox"]');
      if (!list) throw new Error("Expected a model list");
      const box = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      return Math.abs(item.top + item.height / 2 - box.top - box.height / 2);
    }, scenario === "grouped");
    expect(distance).toBeLessThan(10);
    if (scenario === "grouped") {
      await expect(
        page.getByText("Provider 28", { exact: true }),
      ).toBeVisible();
    }
  });
}

test("selecting another row keeps the open list in place", async ({ page }) => {
  await page.goto(`${fixture("model-picker-modal-focus")}?count=9&index=0`);
  await page.getByRole("button", { name: /Test Model 001/ }).click();
  const list = page.getByRole("listbox");
  const first = await list.elementHandle();
  const fifth = page.getByRole("option", { name: /Test Model 005/ });
  await expect(fifth).toBeVisible();
  // A locator click may scroll the list before it dispatches the click.
  const point = await centreOf(fifth);
  expect(await first.evaluate((node) => node.scrollTop)).toBe(0);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole("option", { selected: true })).toHaveText(
    "Test Model 005",
  );
  expect(
    await first.evaluate((node) => node.isConnected && node.scrollTop === 0),
  ).toBe(true);
});
