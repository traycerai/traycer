import type { ContextType } from "react";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  chatHarness,
  openChatOnComputer,
  installPoolChatWire,
  publishPoolDirectoryChange,
  installChatTileSuiteHooks,
  directoryListTestState,
} from "./chat-tile-test-support";
import { drawQueueAsRows } from "./queue-rows-test-support";
import { afterEach, beforeEach, expect, vi, onTestFinished } from "vitest";
import { act, screen } from "@testing-library/react";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import * as runtime from "@/lib/host/runtime";
import * as streams from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { WireOpen } from "@/lib/registries/__tests__/negotiating-chat-wire";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";

export function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Expected the live local fixture to be established");
  return value;
}

export function installCutoff() {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);
  afterEach(() => {
    Reflect.deleteProperty(MOCK_HOST_DIRECTORY, "localEndpointToken");
    vi.restoreAllMocks();
  });
}
// Keep the real registry and subscribe path. Only the wire is in memory.
// Record callbacks to deliver the same publications as the other tile tests.
function installWire(reportWrites: boolean) {
  let opened: WireOpen[] = [];
  const primary: streams.ChatStreamClientOptions[] = [];
  const Client = streams.ChatStreamClient;
  vi.spyOn(streams, "ChatStreamClient").mockImplementation(
    class extends Client {
      constructor(options: streams.ChatStreamClientOptions) {
        super(
          reportWrites
            ? options
            : { ...options, onSubscribeWritten: undefined },
        );
        primary.push(options);
      }
      override sendAction(
        frame: Parameters<InstanceType<typeof Client>["sendAction"]>[0],
      ) {
        super.sendAction(frame);
        chatHarness.sent.push(frame);
      }
    },
  );
  vi.spyOn(chatHarness, "installDeferred").mockImplementation(() => {
    opened = installPoolChatWire(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR);
  });
  vi.spyOn(chatHarness, "callbacks").mockImplementation(
    () => required(primary.at(-1)).callbacks,
  );
  vi.spyOn(chatHarness, "streamCreations").mockImplementation(
    () => primary.length,
  );
  return () =>
    required(required(opened.find((o) => o.hostId === HOST_ID)).reopen)();
}

export async function localEndpoint() {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const service = new HostDirectoryService({
    runnerHost,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
    onRegistryPollTick: null,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
  });
  onTestFinished(() => service.dispose());
  let pid = 1;
  const publish = (websocketUrl: string) =>
    runnerHost.setLocalHost({
      hostId: HOST_ID,
      pid,
      version: "2.0.0",
      websocketUrl,
      availability: "available",
      displayName: "local",
      systemHostName: "local",
    });
  const replace = () => {
    pid += 1;
    publish(MOCK_HOST_ENTRY.websocketUrl);
  };
  replace();
  await service.start();
  vi.spyOn(runtime, "getHostBindingSnapshot").mockReturnValue({
    directory: service,
  } as ContextType<typeof runtime.HostRuntimeContext>);
  Object.defineProperty(MOCK_HOST_DIRECTORY, "localEndpointToken", {
    get: () => service.localEndpointToken,
    configurable: true,
  });
  service.onChange(publishPoolDirectoryChange);
  return { replace, service, publish };
}

export async function openUninterruptedLocalChat() {
  await localEndpoint();
  installWire(true);
  directoryListTestState.entries = [MOCK_HOST_ENTRY];
  return openChatOnComputer(true, "local", true, "owner-1");
}
export function openReturningChat() {
  return startReturn(true);
}

export function openWithoutWriteReport() {
  return startReturn(false);
}

async function startReturn(reportWrites: boolean) {
  let failed = false;
  const { replace, service, publish } = await localEndpoint();
  const reconnect = installWire(reportWrites);
  vi.spyOn(MOCK_HOST_DIRECTORY, "hasFailedDiscovery").mockImplementation(
    () => failed,
  );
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
  const time = vi.spyOn(Date, "now").mockReturnValue(deadline - 61000);
  act(() => {
    replace();
    authority.advance(30000);
    authority.connectComputer(HOST_ID);
  });
  time.mockReturnValue(deadline - 60000);
  act(reconnect);
  expect(handle.primarySend?.writtenAt).toBe(
    reportWrites ? deadline - 60000 : null,
  );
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
    reconnect,
    service,
    publish,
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
