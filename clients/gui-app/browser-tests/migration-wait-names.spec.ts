import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, isHitAtCentre } from "./support/fixtures.ts";

interface SeedChat {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly archived: boolean;
}

interface RowPlace {
  readonly id: string;
  readonly top: number;
}

const PHONE = { width: 390, height: 844 };

const longChatName =
  "Compare every refund, dispute and chargeback path of the old checkout with the new one, and write down each place where totals can differ";
const nineChats: readonly SeedChat[] = [
  {
    id: "a",
    name: "Plan the checkout move",
    parentId: null,
    createdAt: 1,
    archived: false,
  },
  {
    id: "b",
    name: "Webhook handler",
    parentId: "a",
    createdAt: 2,
    archived: false,
  },
  {
    id: "c",
    name: "Webhook tests",
    parentId: "b",
    createdAt: 3,
    archived: false,
  },
  {
    id: "d",
    name: "Cart totals service",
    parentId: "a",
    createdAt: 4,
    archived: false,
  },
  {
    id: "e",
    name: "Idempotency key",
    parentId: "a",
    createdAt: 5,
    archived: false,
  },
  {
    id: "f",
    name: "Checkout page redesign",
    parentId: null,
    createdAt: 6,
    archived: false,
  },
  {
    id: "g",
    name: "Review the payment form",
    parentId: "f",
    createdAt: 7,
    archived: false,
  },
  { id: "h", name: "Load test", parentId: null, createdAt: 8, archived: false },
  {
    id: "i",
    name: "Refund edge cases",
    parentId: null,
    createdAt: 9,
    archived: false,
  },
];

function chatsForCount(count: number): SeedChat[] {
  return Array.from({ length: count }, (_, index) => {
    const parentId = index % 6 === 0 ? null : `n${String(index - (index % 6))}`;
    return {
      id: `n${String(index)}`,
      name: index === 25 ? longChatName : `Chat number ${String(index + 1)}`,
      parentId,
      createdAt: (index + 1) * 10,
      archived: false,
    };
  });
}

async function answer(page: Page, chats: readonly SeedChat[]): Promise<void> {
  await page.evaluate(
    `window.migrationWaitNames.answer(${JSON.stringify(chats)})`,
  );
}

async function showLesson(
  page: Page,
  chats: readonly SeedChat[],
): Promise<void> {
  await page.evaluate(
    `window.migrationWaitNames.lesson(${JSON.stringify(chats)})`,
  );
}

async function scrollTo(locator: Locator, top: number): Promise<void> {
  await locator.evaluate((element, wantedTop) => {
    if (element.scrollTop === wantedTop) return Promise.resolve();
    return new Promise<void>((resolve) => {
      element.addEventListener("scroll", () => resolve(), { once: true });
      element.scrollTop = wantedTop;
    });
  }, top);
}

async function open(
  page: Page,
  chats: readonly SeedChat[] | null,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(fixture("migration-wait-names"));
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
  if (chats === null) {
    await expect(page.locator("[data-old-row]")).toHaveCount(0);
    const dialog = page.getByRole("dialog");
    if (width < 768) {
      await expect(tabFor(dialog, "Before")).toBeVisible();
    } else {
      await expect(
        dialog.getByRole("heading", { name: "Before" }),
      ).toBeVisible();
    }
    return;
  }
  await answer(page, chats);
  await expect(page.locator("[data-old-row]").first()).toBeVisible();
}

async function listFor(page: Page): Promise<Locator> {
  const list = page
    .locator("[data-old-row]")
    .first()
    .locator("xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]");
  await expect(list).toBeVisible();
  return list;
}

function outerFor(list: Locator): Locator {
  return list.locator("xpath=../..");
}

async function emptyWaitAreas(page: Page): Promise<{
  readonly outer: Locator;
  readonly list: Locator;
}> {
  const areas = page.getByRole("dialog").locator("div.overflow-y-auto");
  await expect(areas).toHaveCount(2);
  return { outer: areas.nth(0), list: areas.nth(1) };
}

async function scrollGreyShapes(list: Locator, outer: Locator): Promise<void> {
  const listMax = await list.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  const outerMax = await outer.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(listMax).toBeGreaterThan(0);
  expect(outerMax).toBeGreaterThan(0);
  await scrollTo(list, Math.min(80, listMax));
  await scrollTo(outer, outerMax);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect
    .poll(() => outer.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
}

async function firstVisibleRow(
  list: Locator,
  outer: Locator,
): Promise<RowPlace> {
  const outerTop = await outer.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  return list.evaluate((element, topOfOuter) => {
    const visibleTop = Math.max(
      element.getBoundingClientRect().top,
      topOfOuter,
    );
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row]"),
    ].find(
      (candidate) =>
        candidate.getBoundingClientRect().bottom > visibleTop + 0.5,
    );
    if (row === undefined) throw new Error("no visible chat row");
    return {
      id: row.dataset.oldRow ?? "",
      top: row.getBoundingClientRect().top - visibleTop,
    };
  }, outerTop);
}

async function expectSamePlace(
  list: Locator,
  outer: Locator,
  initial: RowPlace,
): Promise<void> {
  await expect
    .poll(() => firstVisibleRow(list, outer))
    .toMatchObject({
      id: initial.id,
    });
  expect(
    Math.abs((await firstVisibleRow(list, outer)).top - initial.top),
  ).toBeLessThanOrEqual(1);
}

/** Its tab says how many chats there are once they can be counted. */
function tabFor(dialog: Locator, title: string): Locator {
  return dialog.getByRole("tab", { name: new RegExp(`^${title}`) });
}

async function panelFor(dialog: Locator, title: string): Promise<Locator> {
  const id = await tabFor(dialog, title).getAttribute("aria-controls");
  if (id === null) throw new Error(`tab ${title} has no panel id`);
  return dialog.locator(`[id="${id}"]`);
}

async function phonePlace(panel: Locator): Promise<RowPlace> {
  return panel.evaluate((element) => {
    const dialog = element.closest<HTMLElement>('[data-slot="dialog-content"]');
    const tabs = dialog?.querySelector<HTMLElement>('[role="tablist"]');
    if (dialog === null || tabs === null || tabs === undefined) {
      throw new Error("the phone panel has no dialog or tab bar");
    }
    const top = tabs.getBoundingClientRect().bottom;
    const bottom = dialog.getBoundingClientRect().bottom;
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row]"),
    ].find((candidate) => {
      const box = candidate.getBoundingClientRect();
      return box.top >= top - 0.5 && box.bottom <= bottom;
    });
    if (row === undefined)
      throw new Error("no fully visible chat below the tabs");
    return {
      id: row.dataset.oldRow ?? "",
      top: row.getBoundingClientRect().top - top,
    };
  });
}

async function expectSamePhonePlace(
  panel: Locator,
  initial: RowPlace,
): Promise<void> {
  await expect.poll(() => phonePlace(panel)).toMatchObject({ id: initial.id });
  expect(
    Math.abs((await phonePlace(panel)).top - initial.top),
  ).toBeLessThanOrEqual(1);
}

/** Not every phone's browser holds a scroll place by itself, as this one does. */
async function holdNoPlace(page: Page): Promise<void> {
  await page.addStyleTag({ content: "* { overflow-anchor: none !important }" });
}

async function placeChatUnderTabs(row: Locator): Promise<void> {
  const dialog = row.locator('xpath=ancestor::*[@data-slot="dialog-content"]');
  // The tabs are at the top of the window only once it is scrolled.
  await scrollTo(
    dialog,
    await dialog.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    ),
  );
  const current = await dialog.evaluate((element) => element.scrollTop);
  await scrollTo(
    dialog,
    Math.round(current + (await rowTopBelowTabs(row)) - 2),
  );
}

async function rowTopBelowTabs(row: Locator): Promise<number> {
  return row.evaluate((chat) => {
    const dialog = chat.closest<HTMLElement>('[data-slot="dialog-content"]');
    const tabs = dialog?.querySelector<HTMLElement>('[role="tablist"]');
    if (tabs === null || tabs === undefined) {
      throw new Error("the phone dialog has no tab bar");
    }
    return (
      chat.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom
    );
  });
}

test("After names line up with Before and long names do not scroll sideways", async ({
  page,
}) => {
  await open(
    page,
    [...nineChats, { ...nineChats[2], id: "long", name: longChatName }],
    1440,
    900,
  );

  const before = page
    .getByRole("group", { name: "Before" })
    .getByRole("button");
  const after = page.getByRole("group", { name: "After" }).getByRole("button");
  await expect(before).toHaveCount(10);
  await expect(after).toHaveCount(10);
  for (let index = 0; index < 10; index += 1) {
    const beforeBox = await before.nth(index).boundingBox();
    const afterBox = await after.nth(index).boundingBox();
    expect(beforeBox).not.toBeNull();
    expect(afterBox).not.toBeNull();
    expect(
      Math.abs((afterBox?.y ?? 0) - (beforeBox?.y ?? 0)),
    ).toBeLessThanOrEqual(1);
  }
  const overflow = await page.getByRole("dialog").evaluate((dialog) => ({
    scrollWidth: dialog.scrollWidth,
    clientWidth: dialog.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  const list = await listFor(page);
  const listOverflow = await list.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(listOverflow.scrollWidth).toBeLessThanOrEqual(
    listOverflow.clientWidth,
  );
});

test("The visible chat stays in place while names and rows change", async ({
  page,
}) => {
  await open(page, chatsForCount(48), 1440, 900);
  const list = await listFor(page);
  const outer = outerFor(list);
  await scrollTo(list, 613);
  const initial = await firstVisibleRow(list, outer);

  const withAddedChat = [
    {
      id: "added",
      name: "New chat above",
      parentId: null,
      createdAt: 5,
      archived: false,
    },
    ...chatsForCount(48),
  ];
  await answer(page, withAddedChat);
  await expect(
    page.getByRole("button", { name: "New chat above" }),
  ).toHaveCount(2);
  await expectSamePlace(list, outer, initial);

  const afterDeletion = withAddedChat.filter(
    (chat) => chat.id !== "added" && chat.id !== "n0" && chat.id !== "n7",
  );
  await answer(page, afterDeletion);
  await expect(
    page.getByRole("button", { name: "New chat above" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Chat number 1", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Chat number 8", exact: true }),
  ).toHaveCount(0);
  await expectSamePlace(list, outer, initial);

  const renamed = afterDeletion.map((chat) => ({
    ...chat,
    name: `${chat.name} renamed`,
  }));
  await answer(page, renamed);
  await expect(
    page.getByRole("button", { name: `${longChatName} renamed`, exact: true }),
  ).toHaveCount(2);
  await expectSamePlace(list, outer, initial);
});

test("A chat added above the first one leaves the first one where it is", async ({
  page,
}) => {
  await open(page, chatsForCount(48), 1440, 900);
  const list = await listFor(page);
  const outer = outerFor(list);
  const initial = await firstVisibleRow(list, outer);
  expect(initial.id).toBe("n0");

  const withAddedChat = [
    {
      id: "first",
      name: "First chat",
      parentId: null,
      createdAt: 1,
      archived: false,
    },
    ...chatsForCount(48),
  ];
  await answer(page, withAddedChat);
  await expect(page.getByRole("button", { name: "First chat" })).toHaveCount(2);
  await expectSamePlace(list, outer, initial);
});

async function handover(
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  const chats = chatsForCount(48);
  await open(page, chats, width, height);
  const list = await listFor(page);
  await scrollTo(list, 613);
  const outer = outerFor(list);
  if (height < 600) {
    await scrollTo(outer, 60);
  }
  const selectedId = await list.evaluate((element) => {
    const listBox = element.getBoundingClientRect();
    const rows = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row]"),
    ].filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= listBox.top && box.bottom <= listBox.bottom;
    });
    if (rows.length < 4) throw new Error("expected four fully visible rows");
    return rows[3]?.dataset.oldRow ?? "";
  });
  const selected = page.locator(`[data-old-row="${selectedId}"]`).first();
  await selected.click();
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  const initial = await firstVisibleRow(list, outer);
  expect(initial.top).not.toBe(0);

  await showLesson(page, chats);
  await expect(page.getByRole("heading", { name: "Now" })).toBeVisible();
  const selectedAfter = page.locator(`[data-old-row="${selectedId}"]`).first();
  await expect(selectedAfter).toHaveAttribute("aria-pressed", "true");
  await expectSamePlace(list, outer, initial);
  if (height < 600) {
    await expect
      .poll(() => outer.evaluate((element) => element.scrollTop))
      .toBe(60);
  }
}

test("The lesson keeps the visible chat and its light", async ({ page }) => {
  await handover(page, 1440, 900);
});

test("The short lesson keeps the visible chat and its light while the page scrolls", async ({
  page,
}) => {
  await handover(page, 1024, 480);
});

test("The first visible chat stays put when a hidden row is added above it", async ({
  page,
}) => {
  const chats = chatsForCount(48).map((chat) => ({ ...chat, parentId: null }));
  await open(page, chats, 1024, 240);
  const list = await listFor(page);
  const outer = outerFor(list);
  await scrollTo(list, 613);
  const outerMax = await outer.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  await scrollTo(outer, outerMax);

  const outerTop = await outer.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  const outerScrollTop = await outer.evaluate((element) => element.scrollTop);
  const place = await list.evaluate(
    (element, scroll) => {
      const listTop = element.getBoundingClientRect().top;
      const visibleTop = Math.max(listTop, scroll.outerTop);
      const rows = [...element.querySelectorAll<HTMLElement>("[data-old-row]")];
      const firstVisibleIndex = rows.findIndex(
        (row) => row.getBoundingClientRect().bottom > visibleTop + 0.5,
      );
      const previous = rows.at(firstVisibleIndex - 1);
      const firstVisible = rows.at(firstVisibleIndex);
      if (firstVisible === undefined || previous === undefined) {
        throw new Error("expected a hidden row above a visible row");
      }
      const previousBox = previous.getBoundingClientRect();
      const visibleBox = firstVisible.getBoundingClientRect();
      return {
        hiddenWholeRow: rows.some((row) => {
          const box = row.getBoundingClientRect();
          return box.bottom > listTop && box.bottom <= scroll.outerTop;
        }),
        listTop,
        outerTop: scroll.outerTop,
        outerScrollTop: scroll.outerScrollTop,
        outerMax: scroll.outerMax,
        hiddenId: previous.dataset.oldRow ?? "",
        visibleId: firstVisible.dataset.oldRow ?? "",
        visibleTop: visibleBox.top - visibleTop,
        previousIsHidden: previousBox.bottom <= visibleTop,
      };
    },
    { outerTop, outerScrollTop, outerMax },
  );
  expect(place.listTop).toBeLessThan(place.outerTop);
  expect(place.hiddenWholeRow, JSON.stringify(place)).toBe(true);
  expect(place.previousIsHidden).toBe(true);

  const initial = await firstVisibleRow(list, outer);
  expect(initial.id).toBe(place.visibleId);
  const hidden = chats.find((chat) => chat.id === place.hiddenId);
  const visible = chats.find((chat) => chat.id === place.visibleId);
  if (hidden === undefined || visible === undefined) {
    throw new Error("visible and hidden rows must belong to the answer");
  }
  const insertedChat: SeedChat = {
    id: "between",
    name: "New chat between rows",
    parentId: null,
    createdAt: (hidden.createdAt + visible.createdAt) / 2,
    archived: false,
  };
  await answer(page, [...chats, insertedChat]);
  await expect(
    page.getByRole("button", { name: "New chat between rows" }),
  ).toHaveCount(2);
  await expectSamePlace(list, outer, initial);
});

test("The first visible chat stays put when the list cannot scroll back far enough", async ({
  page,
}) => {
  const chats = chatsForCount(48).map((chat) => ({ ...chat, parentId: null }));
  await open(page, chats, 1024, 240);
  const list = await listFor(page);
  const outer = outerFor(list);
  await scrollTo(list, 40);
  const outerMax = await outer.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  await scrollTo(outer, outerMax);

  const outerTop = await outer.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  const place = await list.evaluate((element, outerTopOfView) => {
    const listTop = element.getBoundingClientRect().top;
    const visibleTop = Math.max(listTop, outerTopOfView);
    const rows = [...element.querySelectorAll<HTMLElement>("[data-old-row]")];
    const firstVisibleIndex = rows.findIndex(
      (row) => row.getBoundingClientRect().bottom > visibleTop + 0.5,
    );
    const hidden = rows.at(firstVisibleIndex - 1);
    const next = rows.at(firstVisibleIndex);
    if (hidden === undefined || next === undefined) {
      throw new Error(
        "expected a whole hidden row before the first visible row",
      );
    }
    const hiddenBox = hidden.getBoundingClientRect();
    const layoutTop = (row: HTMLElement): number => {
      let top = 0;
      let current: Element | null = row;
      while (current instanceof HTMLElement && current !== element) {
        top += current.offsetTop;
        current = current.offsetParent;
      }
      return top;
    };
    return {
      hiddenId: hidden.dataset.oldRow ?? "",
      pairDistance: layoutTop(next) - layoutTop(hidden),
      hiddenBottom: hiddenBox.bottom,
      visibleTop,
      listTop,
      outerTopOfView,
      listScrollTop: element.scrollTop,
    };
  }, outerTop);
  expect(
    place.hiddenBottom,
    JSON.stringify({ ...place, outerMax }),
  ).toBeLessThanOrEqual(place.visibleTop);
  expect(place.pairDistance).toBeGreaterThan(place.listScrollTop);
  const rest = place.pairDistance - place.listScrollTop;
  expect(rest).toBeGreaterThan(1);
  expect(rest).toBeLessThanOrEqual(place.outerTopOfView - place.listTop);

  const initial = await firstVisibleRow(list, outer);
  const hidden = chats.find((chat) => chat.id === place.hiddenId);
  if (hidden === undefined)
    throw new Error("hidden row must belong to the answer");
  await answer(
    page,
    chats.filter((chat) => chat.id !== hidden.id),
  );
  await expect(
    page
      .getByRole("group", { name: "Before" })
      .getByRole("button", { name: hidden.name, exact: true }),
  ).toHaveCount(0);
  await expectSamePlace(list, outer, initial);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBe(0);
});

test("The lesson does not scroll back to a chat that was lit earlier", async ({
  page,
}) => {
  const chats = chatsForCount(48);
  await open(page, chats, 1440, 900);
  const list = await listFor(page);
  const outer = outerFor(list);
  await scrollTo(list, 300);
  const selectedId = await list.evaluate((element) => {
    const listBox = element.getBoundingClientRect();
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row]"),
    ].find((candidate) => {
      const box = candidate.getBoundingClientRect();
      return box.top >= listBox.top && box.bottom <= listBox.bottom;
    });
    if (row === undefined) throw new Error("expected a fully visible chat");
    return row.dataset.oldRow ?? "";
  });
  const selected = page.locator(`[data-old-row="${selectedId}"]`).first();
  await selected.click();
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await scrollTo(
    list,
    (await list.evaluate((element) => element.scrollTop)) + 400,
  );
  const initial = await firstVisibleRow(list, outer);
  expect(initial.id).not.toBe(selectedId);

  await showLesson(page, chats);
  await expect(page.getByRole("heading", { name: "Now" })).toBeVisible();
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expectSamePlace(list, outer, initial);
});

test("A chat lit near the end does not pull the list back", async ({
  page,
}) => {
  const chats = [
    ...chatsForCount(48),
    {
      id: "late",
      name: "Late chat",
      parentId: "late-parent",
      createdAt: 500,
      archived: false,
    },
  ];
  await open(page, chats, 1440, 900);
  const list = await listFor(page);
  const outer = outerFor(list);
  const listEnd = await list.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  await scrollTo(list, listEnd);
  const lateChat = page
    .getByRole("group", { name: "Before" })
    .getByRole("button", { name: "Late chat", exact: true });
  await lateChat.click();
  await expect(lateChat).toHaveAttribute("aria-pressed", "true");
  await scrollTo(list, 0);
  const initial = await firstVisibleRow(list, outer);
  const initialScrollTop = await list.evaluate((element) => element.scrollTop);

  const parentAndLate = [
    ...chats,
    {
      id: "late-parent",
      name: "Late parent",
      parentId: null,
      createdAt: 490,
      archived: false,
    },
  ];
  await answer(page, parentAndLate);
  await expect(
    page.getByRole("button", { name: "Late parent", exact: true }),
  ).toHaveCount(2);
  await expectSamePlace(list, outer, initial);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(
    initialScrollTop,
  );
});

test.describe("phone wait names", () => {
  test.use({ hasTouch: true });

  test("After and Before show the same names, and a Before tap lights its chat under After", async ({
    page,
  }) => {
    const chats = chatsForCount(48);
    await open(page, chats, PHONE.width, PHONE.height);
    const dialog = page.getByRole("dialog");
    const afterTab = tabFor(dialog, "After");
    await expect(afterTab).toHaveAttribute("aria-selected", "true");
    const after = await panelFor(dialog, "After");
    const afterRows = after.getByRole("button");
    await expect(afterRows).toHaveCount(chats.length);
    const namesAfter = await afterRows.allTextContents();

    const beforeTab = tabFor(dialog, "Before");
    await beforeTab.tap();
    await expect(beforeTab).toHaveAttribute("aria-selected", "true");
    const before = await panelFor(dialog, "Before");
    const beforeRows = before.getByRole("button");
    await expect(beforeRows).toHaveCount(chats.length);
    expect(await beforeRows.allTextContents()).toEqual(namesAfter);

    const late = before.getByRole("button", {
      name: "Chat number 48",
      exact: true,
    });
    const maxScroll = await dialog.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    );
    await scrollTo(dialog, maxScroll);
    await expect(late).toBeVisible();
    await late.tap();
    await expect(afterTab).toHaveAttribute("aria-selected", "true");
    const lit = after.getByRole("button", {
      name: "Chat number 48",
      exact: true,
    });
    await expect(lit).toHaveAttribute("aria-pressed", "true");
    expect(await isHitAtCentre(lit)).toBe(true);
  });

  for (const side of ["Before", "After"] as const) {
    test(`the lesson keeps a chat under the tabs when ${side} is shown`, async ({
      page,
    }) => {
      // Now folds the workers, and is still long enough to scroll that far.
      const chats = chatsForCount(240);
      await open(page, chats, PHONE.width, PHONE.height);
      const dialog = page.getByRole("dialog");
      const selectedTab = tabFor(dialog, side);
      await selectedTab.tap();
      await expect(selectedTab).toHaveAttribute("aria-selected", "true");
      const shown = await panelFor(dialog, side);
      const chat = shown.getByRole("button", {
        name: "Chat number 25",
        exact: true,
      });
      await placeChatUnderTabs(chat);
      const initialTop = await rowTopBelowTabs(chat);
      expect(initialTop).toBeGreaterThanOrEqual(0);
      expect(initialTop).toBeLessThan(8);

      await showLesson(page, chats);
      const lessonTabName = side === "After" ? "Now" : "Before";
      const lessonTab = tabFor(dialog, lessonTabName);
      await expect(lessonTab).toHaveAttribute("aria-selected", "true");
      const lesson = await panelFor(dialog, lessonTabName);
      const lessonChat = lesson.getByRole("button", {
        name: "Chat number 25",
        exact: true,
      });
      await expect(lessonChat).toBeVisible();
      expect(
        Math.abs((await rowTopBelowTabs(lessonChat)) - initialTop),
      ).toBeLessThanOrEqual(1);
    });
  }

  test("a chat added above the visible After names leaves them in place", async ({
    page,
  }) => {
    const chats = chatsForCount(48);
    await open(page, chats, PHONE.width, PHONE.height);
    await holdNoPlace(page);
    const dialog = page.getByRole("dialog");
    const after = await panelFor(dialog, "After");
    const maxScroll = await dialog.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    );
    await scrollTo(dialog, Math.min(420, maxScroll));
    const initial = await phonePlace(after);

    const withAdded = [
      {
        id: "added-above",
        name: "New chat above",
        parentId: null,
        createdAt: 5,
        archived: false,
      },
      ...chats,
    ];
    await answer(page, withAdded);
    await expect(
      after.getByRole("button", { name: "New chat above", exact: true }),
    ).toBeVisible();
    await expectSamePhonePlace(after, initial);
  });

  test("the start stays at zero through a new chat and the lesson", async ({
    page,
  }) => {
    const chats = chatsForCount(48);
    await open(page, chats, PHONE.width, PHONE.height);
    const dialog = page.getByRole("dialog");
    await expect
      .poll(() => dialog.evaluate((element) => element.scrollTop))
      .toBe(0);
    const withAdded = [
      {
        id: "added-first",
        name: "First new chat",
        parentId: null,
        createdAt: 5,
        archived: false,
      },
      ...chats,
    ];
    await answer(page, withAdded);
    const after = await panelFor(dialog, "After");
    await expect(
      after.getByRole("button", { name: "First new chat", exact: true }),
    ).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0);

    await showLesson(page, withAdded);
    await expect(tabFor(dialog, "Now")).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0);
  });

  test("a late chat lit under Before does not pull the visible After names back", async ({
    page,
  }) => {
    const chats = [
      ...chatsForCount(48),
      {
        id: "late",
        name: "Late chat",
        parentId: "late-parent",
        createdAt: 500,
        archived: false,
      },
    ];
    await open(page, chats, PHONE.width, PHONE.height);
    await holdNoPlace(page);
    const dialog = page.getByRole("dialog");
    const beforeTab = tabFor(dialog, "Before");
    await beforeTab.tap();
    await expect(beforeTab).toHaveAttribute("aria-selected", "true");
    const before = await panelFor(dialog, "Before");
    const late = before.getByRole("button", {
      name: "Late chat",
      exact: true,
    });
    const end = await dialog.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    );
    await scrollTo(dialog, end);
    await late.tap();
    const after = await panelFor(dialog, "After");
    await expect(tabFor(dialog, "After")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      after.getByRole("button", { name: "Late chat", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    const middle = await dialog.evaluate(
      (element) => (element.scrollHeight - element.clientHeight) / 2,
    );
    await scrollTo(dialog, middle);
    const initial = await phonePlace(after);
    const withParent = [
      ...chats,
      {
        id: "late-parent",
        name: "Late parent",
        parentId: null,
        createdAt: 490,
        archived: false,
      },
    ];
    await answer(page, withParent);
    await expect(
      after.getByRole("button", { name: "Late parent", exact: true }),
    ).toHaveCount(1);
    await expectSamePhonePlace(after, initial);
  });

  test("the first names start at the first chat, wherever the grey shapes were scrolled", async ({
    page,
  }) => {
    await open(page, null, 360, 320);
    const dialog = page.getByRole("dialog");
    await tabFor(dialog, "Before").tap();
    const end = await dialog.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    );
    await scrollTo(dialog, end);

    await answer(page, chatsForCount(48));
    const before = await panelFor(dialog, "Before");
    const first = before.getByRole("button", {
      name: "Chat number 1",
      exact: true,
    });
    await expect(first).toBeVisible();
    expect(await rowTopBelowTabs(first)).toBeGreaterThanOrEqual(0);
  });
});

test("The lesson starts at its first chat after grey shapes were scrolled", async ({
  page,
}) => {
  const chats = chatsForCount(9);
  await open(page, null, 1024, 480);
  const { list, outer } = await emptyWaitAreas(page);
  await scrollGreyShapes(list, outer);

  await showLesson(page, chats);
  await expect(page.getByRole("heading", { name: "Now" })).toBeVisible();
  const lessonList = await listFor(page);
  const lessonOuter = outerFor(lessonList);
  expect(await lessonList.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await lessonOuter.evaluate((element) => element.scrollTop)).toBe(0);
  expect((await firstVisibleRow(lessonList, lessonOuter)).id).toBe("n0");
});

test("The first names start at the first chat after grey shapes were scrolled", async ({
  page,
}) => {
  await open(page, null, 1024, 240);
  const { list, outer } = await emptyWaitAreas(page);
  await scrollGreyShapes(list, outer);

  const chats = chatsForCount(9);
  await answer(page, chats);
  await expect(page.locator('[data-old-row="n0"]')).toHaveCount(1);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await outer.evaluate((element) => element.scrollTop)).toBe(0);
  const first = await firstVisibleRow(list, outer);
  expect(first.id).toBe("n0");
  expect(first.top).toBeGreaterThanOrEqual(0);
});

test("The place of the names outlasts an empty answer", async ({ page }) => {
  const chats = chatsForCount(48);
  await open(page, chats, 1024, 480);
  const list = await listFor(page);
  const outer = outerFor(list);
  await scrollTo(list, 613);
  await scrollTo(outer, 60);
  const initial = await firstVisibleRow(list, outer);

  await answer(page, []);
  await expect(page.locator("[data-old-row]")).toHaveCount(0);
  const emptyAreas = await emptyWaitAreas(page);
  await scrollGreyShapes(emptyAreas.list, emptyAreas.outer);

  await answer(page, chats);
  await expect(page.locator("[data-old-row]").first()).toBeVisible();
  await expectSamePlace(list, outer, initial);

  await answer(page, []);
  await expect(page.locator("[data-old-row]")).toHaveCount(0);
  await scrollGreyShapes(emptyAreas.list, emptyAreas.outer);
  await showLesson(page, chats);
  await expect(page.getByRole("heading", { name: "Now" })).toBeVisible();
  const lessonList = await listFor(page);
  const lessonOuter = outerFor(lessonList);
  await expectSamePlace(lessonList, lessonOuter, initial);
});

test("A chat whose parent arrives keeps its place at the top", async ({
  page,
}) => {
  const orphanId = "n25";
  const chats = chatsForCount(48).map((chat) =>
    chat.id === orphanId ? { ...chat, parentId: "arriving-parent" } : chat,
  );
  await open(page, chats, 1440, 900);
  const list = await listFor(page);
  const outer = outerFor(list);
  const orphan = page.locator(`[data-old-row="${orphanId}"]`);
  const startingHeight = await orphan.evaluate(
    (row) => row.getBoundingClientRect().height,
  );
  expect(startingHeight).toBe(36);

  const scrollTop = await list.evaluate((element) => element.scrollTop);
  const rowTop = await orphan.evaluate(
    (row) => row.getBoundingClientRect().top,
  );
  const listTop = await list.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  await scrollTo(list, scrollTop + rowTop - listTop + 8);
  const initial = await firstVisibleRow(list, outer);
  expect(initial.id).toBe(orphanId);
  expect(initial.top).toBeLessThan(0);
  expect(initial.top).toBeGreaterThanOrEqual(-9);
  expect(initial.top).toBeLessThanOrEqual(-7);

  const withParent = [
    ...chats,
    {
      id: "arriving-parent",
      name: "Parent that arrived",
      parentId: null,
      createdAt: 255,
      archived: false,
    },
  ];
  await answer(page, withParent);
  await expect(
    page.getByRole("button", { name: "Parent that arrived", exact: true }),
  ).toHaveCount(2);
  await expect
    .poll(() => orphan.evaluate((row) => row.getBoundingClientRect().height))
    .toBe(28);
  await expectSamePlace(list, outer, initial);
});
