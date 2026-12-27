import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { underItsHeading } from "./support/table-headings.ts";

// A few hundred skills in a 600px pane: only the rows near the screen are
// drawn. The `skill-table-long` fixture mounts the real `SkillListTab` over
// `skill-000` to `skill-299`, in that order.

/** Three blocks of rows and the heads: what a screen and a screen each way hold. */
const MOST_ROWS_DRAWN = 81;

function skillName(index: number): string {
  return `skill-${String(index).padStart(3, "0")}`;
}

async function openTable(page: Page, query: string) {
  await page.goto(`${fixture("skill-table-long")}${query}`);
  const table = page.getByRole("table", { name: "Skills" });
  const first = table.getByRole("button", { name: /^skill-000/ });
  await expect(first).toBeVisible();
  const pane = page.locator("[data-settings-panel-pane]");
  return { table, first, pane };
}

interface SkillsChange {
  readonly added: number;
  readonly dropped: number;
  readonly changed: readonly string[];
}

/** Others change the list, as the fixture's page takes it. */
async function changeSkills(page: Page, change: SkillsChange): Promise<void> {
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("skills-change", { detail }));
  }, change);
}

/** Whose row the keyboard is in. */
function skillOfFocusedRow(page: Page): Promise<string | undefined> {
  return page
    .locator(":focus")
    .evaluate(
      (element) =>
        /skill-\d+/.exec(element.closest("[role=row]")?.textContent ?? "")?.[0],
    );
}

function scrolledBy(pane: Locator): Promise<number> {
  return pane.evaluate((element) => element.scrollTop);
}

test("draws only the rows near the screen, and says how many there are", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");

  await expect(table).toHaveAttribute("aria-rowcount", "301");
  await expect
    .poll(() => table.getByRole("row").count())
    .toBeLessThanOrEqual(MOST_ROWS_DRAWN);

  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  await expect(
    table.getByRole("button", { name: /^skill-299/ }),
  ).toBeInViewport();
  await expect
    .poll(() => table.getByRole("row").count())
    .toBeLessThanOrEqual(MOST_ROWS_DRAWN);
});

test("keeps the heading of the rows on screen at the top, far down the list", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "?group=who");

  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });

  const heading = table.getByRole("button", { name: /^All of Acme/ });
  await expect
    .poll(async () => (await boxOf(heading)).y - (await boxOf(pane)).y)
    .toBeCloseTo(0, -1);
});

for (const size of ["wide", "narrow"]) {
  test(`keeps Shift+Tab clear of the group heading in a ${size} pane`, async ({
    page,
  }) => {
    const { table, pane } = await openTable(page, "?group=who");
    if (size === "narrow") {
      await pane.evaluate((element) => {
        element.style.width = "88px";
      });
    }
    const last = table.getByRole("button", { name: /^skill-299/ });
    // The list revises its height as the narrower rows come into view.
    await expect
      .poll(async () => {
        await pane.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        return last.isVisible();
      })
      .toBe(true);
    await last.focus();

    for (let press = 1; press <= 30; press += 1) {
      await page.keyboard.press("Shift+Tab");
      await nextFrames(page, 2);
      expect(
        await underItsHeading(page),
        `press ${String(press)}`,
      ).toBeLessThanOrEqual(1);
    }
  });
}

test("keeps the heading in view when its long group is folded from the middle", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "?group=who");
  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });
  const heading = table.getByRole("button", { name: /^All of Acme/ });

  await heading.click();

  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await expect(heading).toBeInViewport();
});

test("is as long in a narrow pane as its rows are high there, before the far ones are drawn", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");
  await pane.evaluate((element) => {
    element.style.width = "360px";
  });

  // Within five rows of the 300. A row is higher here than in a wide pane.
  const firstRow = table.getByRole("row").nth(1);
  await expect
    .poll(
      async () => (await boxOf(table)).height / (await boxOf(firstRow)).height,
    )
    .toBeCloseTo(300, -1);
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    table.getByRole("button", { name: /^skill-299/ }),
  ).toBeInViewport();
});

test("passes no row over as Tab goes from one to the next", async ({
  page,
}) => {
  const { first } = await openTable(page, "");
  await first.focus();

  // A row has several controls: Tab stays in it or goes on to the next one.
  for (let index = 0; index < 60;) {
    await page.keyboard.press("Tab");
    const skill = await skillOfFocusedRow(page);
    if (skill === skillName(index)) continue;
    index += 1;
    expect(skill).toBe(skillName(index));
  }
});

test("goes on with PageDown after the focused row has left the screen", async ({
  page,
}) => {
  const { first, pane } = await openTable(page, "");
  await first.focus();

  for (let press = 0; press < 8; press += 1) {
    const before = await scrolledBy(pane);
    // A press while the list still moves can be lost in the browser. The
    // promise is held in an object, so that this returns as it is listening.
    const scroll = await pane.evaluateHandle((element) => ({
      ended: new Promise((resolve) => {
        element.addEventListener("scrollend", resolve, { once: true });
      }),
    }));
    await page.keyboard.press("PageDown");
    await scroll.evaluate(({ ended }) => ended.then(() => undefined));
    expect(await scrolledBy(pane)).toBeGreaterThan(before);
  }

  expect(await scrolledBy(pane)).toBeGreaterThan(3000);
  await expect(first).toBeFocused();
  await expect(first).not.toBeInViewport();
});

/**
 * What others do to the list while somebody is on `skill-123`: by the order of
 * the table, the newest on top.
 */
const CHANGES = [
  {
    what: "three skills come in on top",
    change: { added: 3, dropped: 0, changed: [] },
  },
  {
    what: "a whole repository of skills comes in on top",
    change: { added: 200, dropped: 0, changed: [] },
  },
  {
    what: "the last four go",
    change: { added: 0, dropped: 4, changed: [] },
  },
  {
    what: "three come in on top and the last 38 go",
    change: { added: 3, dropped: 38, changed: [] },
  },
  {
    what: "a skill above the screen is changed and moves to the top",
    change: { added: 0, dropped: 0, changed: ["skill-105"] },
  },
  {
    what: "skills below it are changed and move to the top",
    change: { added: 0, dropped: 0, changed: ["skill-125", "skill-126"] },
  },
];

for (const { what, change } of CHANGES) {
  for (const focused of [false, true]) {
    test(`keeps a row in its place, ${focused ? "with the keyboard on it" : "with nothing focused"}, as ${what}`, async ({
      page,
    }) => {
      const { table, pane } = await openTable(page, "");
      await pane.evaluate((element) => {
        element.scrollTop = 5400;
      });
      const row = table.getByRole("button", { name: /^skill-123/ });
      await row.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      if (focused) await row.focus();
      const before = await boxOf(row);

      await changeSkills(page, change);

      await expect(table).toHaveAttribute(
        "aria-rowcount",
        String(301 + change.added - change.dropped),
      );
      // Twice over, as a row that is only passing by would hold once.
      for (let look = 0; look < 2; look += 1) {
        await expect
          .poll(async () => (await boxOf(row)).y)
          .toBeCloseTo(before.y, 0);
        await nextFrames(page, 10);
      }
      if (focused) await expect(row).toBeFocused();
    });
  }
}

test("goes on with Tab from a row that has left the screen", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");
  // The row's last control, after which Tab leaves it.
  await table.getByRole("button", { name: "Delete skill-000" }).focus();
  await pane.evaluate((element) => {
    element.scrollTop = 6000;
  });
  await expect(
    table.getByRole("button", { name: /^skill-125/ }),
  ).toBeInViewport();

  await page.keyboard.press("Tab");

  await expect(
    table.getByRole("checkbox", { name: "Select skill-001" }),
  ).toBeFocused();
  await expect(page.locator(":focus")).toBeInViewport();
});

test("is as long as it was while a focused row far from the screen stays drawn", async ({
  page,
}) => {
  const { first, pane } = await openTable(page, "");
  const length = () => pane.evaluate((element) => element.scrollHeight);
  await pane.evaluate((element) => {
    element.scrollTop = 3000;
  });
  const before = await length();
  await pane.evaluate((element) => {
    element.scrollTop = 0;
  });
  await first.focus();
  await pane.evaluate((element) => {
    element.scrollTop = 9000;
  });
  await nextFrames(page, 10);

  expect(await length()).toBe(before);
});

test("leaves no empty line at the top when a skill on the screen moves there", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");
  const firstRow = table.getByRole("row").nth(1);
  const topRow = await boxOf(firstRow);
  await pane.evaluate((element) => {
    element.scrollTop = 300;
  });
  await nextFrames(page, 3);

  await changeSkills(page, { added: 0, dropped: 0, changed: ["skill-010"] });
  await pane.evaluate((element) => {
    element.scrollTop = 0;
  });

  await expect(firstRow).toContainText("skill-010");
  expect((await boxOf(firstRow)).y).toBeCloseTo(topRow.y, 0);
  await expect(table.getByRole("row").nth(2)).toContainText("skill-000");
});

for (const keyboard of ["never on it", "on it", "on it before"] as const) {
  test(`keeps the first row on the screen in its place when one below it moves to the top, with the keyboard ${keyboard}`, async ({
    page,
  }) => {
    const { table, pane } = await openTable(page, "");
    // Back a little, so that the list has not looked at the page since.
    for (const scrollTop of [5400, 4900]) {
      await pane.evaluate((element, to) => {
        element.scrollTop = to;
      }, scrollTop);
      await nextFrames(page, 3);
    }
    const shown = await table.getByRole("row").evaluateAll((rows) => {
      const box = rows[0].closest("[data-settings-panel-pane]");
      const top = box?.getBoundingClientRect().top ?? 0;
      const first = rows
        .slice(1)
        .findIndex((row) => row.getBoundingClientRect().bottom > top);
      return rows
        .slice(first + 1, first + 6)
        .map((row) => /skill-\d+/.exec(row.textContent)?.[0] ?? "");
    });
    const rowOf = (skill: string) =>
      table.getByRole("button", { name: new RegExp(`^${skill}`) });
    if (keyboard !== "never on it") await rowOf(shown[4]).focus();
    if (keyboard === "on it before") await rowOf(shown[4]).blur();
    const before = await boxOf(rowOf(shown[0]));

    await changeSkills(page, { added: 0, dropped: 0, changed: [shown[4]] });

    await nextFrames(page, 10);
    expect((await boxOf(rowOf(shown[0]))).y).toBeCloseTo(before.y, 0);
  });
}

test("keeps the first row under a heading at the top in its place when a skill further down the group is changed", async ({
  page,
}) => {
  const { table } = await openTable(page, "?group=who");
  const heading = table.getByRole("button", { name: /^Release/ });
  // Twice, as the rows it passes are measured only then.
  for (let time = 0; time < 2; time += 1) {
    await heading.evaluate((element) =>
      element.scrollIntoView({ block: "start" }),
    );
    await nextFrames(page, 3);
  }
  const first = table.getByRole("button", { name: /^skill-150/ });
  const before = await boxOf(first);

  await changeSkills(page, { added: 0, dropped: 0, changed: ["skill-155"] });

  await nextFrames(page, 10);
  expect((await boxOf(first)).y).toBeCloseTo(before.y, 0);
});

test("keeps the keyboard on a row of the first screen that moves to the top", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");
  for (const scrollTop of [300, 0]) {
    await pane.evaluate((element, to) => {
      element.scrollTop = to;
    }, scrollTop);
    await nextFrames(page, 3);
  }
  const row = table.getByRole("button", { name: /^skill-003/ });
  await row.focus();

  await changeSkills(page, { added: 0, dropped: 0, changed: ["skill-003"] });

  await expect(table.getByRole("row").nth(1)).toContainText("skill-003");
  await expect(row).toBeFocused();
});

test("draws no more rows after another tab of the app was in front", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "?group=who");
  await nextFrames(page, 10);
  const before = await table.getByRole("row").count();

  await pane.evaluate((element) => {
    element.style.display = "none";
  });
  await nextFrames(page, 10);
  await pane.evaluate((element) => {
    element.style.display = "";
  });
  await nextFrames(page, 10);

  expect(await table.getByRole("row").count()).toBe(before);
});
