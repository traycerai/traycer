import { expect, it, vi } from "vitest";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { BootWindow } from "./boot-fixtures";
import {
  bootOneWindow,
  bootShell as shell,
  bootWindows,
  UNTIL_SETTLED,
  useBootHarness,
} from "./boot-harness";

useBootHarness();

const LINK: ConnectorLink = { catalogueId: "gitlab", environmentId: "env-a" };

/** What the window is answered when it asks for the link. */
function take(window: BootWindow): unknown {
  const listener = shell.syncListeners.get(RunnerHostSync.takeConnectorLink);
  if (listener === undefined) throw new Error("nothing answers the take");
  const event = {
    sender: window.webContents,
    senderFrame: { parent: null },
    returnValue: undefined,
  };
  listener(event);
  return event.returnValue;
}

function arrive(): void {
  if (shell.connectorLinkHandler === null)
    throw new Error("no connector link handler");
  shell.connectorLinkHandler(LINK);
}

it("gives the link that started the app once to the window that asks", async () => {
  shell.launchConnectorLink = LINK;

  const { window } = await bootOneWindow([]);

  expect(take(window)).toEqual(LINK);
  expect(take(window)).toBeNull();
});

it("wakes a live window for a link, which then takes it", async () => {
  const { window } = await bootOneWindow([]);

  arrive();

  expect(
    window.messagesOn(RunnerHostEvent.connectorLinkAvailable),
  ).toHaveLength(1);
  expect(take(window)).toEqual(LINK);
});

it("opens a window for a link that arrives with none live, which takes it", async () => {
  const { window } = await bootOneWindow([]);
  window.destroy();

  arrive();

  await vi.waitFor(() => expect(bootWindows()).toHaveLength(2), UNTIL_SETTLED);
  expect(take(bootWindows()[1])).toEqual(LINK);
});
