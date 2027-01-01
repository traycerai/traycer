import { expect, it, vi } from "vitest";
import type {
  ChatLink,
  TaskLink,
} from "@traycer-clients/shared/platform/chat-link";
import type { AddToBotLink } from "@traycer-clients/shared/platform/add-to-bot-link";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type { BootWindow } from "./boot-fixtures";
import {
  bootOneWindow,
  bootShell as shell,
  bootTwoWindows,
  bootWindows,
  invoke,
  signIn,
  UNTIL_SETTLED,
  useBootHarness,
  writeAdmission,
} from "./boot-harness";

useBootHarness();

const LINK: ChatLink = {
  kind: "chatLink",
  epicId: "550e8400-e29b-41d4-a716-446655440000",
  botChatId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
  chatId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
};

const TASK_LINK: TaskLink = { kind: "taskLink", epicId: LINK.epicId };

const CONNECTOR_LINK: AddToBotLink = {
  kind: "connectorLink",
  environmentId: "env_01M58F897MYSJ077J7VCBWSRW2",
  catalogueId: "sentry",
};

const APP_LINKS = [
  { name: "a chat link", link: LINK },
  { name: "a task link", link: TASK_LINK },
  { name: "a connector link", link: CONNECTOR_LINK },
];

async function listen(window: BootWindow): Promise<void> {
  await invoke(RunnerHostInvoke.notificationClickListening, window, true);
}

const linksSentTo = (window: BootWindow): unknown[] =>
  window
    .messagesOn(RunnerHostEvent.notificationClick)
    .map((message) => message.payload);

it.each(APP_LINKS)(
  "hands $name that arrived before the window phase to the bridge once",
  async ({ link }) => {
    const { RunnerIpcBridge } = await import("../../ipc/runner-ipc-bridge");
    const deliver = vi.spyOn(RunnerIpcBridge.prototype, "deliverAppLink");
    shell.launchAppLink = link;

    const { window } = await bootOneWindow([]);
    await listen(window);
    await listen(window);

    expect(deliver.mock.calls).toEqual([[link]]);
    expect(linksSentTo(window)).toEqual([link]);
    expect(bootWindows()).toHaveLength(1);
  },
);

it("keeps a place the website opens for the window that asks for it", async () => {
  const { RunnerIpcBridge } = await import("../../ipc/runner-ipc-bridge");
  const { ConnectorAppLinkInbox } =
    await import("../../ipc/connector-app-link-ipc");
  const deliver = vi.spyOn(RunnerIpcBridge.prototype, "deliverAppLink");
  const receive = vi.spyOn(ConnectorAppLinkInbox.prototype, "receive");
  shell.launchAppLink = { kind: "telegram-settings" };

  const { window } = await bootOneWindow([]);
  await listen(window);

  expect(receive.mock.calls).toEqual([[{ kind: "telegram-settings" }]]);
  expect(deliver).not.toHaveBeenCalled();
  expect(linksSentTo(window)).toEqual([]);
});

it.each(APP_LINKS)(
  "reopens a window for $name that arrives with none live",
  async ({ link }) => {
    const { window } = await bootOneWindow([]);
    await listen(window);
    window.destroy();
    if (shell.appLinkHandler === null) throw new Error("no app link handler");

    shell.appLinkHandler(link);

    await vi.waitFor(
      () => expect(bootWindows()).toHaveLength(2),
      UNTIL_SETTLED,
    );
    const reopened = bootWindows()[1];
    await listen(reopened);
    expect(linksSentTo(reopened)).toEqual([link]);
    expect(linksSentTo(window)).toEqual([]);
  },
);

it("sends a link to the live window when the most recent one has crashed", async () => {
  const { a, b } = await bootTwoWindows([], []);
  await listen(a.window);
  await listen(b.window);
  b.window.crashRenderer();
  if (shell.appLinkHandler === null) throw new Error("no app link handler");

  shell.appLinkHandler(LINK);

  expect(linksSentTo(a.window)).toEqual([LINK]);
  expect(linksSentTo(b.window)).toEqual([]);
  expect(bootWindows()).toHaveLength(2);
});

it("sends a link to a live window when the one that owns its task has crashed", async () => {
  const { a, b } = await bootTwoWindows([], []);
  await listen(a.window);
  await listen(b.window);
  await signIn(a);
  const claim = await invoke(
    RunnerHostInvoke.ownershipClaim,
    a.window,
    "tab-1",
    LINK.epicId,
    await writeAdmission(a.window),
  );
  expect(claim).toEqual({ ok: true });
  a.window.crashRenderer();
  if (shell.appLinkHandler === null) throw new Error("no app link handler");

  shell.appLinkHandler(LINK);

  expect(linksSentTo(a.window)).toEqual([]);
  expect(linksSentTo(b.window)).toEqual([LINK]);
});

it("routes a task link to the live window that owns its task", async () => {
  const { a, b } = await bootTwoWindows([], []);
  await listen(a.window);
  await listen(b.window);
  await signIn(a);
  const claim = await invoke(
    RunnerHostInvoke.ownershipClaim,
    a.window,
    "tab-task-owned",
    TASK_LINK.epicId,
    await writeAdmission(a.window),
  );
  expect(claim).toEqual({ ok: true });
  if (shell.appLinkHandler === null) throw new Error("no app link handler");

  shell.appLinkHandler(TASK_LINK);

  expect(linksSentTo(a.window)).toEqual([TASK_LINK]);
  expect(linksSentTo(b.window)).toEqual([]);
});
