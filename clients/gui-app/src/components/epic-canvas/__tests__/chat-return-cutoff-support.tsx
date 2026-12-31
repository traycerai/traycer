import {
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  chatHarness,
  openChatOnComputer,
  publishPoolDirectoryChange,
  installChatTileSuiteHooks,
  directoryListTestState,
} from "./chat-tile-test-support";
import { drawQueueAsRows } from "./queue-rows-test-support";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
export function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Expected the live local fixture to be established");
  return value;
}

export function installCutoff() {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);
  afterEach(() => {
    Reflect.deleteProperty(MOCK_HOST_DIRECTORY, "localEndpointSequence");
    Reflect.deleteProperty(MOCK_HOST_DIRECTORY, "localEndpointSince");
    vi.restoreAllMocks();
  });
}
export async function openReturningChat() {
  let failed = false;
  let seq = 1;
  const directory = MOCK_HOST_DIRECTORY;
  vi.spyOn(directory, "hasFailedDiscovery").mockImplementation(() => failed);
  Object.defineProperty(directory, "localEndpointSequence", {
    get: () => seq,
    configurable: true,
  });
  directoryListTestState.entries = [MOCK_HOST_ENTRY];
  const opened = await openChatOnComputer(true, "local", true, "owner-1");
  const entry = () =>
    getChatSessionRegistry().peekOwner(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID);
  const handle = required(entry()).session;
  const editor = screen.getByTestId("composer-editor");
  const check = () => {
    expect(entry()?.session === handle).toBe(true);
    expect(entry()?.demand).toBe(2);
    expect(screen.getByTestId("composer-editor") === editor).toBe(true);
    expect(editor.textContent).toContain("kept words");
  };
  check();
  const { authority } = opened;
  const owner = chatHarness.callbacks();
  const fail = (value: boolean) => {
    failed = value;
    publishPoolDirectoryChange();
  };
  const replace = () => {
    seq++;
    publishPoolDirectoryChange();
  };
  const lose = () => {
    owner.onConnectionStatus("reconnecting", null, null, null);
    authority.loseSession(HOST_ID);
  };
  act(() => {
    lose();
    fail(true);
  });
  await advanceLegendListTime(0);
  const deadline = required(
    authority.snapshot().editorRecoveries?.find((x) => x.hostId === HOST_ID),
  ).deadline;
  const time = vi.spyOn(Date, "now").mockReturnValue(deadline - 60000);
  act(() => {
    replace();
    authority.advance(30000);
    authority.connectComputer(HOST_ID);
  });
  const released = () => {
    expect(entry()?.demand ?? 0).toBeLessThan(2);
  };
  const expire = async () => {
    time.mockReturnValue(deadline);
    act(() => {
      authority.advance(60000);
    });
    await advanceLegendListTime(0);
  };
  return {
    ...opened,
    owner,
    entry,
    handle,
    check,
    released,
    fail,
    expire,
    replace,
    lose,
    time,
    deadline,
  };
}

export async function retainReader() {
  const chat = await openReturningChat();
  await chat.content("Recovered", true);
  await chat.expire();
  chat.check();
  return chat;
}
