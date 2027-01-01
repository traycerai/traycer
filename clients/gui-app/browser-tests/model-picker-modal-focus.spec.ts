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

for (const [count, index] of [
  [12, 7],
  [100, 84],
] as const) {
  test(`an overflowing list of ${String(count)} models opens centered on the selected row`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("model-picker-modal-focus")}?count=${String(count)}&index=${String(index)}`,
    );
    await page.getByRole("button", { name: /Test Model/ }).click();
    const selected = page.getByRole("option", { selected: true });
    await expect(selected).toBeVisible();
    const distance = await selected.evaluate((row) => {
      const list = row.closest('[role="listbox"]');
      if (!list) throw new Error("Expected a model list");
      const box = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      return Math.abs(item.top + item.height / 2 - box.top - box.height / 2);
    });
    expect(distance).toBeLessThan(10);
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
