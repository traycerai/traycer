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
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  createServer,
  DISABLED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { installEpicSessionControllerEnvironment } from "@/lib/registries/epic-session-controller";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { BotOverSettings } from "../bot-over-settings";
import { ConnectorBotList } from "../connector-bots";
import { ConnectorRow } from "../connector-list-row";
import { listedBotRow } from "./listed-bot-row";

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

/** How the bot's computer treats a read of the task's chats. */
const computer: { answers: "rows" | "error" | "never" } = { answers: "rows" };

beforeEach(() => {
  computer.answers = "rows";
  const entry = { ...mockLocalHostEntry, hostId: HOST_ID };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(dialogState.queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request",
      handlers: {
        "epic.listChatRecords": () => {
          if (computer.answers === "never") {
            return new Promise<never>(() => undefined);
          }
          if (computer.answers === "error") {
            return Promise.reject(
              new HostRpcError({
                code: "RPC_ERROR",
                message: "record list request failed",
                requestId: "request",
                method: "epic.listChatRecords",
                fatalDetails: null,
              }),
            );
          }
          return Promise.resolve({
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: [ROW],
          });
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  const client = spine.createRequester(entry);
  installEpicSessionControllerEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    artifactIndexLane: null,
    resolveHostClient: () => client,
  });
  loadTask();
});

/** What the silent lanes never send; the chats come from the computer alone. */
function loadTask(): void {
  taskHandle().store.setState({
    snapshotLoaded: true,
    permissionRole: "owner",
  });
}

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
        <ConnectorRow connector="sentry" connecting={false} connected>
          <ConnectorBotList
            usedBy={{
              environmentId: "env-a",
              installKey: "S1",
              connectedBy: null,
              bots: [OWN_BOT],
            }}
            catalogueId="sentry"
            canEdit={false}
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
    computer.answers = "never";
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
