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
      answer: (
        chats: readonly SeedChat[],
        computerChats: readonly ComputerChat[],
      ) => void;
    };
  }
}

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(fixture("migration-wait-choosing"));
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
  const chats: SeedChat[] = Array.from({ length: 13 }, (_, index) => ({
    id: `bot-${String(index)}`,
    name: `Bot ${String(index)}`,
    parentId: null,
    createdAt: index,
    archived: false,
  }));
  const computers: ComputerChat[] = chats.map((chat) => ({
    chatId: chat.id,
    title: chat.name,
    parentChatId: null,
    createdAt: chat.createdAt,
    archived: false,
    canChoose: true,
    role: { kind: "bot" },
  }));
  await page.evaluate(
    ({ rows, local }) => window.migrationWaitChoosing.answer(rows, local),
    { rows: chats, local: computers },
  );
  await expect(page.getByText("Press Change to… on a chat")).toBeVisible();
}

test("the migration choice window opens before the app learns the person's role", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByRole("heading", { name: "Migrating your task" }),
  ).toBeVisible();
  await expect(page.getByText("Press Change to… on a chat")).toBeVisible();
});
