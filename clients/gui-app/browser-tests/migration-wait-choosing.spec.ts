import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

interface SeedChat {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly archived: boolean;
}

interface ComputerChat {
  readonly chatId: string;
  readonly title: string;
  readonly parentChatId: string | null;
  readonly createdAt: number;
  readonly archived: boolean;
  readonly canChoose: boolean;
  readonly role: { readonly kind: "bot" | "agent" } | null;
}

declare global {
  interface Window {
    migrationWaitChoosing: {
      externalThread: () => void;
      answer(
        chats: readonly SeedChat[],
        computerChats: readonly ComputerChat[],
      ): void;
      kept: {
        requests: number;
        delayMs: number;
        refuse: { chatId: string; reason: string }[];
      };
    };
  }
}

function bots(
  count: number,
  long: boolean,
): {
  readonly chats: SeedChat[];
  readonly computers: ComputerChat[];
} {
  const chats: SeedChat[] = Array.from({ length: count }, (_, index) => {
    const name =
      long && index === 0
        ? "Long chat ".concat("x".repeat(120))
        : `Bot ${String(index)}`;
    return {
      id: `bot-${String(index)}`,
      name,
      parentId: null,
      createdAt: index,
      archived: false,
    };
  });
  return {
    chats,
    computers: chats.map((chat) => ({
      chatId: chat.id,
      title: chat.name,
      parentChatId: null,
      createdAt: chat.createdAt,
      archived: false,
      canChoose: true,
      role: { kind: "bot" },
    })),
  };
}

async function open(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(fixture("migration-wait-choosing"));
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
}

async function answer(
  page: Page,
  chats: readonly SeedChat[],
  computers: readonly ComputerChat[],
): Promise<void> {
  await page.evaluate(
    ({ rows, local }) => window.migrationWaitChoosing.answer(rows, local),
    { rows: chats, local: computers },
  );
}

async function hoverRow(page: Page, name: string): Promise<void> {
  await page
    .getByRole("group", { name: "After" })
    .filter({ hasText: name })
    .last()
    .hover();
}

test("keeps the list inside the dialog and opens a hovered middle row", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(13, false);
  await answer(page, data.chats, data.computers);
  const dialog = page.getByTestId("epic-migration-modal");
  await hoverRow(page, "Bot 3");
  await page.getByRole("button", { name: "Change to… Bot 3" }).click();
  const list = page.getByRole("listbox", { name: "Change to" });
  await list.waitFor();
  const listBounds = await boxOf(list);
  await page.mouse.move(listBounds.x + 12, listBounds.y + 12);
  await page.mouse.wheel(60, 0);
  const scrollOffsets = await dialog.evaluate((element) =>
    [element, ...element.querySelectorAll<HTMLElement>("*")].map(
      (child) => child.scrollLeft,
    ),
  );
  expect(scrollOffsets.every((offset) => offset === 0)).toBe(true);
  const bounds = await dialog.evaluate((element) => {
    const root = element.getBoundingClientRect();
    return [...element.querySelectorAll<HTMLElement>("*")].every((child) => {
      const rect = child.getBoundingClientRect();
      return (
        rect.width === 0 ||
        (rect.left >= root.left - 1 && rect.right <= root.right + 1)
      );
    });
  });
  expect(bounds).toBe(true);
});

test("keeps search at the same height while filtering the choice list", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(13, false);
  await answer(page, data.chats, data.computers);
  await hoverRow(page, "Bot 3");
  await page.getByRole("button", { name: "Change to… Bot 3" }).click();
  const list = page.getByRole("listbox", { name: "Change to" });
  const search = list.getByPlaceholder("Find a bot");
  await expect(list.getByRole("option")).toHaveCount(13);
  let previousY: number | undefined;
  let stableY = -1;
  await expect
    .poll(async () => {
      const y = Math.round((await search.boundingBox())?.y ?? -1);
      if (y === previousY) {
        stableY = y;
        return y;
      }
      previousY = y;
      return -1;
    })
    .not.toBe(-1);
  await expect
    .poll(async () => Math.round((await search.boundingBox())?.y ?? -1))
    .toBe(stableY);
  await search.click();
  await search.pressSequentially("12");
  await expect(list.getByRole("option")).toHaveCount(2);
  await expect(list.getByRole("option").nth(0)).toHaveText("A bot of its own");
  await expect(list.getByRole("option").nth(1)).toHaveText("Bot 12");
  expect((await boxOf(search)).y).toBeCloseTo(stableY, 0);
});

/** Tab alone tells nothing: Chrome goes on from where the lost focus was. */
function hasFocusInRow(button: Element): boolean {
  const row = button.closest("[data-lit]");
  return row !== null && row.contains(document.activeElement);
}

test("the focus goes with a moved bot after a choice and Undo", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(3, false);
  const worker: SeedChat = {
    id: "worker",
    name: "Worker",
    parentId: "bot-0",
    createdAt: 4,
    archived: false,
  };
  const workerComputer: ComputerChat = {
    chatId: worker.id,
    title: worker.name,
    parentChatId: worker.parentId,
    createdAt: worker.createdAt,
    archived: false,
    canChoose: true,
    role: { kind: "agent" },
  };
  await answer(
    page,
    [...data.chats, worker],
    [...data.computers, workerComputer],
  );
  // The list is gone long before the answer, and its button with it.
  await page.evaluate(() => {
    window.migrationWaitChoosing.kept.delayMs = 400;
  });
  const change = page.getByRole("button", { name: "Change to… Bot 1" });
  const undo = page.getByRole("button", { name: "Undo" });
  await change.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: "Bot 0" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(undo).toBeVisible();
  await expect.poll(() => change.evaluate(hasFocusInRow)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(change).toBeFocused();
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(undo).toHaveCount(0);
  await expect(page.getByText("Changing")).toHaveCount(0);
  await expect.poll(() => change.evaluate(hasFocusInRow)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(change).toBeFocused();
});

test.describe("phone touch", () => {
  test.use({ hasTouch: true });

  test("shows phone choice and refusal text within the touch window", async ({
    page,
  }) => {
    await open(page, 390, 844);
    const data = bots(3, false);
    await answer(page, data.chats, data.computers);
    await page.getByRole("tab", { name: /^After/ }).tap();
    await page.getByRole("button", { name: "Bot 0" }).tap();
    await page.getByRole("tab", { name: "A worker of" }).tap();
    await page.getByRole("option", { name: "Bot 1" }).tap();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(page.getByRole("status").last()).toContainText(
      "Bot 0 will be a worker",
    );
    const requestCount = await page.evaluate(
      () => window.migrationWaitChoosing.kept.requests,
    );
    await page.getByRole("button", { name: "Undo" }).tap();
    await expect
      .poll(() =>
        page.evaluate(() => window.migrationWaitChoosing.kept.requests),
      )
      .toBeGreaterThan(requestCount);
    await page.evaluate(() => {
      window.migrationWaitChoosing.kept.refuse.push({
        chatId: "bot-2",
        reason: "bot-archived",
      });
    });
    await page.getByRole("button", { name: "Bot 2" }).tap();
    await page.getByRole("tab", { name: "A worker of" }).tap();
    await page.getByRole("option", { name: "Bot 1" }).tap();
    await expect(
      page.getByText("Couldn't change: that bot cannot take it"),
    ).toBeVisible();
    const botNameX = await textLeft(page, "Bot 2", "Bot 2");
    const botReasonX = await textLeft(page, "Bot 2", "Couldn't");
    expect(Math.abs(botNameX - botReasonX)).toBeLessThanOrEqual(1);
    const worker: SeedChat = {
      id: "worker",
      name: "Worker row",
      parentId: "bot-1",
      createdAt: 10,
      archived: false,
    };
    const workerComputer: ComputerChat = {
      chatId: worker.id,
      title: worker.name,
      parentChatId: worker.parentId,
      createdAt: worker.createdAt,
      archived: false,
      canChoose: true,
      role: { kind: "agent" },
    };
    await answer(
      page,
      [...data.chats, worker],
      [...data.computers, workerComputer],
    );
    await page.evaluate(() => {
      window.migrationWaitChoosing.kept.refuse.push({
        chatId: "worker",
        reason: "bot-archived",
      });
    });
    await page.getByRole("button", { name: "Worker row" }).tap();
    await page.getByRole("tab", { name: "A worker of" }).tap();
    await page.getByRole("option", { name: "Bot 2" }).tap();
    await expect(
      page.getByText("Couldn't change: that bot cannot take it").last(),
    ).toBeVisible();
    const workerNameX = await textLeft(page, "Worker row", "Worker row");
    const workerReasonX = await textLeft(page, "Worker row", "Couldn't");
    expect(Math.abs(workerNameX - workerReasonX)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => window.migrationWaitChoosing.kept.requests),
    ).toBeGreaterThan(requestCount);
  });
});

test("keeps an open list focused on another device's thread choice", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(3, false);
  await answer(page, data.chats, data.computers);
  await hoverRow(page, "Bot 0");
  await page.getByRole("button", { name: "Change to… Bot 0" }).click();
  const list = page.getByRole("listbox", { name: "Change to" });
  await list.waitFor();
  await page.evaluate(() => window.migrationWaitChoosing.externalThread());
  await expect(list.getByRole("tab", { name: "A thread of" })).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: 7_000 },
  );
  await expect(list.getByRole("option", { name: "Bot 1" })).toHaveAttribute(
    "data-checked",
    "true",
  );
  await expect(list).toBeFocused();
  const dialog = page.getByTestId("epic-migration-modal");
  const [around, box] = await Promise.all([boxOf(dialog), boxOf(list)]);
  expect(box.x).toBeGreaterThanOrEqual(around.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(around.x + around.width + 1);
});

async function textLeft(
  page: Page,
  rowName: string,
  wanted: string,
): Promise<number> {
  const textContainer = wanted.startsWith("Couldn't")
    ? page
        .getByRole("button", { name: rowName, exact: true })
        .last()
        .locator("xpath=..")
        .getByRole("status")
        .filter({ hasText: "Couldn't change" })
    : page.getByRole("button", { name: rowName, exact: true }).last();
  return textContainer.evaluate((element, target) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null) {
      const value = node.textContent ?? "";
      const start = value.indexOf(target);
      if (start >= 0) {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + target.length);
        return range.getBoundingClientRect().left;
      }
      node = walker.nextNode();
    }
    throw new Error(`Text node containing ${target} not found`);
  }, wanted);
}

async function expectInsideDialog(
  dialog: Locator,
  child: Locator,
): Promise<void> {
  const [around, box] = await Promise.all([boxOf(dialog), boxOf(child)]);
  expect(box.x).toBeGreaterThanOrEqual(around.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(around.x + around.width + 1);
}

test("keeps close and progress inside a narrow pane with a long name", async ({
  page,
}) => {
  await open(page, 1200, 800);
  const data = bots(3, true);
  await answer(page, data.chats, data.computers);
  await page.locator("[data-epic-shell-root]").evaluate((element) => {
    if (element.parentElement !== null)
      element.parentElement.style.width = "560px";
  });
  const close = page.getByRole("button", { name: "Close" });
  await expect(close).toBeVisible();
  // With so little room a row shows its button once it is pressed.
  const longName = data.chats[0].name;
  for (const name of ["Bot 2", longName]) {
    await page
      .getByRole("group", { name: "After" })
      .getByRole("button", { name })
      .first()
      .click();
    await page.getByRole("button", { name: `Change to… ${name}` }).click();
    await page.getByRole("option", { name: "Bot 1" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: `${name} will be a worker` }),
    ).toBeVisible();
  }
  const dialog = page.getByTestId("epic-migration-modal");
  await expectInsideDialog(dialog, close);
  await expectInsideDialog(
    dialog,
    dialog.getByRole("progressbar", { name: "Migrating your task" }),
  );
  await expect(
    dialog.getByText("Your 2 changes are applied at the end."),
  ).toBeVisible();
  await expect(
    dialog.getByRole("progressbar", { name: "Migrating your task" }),
  ).toBeVisible();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  // The long name has a line of its own, and "Undo" stands behind the words.
  const [words, undo] = await Promise.all([
    boxOf(dialog.getByText("will be a worker", { exact: true })),
    boxOf(dialog.getByRole("button", { name: "Undo" })),
  ]);
  expect(Math.abs(words.y - undo.y)).toBeLessThanOrEqual(1);
});

test("brings a moved and a late-refused chat into the visible rows", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(13, false);
  const workers: SeedChat[] = Array.from({ length: 80 }, (_, index) => ({
    id: `worker-${String(index)}`,
    name: `Worker ${String(index)}`,
    parentId: "bot-0",
    createdAt: 100 + index,
    archived: false,
  }));
  const workerChats: ComputerChat[] = workers.map((worker) => ({
    chatId: worker.id,
    title: worker.name,
    parentChatId: worker.parentId,
    createdAt: worker.createdAt,
    archived: false,
    canChoose: true,
    role: { kind: "agent" },
  }));
  await answer(
    page,
    [...data.chats, ...workers],
    [...data.computers, ...workerChats],
  );
  const moving = page.getByRole("button", { name: "Change to… Bot 12" });
  await hoverRow(page, "Bot 12");
  await moving.click();
  await page.getByRole("tab", { name: "A worker of" }).click();
  await page.getByRole("option", { name: "Bot 0" }).click();
  const moved = page
    .getByRole("group", { name: "After" })
    .filter({ hasText: "81 workers" })
    .getByRole("button", { name: "Bot 12" })
    .last();
  await expect(moved).toBeInViewport();

  await page.evaluate(() => {
    window.migrationWaitChoosing.kept.delayMs = 500;
    window.migrationWaitChoosing.kept.refuse.push({
      chatId: "bot-11",
      reason: "bot-archived",
    });
  });
  await hoverRow(page, "Bot 11");
  await page.getByRole("button", { name: "Change to… Bot 11" }).click();
  await page.getByRole("tab", { name: "A worker of" }).click();
  await page.getByRole("option", { name: "Bot 0" }).click();
  await expect(page.getByText("Changing")).toBeVisible();
  await page.getByRole("dialog").evaluate((element) => {
    element.scrollTop = 0;
    for (const child of element.querySelectorAll<HTMLElement>("*")) {
      if (child.scrollHeight > child.clientHeight) child.scrollTop = 0;
    }
  });
  await expect(
    page.getByText("Couldn't change: that bot cannot take it").last(),
  ).toBeVisible();
  const refused = page
    .getByRole("group", { name: "After" })
    .filter({ hasText: "Bot 11" })
    .last()
    .getByRole("button", { name: "Bot 11" })
    .first();
  await expect(refused).toBeInViewport();
});
