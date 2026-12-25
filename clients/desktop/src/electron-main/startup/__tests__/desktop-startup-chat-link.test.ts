import { expect, it, vi } from "vitest";
import type { ChatLink } from "@traycer-clients/shared/platform/chat-link";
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

async function listen(window: BootWindow): Promise<void> {
  await invoke(RunnerHostInvoke.notificationClickListening, window, true);
}

const linksSentTo = (window: BootWindow): unknown[] =>
  window
    .messagesOn(RunnerHostEvent.notificationClick)
    .map((message) => message.payload);

it("hands a link that arrived before the window phase to the bridge once", async () => {
  const { RunnerIpcBridge } = await import("../../ipc/runner-ipc-bridge");
  const deliver = vi.spyOn(RunnerIpcBridge.prototype, "deliverChatLink");
  shell.launchChatLink = LINK;

  const { window } = await bootOneWindow([]);
  await listen(window);
  await listen(window);

  expect(deliver.mock.calls).toEqual([[LINK]]);
  expect(linksSentTo(window)).toEqual([LINK]);
  expect(bootWindows()).toHaveLength(1);
});

it("reopens a window for a link that arrives with none live", async () => {
  const { window } = await bootOneWindow([]);
  await listen(window);
  window.destroy();
  if (shell.chatLinkHandler === null) throw new Error("no chat link handler");

  shell.chatLinkHandler(LINK);

  await vi.waitFor(() => expect(bootWindows()).toHaveLength(2), UNTIL_SETTLED);
  const reopened = bootWindows()[1];
  await listen(reopened);
  expect(linksSentTo(reopened)).toEqual([LINK]);
  expect(linksSentTo(window)).toEqual([]);
});

it("sends a link to the live window when the most recent one has crashed", async () => {
  const { a, b } = await bootTwoWindows([], []);
  await listen(a.window);
  await listen(b.window);
  b.window.crashRenderer();
  if (shell.chatLinkHandler === null) throw new Error("no chat link handler");

  shell.chatLinkHandler(LINK);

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
  if (shell.chatLinkHandler === null) throw new Error("no chat link handler");

  shell.chatLinkHandler(LINK);

  expect(linksSentTo(a.window)).toEqual([]);
  expect(linksSentTo(b.window)).toEqual([LINK]);
});
