/**
 * What is open on a computer while the computer moves to the person's own
 * team, registers again, comes back with other keys or leaves their list. The
 * holders, their stores and the opener under them are the real ones; only the
 * directory and the wire are scripted. What stays and what is sent is what
 * 2.0.1 does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { snapshotEnvelope } from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  CONTENT,
  SETTINGS,
} from "@/stores/chats/__tests__/reaction-store-harness";
import {
  readUnsentMessage,
  withdrawUnsentMessage,
} from "@/stores/chats/unsent-message-store";
import { useAuthStore } from "@/stores/auth/auth-store";

// The setup file replaces the opener for every jsdom suite. This one is about it.
vi.unmock("@/lib/host/use-durable-stream-transport");

const app = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    row: null as HostDirectoryEntry | null,
    client: null as HostClient<HostRpcRegistry> | null,
    runnerHost: null as MockRunnerHost | null,
    connect: null as ((row: HostDirectoryEntry) => unknown) | null,
  };
  const directory = {
    findById: () => state.row,
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { state, listeners, directory, subscribe };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostClient: () => app.state.client,
  useHostDirectory: () => app.directory,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" }),
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHostDirectoryEntry: () =>
      useSyncExternalStore(app.subscribe, () => app.state.row),
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => app.state.client,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => null,
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));
vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-1",
  useChatById: () => null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => app.state.runnerHost,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({
    revalidateForReconnect: () => Promise.resolve("rotated"),
  }),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  buildHostStreamClient: ({
    target,
  }: {
    readonly target: HostDirectoryEntry;
  }) => app.state.connect?.(target) ?? null,
}));

import { useManagedCommandOutputSession } from "@/hooks/managed-command/use-managed-command-output-session";
import { useRemotePipSessions } from "@/lib/browser-view/pip/use-pip-epic-sessions";
import {
  disposeAllChatSessions,
  useChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import {
  disposeAllTerminalSessions,
  useTerminalSessionHandle,
} from "@/lib/registries/terminal-session-registry";
import { resetSimulatorSessionsCoordinatorsForTests } from "@/lib/simulator-view/simulator-sessions-coordinator";
import { useSimulatorSessionsForHost } from "@/lib/simulator-view/use-simulator-sessions";

const HOST_ID = "computer-1";
/** Matches `createRequestContextFixture`'s default identity. */
const USER_ID = "user-fixture-1";
const TEAM = { kind: "team", id: "team-a", name: "My team" } as const;
const LISTED: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: HOST_ID,
  label: HOST_ID,
  kind: "remote",
  websocketUrl: "wss://relay.test/attach",
  version: "9.0.0",
  transportDialability: "dialable",
  publicKey: "pubkey-a",
  owner: { kind: "user", id: USER_ID },
  registrationRevision: "7",
  access: 1,
  relayFuseGrace: false,
  sandbox: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
};
const CHAT_LINE = { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR };
const NEW_KEYS = { ...LISTED, publicKey: "pubkey-b" };

/** Changes that leave everything that is open where it is. */
const MOVES: ReadonlyArray<readonly [string, RemoteHostDirectoryEntry]> = [
  ["moves to the person's own team", { ...LISTED, owner: TEAM, access: 2 }],
  [
    "registers again with the same keys",
    { ...LISTED, registrationRevision: "12" },
  ],
];

let wires: Array<{
  readonly row: HostDirectoryEntry;
  readonly client: FakeStreamClient;
}> = [];

function list(row: HostDirectoryEntry | null): void {
  act(() => {
    app.state.row = row;
    for (const listener of [...app.listeners]) listener();
  });
}

/** The session the app listens to now. */
function session(): FakeStreamSession {
  const last = wires.at(-1)?.client.sessions.at(-1);
  if (last === undefined) throw new Error("nothing is open on the computer");
  return last;
}

function connected(): FakeStreamSession {
  const now = session();
  if (wires.at(-1)?.client.subscribes.at(-1)?.method === "chat.subscribe")
    now.negotiatedSchemaVersion = CHAT_LINE;
  act(() => {
    if (now.openRequestSent) now.emitStatus("reconnecting");
    now.emitStatus("open");
  });
  return now;
}

const emit = (frame: StreamFrameEnvelope) =>
  act(() => session().emit(frame, null));

const sentOfKind = (kind: string) =>
  wires.flatMap(({ client }) =>
    client.sessions.flatMap((each) => each.framesOfKind(kind)),
  );

/** The old connection was given up for exactly one new one, opened on `row`. */
function expectOneNewConnection(row: HostDirectoryEntry): void {
  expect(wires.map(({ client }) => client.isClosed())).toEqual([true, false]);
  expect(wires[1].row).toBe(row);
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        })
      }
    >
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  wires = [];
  app.state.row = LISTED;
  app.state.connect = (row) => {
    const client = new FakeStreamClient(false);
    wires.push({ row, client });
    return client;
  };
  app.state.runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => app.state.row,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  app.state.client = client;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: USER_ID,
      userName: USER_ID,
      email: `${USER_ID}@example.com`,
    },
  });
});

afterEach(() => {
  cleanup();
  disposeAllTerminalSessions();
  disposeAllChatSessions();
  resetSimulatorSessionsCoordinatorsForTests();
  app.listeners.clear();
  useAuthStore.setState({ profile: null, status: "signed-out" });
});

describe("a terminal", () => {
  const screenFrame = (scrollback: string): StreamFrameEnvelope => ({
    kind: "snapshot",
    hasBinaryPayload: false,
    sessionId: "terminal-1",
    session: {
      sessionId: "terminal-1",
      epicId: "epic-1",
      sessionKind: "terminal",
      cwd: "/repo",
      shellCommand: "zsh",
      shellArgs: [],
      cols: 80,
      rows: 24,
      status: "running",
      exitCode: null,
      createdAt: 1,
      title: null,
    },
    scrollback,
  });

  /** A terminal showing output, with one typed line the computer has not confirmed. */
  async function openTerminal() {
    const { result } = renderHook(
      () =>
        useTerminalSessionHandle({
          hostId: HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-1",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer: "presentation",
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const handle = result.current;
    if (handle === null) throw new Error("expected an open terminal");
    const shown: string[] = [];
    handle.store.getState().setWriter(({ chunk }) => {
      shown.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
    });
    connected();
    emit(screenFrame("first screen"));
    expect(wires).toHaveLength(1);
    const type = (text: string) =>
      act(() => {
        handle.store.getState().writeInput(text);
      });
    type("first line");
    return { result, handle, shown, type };
  }

  it.each(MOVES)(
    "keeps its screen and everything typed when the computer %s",
    async (_name, next) => {
      const { result, handle, shown, type } = await openTerminal();

      list(next);
      expectOneNewConnection(next);
      connected();
      type("second line");

      expect(result.current).toBe(handle);
      expect(handle.store.getState().status).toBe("running");
      const [first, again, second] = sentOfKind("write");
      // The computer knows by its id that it has the first line already.
      expect(again).toEqual(first);
      expect(second).toMatchObject({ data: "second line" });
      expect(sentOfKind("write")).toHaveLength(3);
      emit(screenFrame("same screen"));
      expect(shown).toEqual(["first screen", "same screen"]);
    },
  );

  it("is opened anew on a computer with other keys, and repeats nothing there", async () => {
    const { result, handle } = await openTerminal();
    list(NEW_KEYS);
    await waitFor(() => expect(result.current).not.toBe(handle));
    connected();
    emit(screenFrame("new screen"));
    expect(sentOfKind("write")).toHaveLength(1);
  });
});

describe("a chat", () => {
  const load = () => {
    const messages = [userMessage("earlier-message", 1000)];
    const envelope = snapshotEnvelope([], messages);
    const snapshot = openChatWindowedSnapshotSchema.parse(envelope.snapshot);
    emit({
      ...envelope,
      epicId: "epic-1",
      chatId: "chat-1",
      snapshot: {
        ...snapshot,
        chat: { ...snapshot.chat, id: "chat-1" },
        rowCount: messages.length,
      },
    });
  };

  /** A chat showing one message, with another one the computer has not confirmed. */
  async function openChat() {
    const { result } = renderHook(
      () => useChatSessionHandle("chat-1", HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const handle = result.current;
    if (handle === null) throw new Error("expected an open chat");
    connected();
    load();
    expect(handle.store.getState().messages).toHaveLength(1);
    const sent = handle.store.getState().sendMessage({
      content: sendable(CONTENT),
      sender: { type: "user", userId: USER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: { content: CONTENT, browserAnnotations: [] },
    });
    if (sent === null) throw new Error("the message was not sent");
    return { result, handle, messageId: sent.messageId };
  }

  it.each(MOVES)(
    "stays open with its history when the computer %s, and keeps the message it had not confirmed",
    async (_name, next) => {
      const { result, handle, messageId } = await openChat();
      try {
        list(next);
        expectOneNewConnection(next);
        connected();
        load();

        expect(result.current).toBe(handle);
        expect(handle.store.getState().messages).toMatchObject([
          { messageId: "earlier-message" },
        ]);
        // The computer's history does not name it: offered back, not sent twice.
        expect(sentOfKind("send")).toHaveLength(1);
        expect(readUnsentMessage(messageId)?.restoreContent).toEqual(CONTENT);
      } finally {
        withdrawUnsentMessage(messageId);
      }
    },
  );

  it("is opened anew on a computer with other keys", async () => {
    const { result, handle, messageId } = await openChat();
    list(NEW_KEYS);
    await waitFor(() => expect(result.current).not.toBe(handle));
    connected();
    load();
    expect(sentOfKind("send")).toHaveLength(1);
    withdrawUnsentMessage(messageId);
  });
});

describe("what has no identity of its own", () => {
  const PIP_HOSTS = [HOST_ID];
  const usePictureInPicture = () => {
    useRemotePipSessions("epic-1", PIP_HOSTS);
  };
  const useCommandOutput = () => {
    useManagedCommandOutputSession({
      epicId: "epic-1",
      commandId: "command-1",
      hostId: HOST_ID,
    });
  };
  const useSimulators = () => {
    useSimulatorSessionsForHost({ hostId: HOST_ID, epicId: "epic-1" });
  };
  const OPEN = {
    "the tabs picture-in-picture lists": usePictureInPicture,
    "a command's output": useCommandOutput,
    "the simulators a window asked for": useSimulators,
  };

  it.each(
    Object.entries(OPEN).flatMap(([what, open]) =>
      [...MOVES, ["comes back with other keys", NEW_KEYS] as const].map(
        ([change, next]) => [what, change, open, next] as const,
      ),
    ),
  )(
    "%s go on over exactly one new connection when the computer %s",
    (_what, _change, open, next) => {
      renderHook(open, { wrapper });
      const first = connected();
      list(next);
      expectOneNewConnection(next);
      expect(first.closed).toBe(true);
      expect(wires[1].client.subscribes).toEqual(wires[0].client.subscribes);
    },
  );
});

describe("a computer the person has no access to any more", () => {
  const withheld = (owner: RemoteHostDirectoryEntry["owner"]) => ({
    hostId: HOST_ID,
    label: HOST_ID,
    owner,
    access: 2,
    kind: "remote" as const,
    withheld: true as const,
    websocketUrl: null,
    version: null,
    transportDialability: "not-dialable" as const,
  });

  it.each([
    ["is gone from their list", null],
    ["went to somebody else", withheld({ kind: "user", id: "somebody-else" })],
    [
      "went to a team they are not in",
      withheld({ kind: "team", id: "team-x", name: "Another team" }),
    ],
  ])("ends every stream and is sent nothing when it %s", (_name, row) => {
    const terminal = renderHook(
      () =>
        useTerminalSessionHandle({
          hostId: HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-1",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer: "presentation",
        }),
      { wrapper },
    );
    const typing = terminal.result.current;
    connected();
    renderHook(() => useChatSessionHandle("chat-1", HOST_ID, true), {
      wrapper,
    });
    connected();
    renderHook(
      () =>
        useManagedCommandOutputSession({
          epicId: "epic-1",
          commandId: "command-1",
          hostId: HOST_ID,
        }),
      { wrapper },
    );
    connected();
    expect(wires).toHaveLength(3);
    const before = sentOfKind("write").length;

    list(row);
    act(() => {
      void typing?.store.getState().writeInput("for nobody");
    });

    expect(wires).toHaveLength(3);
    for (const { client } of wires) {
      expect(client.isClosed()).toBe(true);
      expect(client.sessions.every((each) => each.closed)).toBe(true);
    }
    expect(sentOfKind("write")).toHaveLength(before);
  });
});
