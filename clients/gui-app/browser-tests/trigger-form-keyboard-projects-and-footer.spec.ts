import { expect, test, type Locator } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  type CountRequest,
  PHONE,
  SETTINGS,
  WIDE,
  answerProjects,
  event,
  expectAboveFoot,
  filter,
  openNewForm,
  openPagerDuty,
  openPlaces,
  openTriggers,
  placeControl,
  placeList,
  shoot,
} from "./support/trigger-form.ts";

test.describe("trigger form, a list of 60 projects", () => {
  test.use({ viewport: { width: WIDE.width, height: WIDE.height } });

  /** A search that matches nothing reads every page and asks for no number. */
  async function readEveryPage(list: Locator): Promise<void> {
    const search = list.getByRole("combobox");
    await search.fill("no such project");
    await expect(list.getByText("No matches")).toBeVisible();
    await search.fill("");
    await expect(list.getByRole("option")).toHaveCount(61);
  }

  test("opens on the chosen project near the end, with its number", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "many-projects");
    let list = await openPlaces(page, form);
    await readEveryPage(list);
    await list.getByRole("option", { name: /^service-57/ }).click();
    await expect(list).toHaveCount(0);

    list = await openPlaces(page, form);
    const chosen = list.getByRole("option", { name: /^service-57/ });
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await expect(chosen).toContainText("57 last week");
  });

  test("asks for numbers only for the rows a scroll rests on", async ({
    page,
  }) => {
    await page.clock.install();
    const form = await openNewForm(page, WIDE, "many-projects");
    const list = await openPlaces(page, form);
    await readEveryPage(list);
    await expect(list.getByText("9 last week")).toBeVisible();
    const requests = (): Promise<ReadonlyArray<CountRequest>> =>
      page.evaluate(
        () =>
          (
            window as Window & {
              __botRowProbe?: {
                countRequests: () => ReadonlyArray<CountRequest>;
              };
            }
          ).__botRowProbe?.countRequests() ?? [],
      );
    const before = (await requests()).length;
    // The page's clock stands still but for the steps below, each shorter than
    // the rest a scroll needs.
    await page.clock.pauseAt(Date.now() + 60_000);
    const pane = list.getByRole("listbox");
    for (const share of [0.2, 0.4, 0.6]) {
      await pane.evaluate(
        (node, at) =>
          new Promise<void>((resolve) => {
            node.addEventListener("scroll", () => resolve(), { once: true });
            node.scrollTop = node.scrollHeight * at;
          }),
        share,
      );
      await page.clock.runFor(60);
    }
    await page.clock.runFor(1_000);

    // One request for each place, for the ten rows from where it stopped.
    await expect.poll(async () => (await requests()).length).toBe(before + 10);
    const sent = (await requests()).slice(before);
    expect(sent.map(({ scopeKeys }) => scopeKeys.length)).toEqual(
      Array.from({ length: 10 }, () => 1),
    );
    const asked = sent.map(({ scopeKeys }) =>
      Number(scopeKeys[0].split(":")[1]),
    );
    // Row 36 of 61 is where the scroll stopped.
    expect(Math.min(...asked)).toBeGreaterThanOrEqual(36);
    expect(Math.max(...asked)).toBeLessThanOrEqual(47);
  });
});

test.describe("trigger form, by keyboard", () => {
  test.use({ viewport: { width: WIDE.width, height: WIDE.height } });

  test("Tab goes from the place to Save in the order drawn", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "normal");
    await event(form, "Alert triggered").click();
    await expect(filter(form, "Rule")).toHaveText("Any rule · 1 of 3");
    await placeControl(form).focus();
    const stops = [
      placeControl(form),
      event(form, "Issue created"),
      filter(form, "Level"),
      event(form, "Issue regressed"),
      event(form, "Issue resolved"),
      event(form, "Issue assigned"),
      event(form, "Alert triggered"),
      filter(form, "Rule"),
      form.getByRole("button", { name: "Cancel" }),
      form.getByRole("button", { name: "Save" }),
    ];
    for (const stop of stops) {
      await expect(stop).toBeFocused();
      await page.keyboard.press("Tab");
    }
  });

  test("a list of projects that is read late keeps the keyboard", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "projects-held");
    await placeControl(form).focus();
    await page.keyboard.press("Enter");
    const list = placeList(page);
    await expect(list.getByText("Loading projects")).toBeVisible();
    await answerProjects(page, "failed");
    const again = list.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();

    // A retry that fails too: the arrows still move, and Tab finds the button.
    await answerProjects(page, null);
    await again.focus();
    await page.keyboard.press("Enter");
    await expect(again).toHaveCount(0);
    await expect(list.getByRole("listbox")).toBeFocused();
    await answerProjects(page, "failed");
    await expect(again).toBeVisible();
    await expect(list.getByRole("listbox")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(again).toBeFocused();

    // One that succeeds: the search field takes what is typed.
    await answerProjects(page, "listed");
    await page.keyboard.press("Enter");
    await expect(list.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(placeControl(form)).toBeFocused();
  });

  test("the search field takes the keyboard when the projects arrive", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "projects-held");
    await placeControl(form).focus();
    await page.keyboard.press("Enter");
    const list = placeList(page);
    await expect(list.getByText("Loading projects")).toBeVisible();

    await answerProjects(page, "listed");
    await expect(list.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("web");
    await expect(list.getByRole("combobox")).toHaveValue("web");
  });

  test("Escape in an open list closes the list and not the window", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "normal");
    const dialog = page.getByRole("dialog", SETTINGS);
    for (const [control, list] of [
      [placeControl(form), placeList(page)],
      [filter(form, "Level"), page.getByRole("menu")],
    ]) {
      await control.focus();
      await page.keyboard.press("Enter");
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(control).toBeFocused();
      await expect(dialog).toBeVisible();
    }
  });
});

test("a low window keeps Save in view, and a field moved to above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: WIDE.width, height: 460 });
  const form = await openPagerDuty(page, WIDE, "pagerduty-stored");
  await expect(form.getByRole("button", { name: "Save" })).toBeInViewport({
    ratio: 1,
  });
  await form.getByRole("checkbox", { name: "Incident triggered" }).focus();
  for (let press = 0; press < 12; press += 1) await page.keyboard.press("Tab");
  await expect(
    form.getByRole("checkbox", { name: "No priority" }),
  ).toBeFocused();
  await expectAboveFoot(form, "No priority");
});

/** Cancel and Save are whole inside the window, with nothing scrolled to them. */
async function expectFootUnscrolled(form: Locator): Promise<void> {
  const dialog = form.page().getByRole("dialog", SETTINGS);
  const scrolled = await dialog.evaluate((root) =>
    [root, ...root.querySelectorAll("*")].some((node) => node.scrollTop > 0),
  );
  expect(scrolled).toBe(false);
  const outer = await boxOf(dialog);
  for (const name of ["Cancel", "Save"]) {
    const button = form.getByRole("button", { name });
    await expect(button).toBeInViewport({ ratio: 1 });
    const box = await boxOf(button);
    expect(box.y + box.height).toBeLessThan(outer.y + outer.height);
  }
}

const SMALL = { name: "small", width: 1024, height: 640, touch: false };

for (const size of [WIDE, SMALL, PHONE])
  test.describe(`Cancel and Save without scrolling, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("under every event of GitHub", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "github-events");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      await dialog.getByRole("button", { name: "GitHub" }).click();
      const form = dialog.getByRole("group", { name: /^New GitHub / });
      // Only a saved trigger can still list the retired check-suite event.
      await expect(form.getByRole("checkbox")).toHaveCount(10);
      await shoot(page, info, `foot-github-${size.name}`);
      await expectFootUnscrolled(form);
    });

    test("under a long count, a hidden filter and a failed save", async ({
      page,
    }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-longest");
      const week = form.getByText(
        "Last 7 days: 2,000 or more incidents, 1,000 or more high",
      );
      await expect(week).toBeVisible();
      const lines = await week.evaluate(
        (node) =>
          node.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(node).lineHeight),
      );
      // The window holds the longest count on one line, a phone doesn't.
      expect(lines > 1.5).toBe(size.touch);
      await expect(form.getByText("A priority filter is on")).toBeVisible();
      await event(form, "Incident reopened").click();
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form.getByText("Couldn't save")).toBeVisible();
      await shoot(page, info, `foot-pagerduty-${size.name}`);
      await expectFootUnscrolled(form);
      // The foot stands in view by itself, so the fields have to clear it too.
      await expect(form.getByText("A priority filter is on")).toBeInViewport({
        ratio: 1,
      });
    });
  });
