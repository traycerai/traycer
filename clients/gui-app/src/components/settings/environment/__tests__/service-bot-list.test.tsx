import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ServiceBotList } from "../service-bot-list";

function bot(index: number): ConnectorEditableBot {
  return {
    taskId: `task-${index}`,
    botOwnerKey: "owner",
    botChatId: `chat-${index}`,
    title: `Bot ${index}`,
    taskTitle: `Task ${index}`,
  };
}

function mount(count: number) {
  const bots = Array.from({ length: count }, (_, index) => bot(index + 1));
  render(
    <Dialog open onOpenChange={vi.fn()}>
      <DialogContent showCloseButton={false}>
        <ServiceBotList
          service="Telegram"
          bots={bots.map((item) => ({ ...item, onPick: vi.fn() }))}
          onNewBot={vi.fn()}
        />
      </DialogContent>
    </Dialog>,
  );
  return screen.getByRole("dialog", {
    name: "Which bot should be in Telegram?",
  });
}

afterEach(cleanup);

it("puts New bot first and shows a task under each of 22 bot names", () => {
  const dialog = mount(22);
  const choices = within(dialog)
    .getByRole("list")
    .querySelectorAll(":scope > li > button");

  expect(choices).toHaveLength(23);
  expect(choices[0].textContent).toBe("New bot");
  expect(
    within(dialog).getByRole("button", { name: /Bot 22.*Task 22/u }),
  ).toBeTruthy();
});

it("shows Search bots at ten bots and searches bot and task titles", async () => {
  const dialog = mount(10);
  const search = within(dialog).getByRole("searchbox", { name: "Search bots" });

  await userEvent.type(search, "Task 10");

  expect(
    within(dialog).getByRole("button", { name: /Bot 10.*Task 10/u }),
  ).toBeTruthy();
  expect(
    within(dialog).queryByRole("button", { name: /^Bot 1Task 1$/u }),
  ).toBeNull();
});

it("does not show Search bots below ten bots", () => {
  const dialog = mount(9);

  expect(
    within(dialog).queryByRole("searchbox", { name: "Search bots" }),
  ).toBeNull();
});
