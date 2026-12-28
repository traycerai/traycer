import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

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
      answer(
        chats: readonly SeedChat[],
        computerChats: readonly ComputerChat[],
      ): void;
      kept: { requests: number; refuse: { chatId: string; reason: string }[] };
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
  await dialog.evaluate((element) => {
    element.dispatchEvent(
      new WheelEvent("wheel", { deltaX: 60, bubbles: true }),
    );
  });
  expect(await dialog.evaluate((element) => element.scrollLeft)).toBe(0);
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

test("keeps keyboard focus in the window after choosing and undoing a grey chat", async ({
  page,
}) => {
  await open(page, 1280, 800);
  const data = bots(3, false);
  const gray: SeedChat = {
    id: "gray",
    name: "BTW - what is an idempotency key",
    parentId: null,
    createdAt: 4,
    archived: false,
  };
  const grayComputer: ComputerChat = {
    chatId: gray.id,
    title: gray.name,
    parentChatId: null,
    createdAt: gray.createdAt,
    archived: false,
    canChoose: true,
    role: null,
  };
  await answer(page, [...data.chats, gray], [...data.computers, grayComputer]);
  const change = page.getByRole("button", { name: `Change to… ${gray.name}` });
  await change.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "A bot of its own" }).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Undo" }).focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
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
    expect(
      await page.evaluate(() => window.migrationWaitChoosing.kept.requests),
    ).toBeGreaterThan(requestCount);
  });
});

test("keeps close and progress inside a narrow pane with a long name", async ({
  page,
}) => {
  await open(page, 1200, 800);
  const data = bots(3, true);
  await answer(page, data.chats, data.computers);
  await page.locator("[data-epic-shell-root]").evaluate((element) => {
    (element as HTMLElement).style.width = "560px";
  });
  const close = page.getByRole("button", { name: "Close" });
  await expect(close).toBeVisible();
  const longName = data.chats[0]?.name;
  await hoverRow(page, longName);
  await page.getByRole("button", { name: `Change to… ${longName}` }).click();
  await page.getByRole("tab", { name: "A worker of" }).click();
  await page.getByRole("option", { name: "Bot 1" }).click();
  await expect(page.getByRole("listbox", { name: "Change to" })).toHaveCount(0);
  await hoverRow(page, "Bot 2");
  await page.getByRole("button", { name: "Change to… Bot 2" }).click();
  await page.getByRole("tab", { name: "A worker of" }).click();
  await page.getByRole("option", { name: "Bot 1" }).click();
  await expect(page.getByRole("listbox", { name: "Change to" })).toHaveCount(0);
  const dialog = page.getByTestId("epic-migration-modal");
  const inside = await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const closeRect = element
      .querySelector('[aria-label="Close"]')
      ?.getBoundingClientRect();
    return closeRect === undefined || closeRect.right <= rect.right + 1;
  });
  expect(inside).toBe(true);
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
});
