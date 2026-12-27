import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// The box a row of History opens has one height, so that neither it nor its
// buttons (Close, and a deletion's Restore) move from under the pointer as texts
// are read and files chosen, and nothing in it is drawn in a place it does not
// keep. The `skill-history-box`
// fixture mounts the real `HistoryChangeDialog` and holds every answer until
// this spec lets it go.

const WIDE = { width: 1280, height: 800 };

const CASES = [
  {
    what: "a change, in a wide window",
    query: "",
    window: WIDE,
    shown: "after",
  },
  {
    what: "a change, on a phone",
    query: "",
    window: { width: 390, height: 560 },
    shown: "after",
  },
  // A deleted skill has its own layout: a tree of files beside their text.
  {
    what: "a deleted skill, in a wide window",
    query: "?view=deleted",
    window: WIDE,
    shown: "before",
  },
];

function release(page: Page, key: string): Promise<void> {
  return page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("skills-release", { detail }));
  }, key);
}

/** Where the box is and how large, and where its Close and Restore buttons are. */
async function placesOf(box: Locator) {
  const buttons = await box
    .getByRole("button", { name: /^(Close|Restore)$/ })
    .all();
  return {
    box: await boxOf(box),
    buttons: await Promise.all(buttons.map(boxOf)),
  };
}

/** Every element in the box, and where it is drawn now. */
function drawnIn(box: Locator) {
  return box.evaluateHandle((element) =>
    Array.from(element.querySelectorAll("*"), (each) => ({
      each,
      at: each.getBoundingClientRect(),
    })),
  );
}

for (const { what, query, window, shown } of CASES) {
  test(`${what}: the box and its buttons stay where they are as texts are read and files chosen`, async ({
    page,
  }) => {
    await page.setViewportSize(window);
    await page.goto(`${fixture("skill-history-box")}${query}`);
    const box = page.getByRole("dialog", { name: "release-notes" });
    // The spinner, by the first of its frames.
    const reading = box.locator('[aria-hidden="true"]', { hasText: "⠋" });

    // The versions are being read. The box grows to its size as it opens.
    await expect(reading).toBeVisible();
    await box.evaluate((element) =>
      Promise.all(element.getAnimations().map((each) => each.finished)),
    );
    const opened = await placesOf(box);
    expect(opened.buttons).toHaveLength(query === "" ? 1 : 2);
    const expectUnmoved = async () => {
      expect(await placesOf(box)).toEqual(opened);
    };
    expect(opened.box.x).toBeGreaterThanOrEqual(0);
    expect(opened.box.y).toBeGreaterThanOrEqual(0);
    expect(opened.box.x + opened.box.width).toBeLessThanOrEqual(window.width);
    expect(opened.box.y + opened.box.height).toBeLessThanOrEqual(window.height);

    const whileReading = await drawnIn(box);
    await release(page, "versions");
    await expect(box.getByRole("button", { name: /long\.md$/ })).toBeVisible();
    // Nothing drawn while the versions were read stands elsewhere now.
    expect(
      await whileReading.evaluate((drawn) =>
        drawn
          .filter(({ each, at }) => {
            const now = each.getBoundingClientRect();
            return each.isConnected && (now.x !== at.x || now.y !== at.y);
          })
          .map(({ each }) => each.textContent),
      ),
    ).toEqual([]);
    await expect(reading).toBeVisible();
    await expectUnmoved();

    await release(page, "SKILL.md");
    await expect(box.getByText(`Step 1 of ${shown}.`)).toBeVisible();
    await expectUnmoved();

    // A much longer file, then a very short one.
    for (const { path, button, says } of [
      {
        path: "references/long.md",
        button: /long\.md$/,
        says: `Line 1 of ${shown}.`,
      },
      {
        path: "scripts/short.sh",
        button: /short\.sh$/,
        says: `the short file, ${shown}`,
      },
    ]) {
      await box.getByRole("button", { name: button }).click();
      await expect(reading).toBeVisible();
      await expectUnmoved();

      await release(page, path);
      await expect(box.getByText(says)).toBeVisible();
      await expectUnmoved();
    }
  });
}

for (const { what, query, last } of [
  { what: "a change", query: "", last: "Line 200 of after." },
  {
    what: "a file shown whole",
    query: "?view=deleted",
    last: "Line 200 of before.",
  },
]) {
  test(`${what} longer than the window is scrolled from the keyboard, its text a stop for Tab under its file's name`, async ({
    page,
  }) => {
    await page.setViewportSize(WIDE);
    await page.goto(`${fixture("skill-history-box")}${query}`);
    const box = page.getByRole("dialog", { name: "release-notes" });
    for (const held of ["versions", "SKILL.md", "references/long.md"])
      await release(page, held);
    const file = box.getByRole("button", { name: /long\.md$/ });
    await file.click();
    const text = box.getByRole("region", { name: "references/long.md" });
    await expect(text.getByText("Line 1 of before.")).toBeVisible();

    // On from the file that was chosen, past what stands between.
    for (let press = 0; press < 12; press += 1) {
      if (await text.evaluate((element) => element === document.activeElement))
        break;
      await page.keyboard.press("Tab");
    }
    await expect(text).toBeFocused();
    const scrolled = () => text.evaluate((element) => element.scrollTop);
    expect(await scrolled()).toBe(0);
    await page.keyboard.press("PageDown");
    await expect.poll(scrolled).toBeGreaterThan(0);
    await page.keyboard.press("End");
    await expect(text.getByText(last)).toBeInViewport();
  });
}
