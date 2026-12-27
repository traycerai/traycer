// The support file registers the mocks the other imports must load behind.
import {
  BOT,
  buildTaskHandle,
  setupHeldTask,
  taskHandle,
} from "./bot-over-settings-test-support";
import {
  dialogState,
  setupDialogChannelsHooks,
  HOST_ID,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { describe, expect, it, vi } from "vitest";
import {
  createServer,
  DISABLED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { BotOverSettings } from "../bot-over-settings";
import { ConnectorBotList } from "../connector-bots";
import { ConnectorRow } from "../connector-list-row";
import { listedBotRow } from "./listed-bot-row";
import { computer, loadTask, setupTaskComputer } from "./task-computer";

setupDialogChannelsHooks();
setupHeldTask();

/** The signed-in person's own bot, in a task this window never showed. */
const OWN_BOT = { ...BOT, botOwnerKey: "user-1" };

const ROW = listedBotRow({
  chatId: OWN_BOT.botChatId,
  ownerUserId: OWN_BOT.botOwnerKey,
  originHostId: HOST_ID,
  title: OWN_BOT.title,
});

setupTaskComputer(ROW);

function renderPage(): void {
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [],
    descriptors: [],
    options: [],
  });
  render(
    <>
      <ul>
        <ConnectorRow
          connector="sentry"
          connecting={false}
          connected
          onLit={null}
        >
          <ConnectorBotList
            usedBy={{
              environmentId: "env-a",
              installKey: "S1",
              connectedBy: null,
              connected: true,
              bots: [OWN_BOT],
              more: 0,
            }}
            catalogueId="sentry"
            canEdit={false}
            adding={null}
          />
        </ConnectorRow>
      </ul>
      <BotOverSettings />
      <Toaster />
    </>,
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={dialogState.queryClient}>
          <TooltipProvider>
            <BotConnectorSettingsClientContext value={server.client}>
              {props.children}
            </BotConnectorSettingsClientContext>
          </TooltipProvider>
        </QueryClientProvider>
      ),
    },
  );
}

function editBot(): HTMLElement {
  return screen.getByRole("button", {
    name: `Edit ${OWN_BOT.title}`,
    hidden: true,
  });
}

describe("a bot whose task was never on screen", () => {
  it("opens once its computer answers with the task's chats", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(editBot());

    expect(await screen.findByRole("dialog")).toBeDefined();
  });

  it("frees the buttons when the read fails, and opens on the next press", async () => {
    const user = userEvent.setup();
    computer.answers = "error";
    const disposed = vi.spyOn(taskHandle(), "dispose");
    renderPage();
    await user.click(editBot());

    expect(await screen.findByText("Couldn't open this bot")).toBeDefined();
    expect(editBot().getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    expect(disposed).toHaveBeenCalledOnce();
    buildTaskHandle();
    loadTask();
    computer.answers = "rows";
    await user.click(editBot());

    expect(await screen.findByRole("dialog")).toBeDefined();
  });

  it("gives up after 30 seconds without an answer", async () => {
    vi.useFakeTimers();
    computer.answers = "held";
    renderPage();
    fireEvent.click(editBot());

    await act(() => vi.advanceTimersByTimeAsync(29_900));

    expect(screen.queryByText("Couldn't open this bot")).toBeNull();
    expect(editBot().getAttribute("aria-disabled")).toBe("true");

    await act(() => vi.advanceTimersByTimeAsync(200));
    // The toast is drawn a timer turn after it is asked for.
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(screen.getByText("Couldn't open this bot")).toBeDefined();
    expect(editBot().getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
