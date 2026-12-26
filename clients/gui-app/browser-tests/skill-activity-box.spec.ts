import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// The box a row of Activity opens has one height, so that neither it nor its
// buttons move from under the pointer as texts are read and files chosen, and
// nothing in it is drawn in a place it does not keep. The `skill-activity-box`
// fixture mounts the real `ActivityChangeDialog` and holds every answer until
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
  // A removed skill has its own layout: a tree of files beside their text.
  {
    what: "a removed skill, in a wide window",
    query: "?view=removed",
    window: WIDE,
    shown: "before",
  },
];

function release(page: Page, key: string): Promise<void> {
  return page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("skills-release", { detail }));
  }, key);
}

/** Where the box is and how large, and where its Close button at the foot is. */
async function placesOf(box: Locator) {
  const close = box
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button", { name: "Close" });
  return { box: await boxOf(box), close: await boxOf(close) };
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
  test(`${what}: the box and its Close button stay where they are as texts are read and files chosen`, async ({
    page,
  }) => {
    await page.setViewportSize(window);
    await page.goto(`${fixture("skill-activity-box")}${query}`);
    const box = page.getByRole("dialog", { name: "release-notes" });
    // The spinner, by the first of its frames.
    const reading = box.locator('[aria-hidden="true"]', { hasText: "⠋" });

    // The versions are being read. The box grows to its size as it opens.
    await expect(reading).toBeVisible();
    await box.evaluate((element) =>
      Promise.all(element.getAnimations().map((each) => each.finished)),
    );
    const opened = await placesOf(box);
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
