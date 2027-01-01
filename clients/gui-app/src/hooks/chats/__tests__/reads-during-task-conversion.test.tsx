import { recordWholeChatListFixture } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useAuthStore } from "@/stores/auth/auth-store";
import { IDLE_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { useEpicChatBackupStatus } from "@/components/epic-canvas/panels/epic-chat-backup-status";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";

const EPIC_ID = "epic-converting";
const VIEWER_ID = "viewer-1";
const HOST_ID = mockLocalHostEntry.hostId;

const runtime: { client: HostClient<HostRpcRegistry> | null } = vi.hoisted(
  () => ({ client: null }),
);
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => runtime.client,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => runtime.client,
  useHostRuntimeClient: () => runtime.client,
  useHostBinding: () =>
    runtime.client === null
      ? null
      : { hostClient: runtime.client, hostId: null },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    runtime.client === null
      ? null
      : { hostClient: runtime.client, hostId: null },
  useHostClient: () => runtime.client,
  useHostRuntimeClient: () => runtime.client,
}));

function chatRow(
  overrides: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  return {
    chatId: "chat-1",
    ownerUserId: VIEWER_ID,
    originHostId: HOST_ID,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    parentKind: "none",
    ...overrides,
  };
}

/** An open task, served on the lanes with no chats. */
function newSession(): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic records",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic records", permissionRole: "editor" }));
  return handle;
}

const METHODS = ["epic.listChatRecords", "epic.chatBackupStatus"] as const;

interface Fixture {
  readonly queryClient: QueryClient;
  readonly handle: OpenedStoreForTest;
  /** Every request the host got, in order. */
  readonly asked: string[];
  /** Until set, the host refuses both reads as it does for such a task. */
  readonly host: { converted: boolean };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function createFixture(): Fixture {
  const asked: string[] = [];
  const host = { converted: false };
  const queryClient = new QueryClient();
  const answer = <T,>(
    method: (typeof METHODS)[number],
    value: T,
  ): Promise<T> => {
    asked.push(method);
    if (host.converted) return Promise.resolve(value);
    return Promise.reject(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "Open this task in Traycer first, then try again.",
        requestId: `req-${String(asked.length)}`,
        method,
        fatalDetails: null,
      }),
    );
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${String(asked.length)}`,
      handlers: {
        "epic.listChatRecords": () =>
          answer("epic.listChatRecords", {
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: [chatRow({ chatId: "chat-1" })],
          }),
        "epic.chatBackupStatus": () =>
          answer("epic.chatBackupStatus", { chats: [] }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  runtime.client = client;
  const handle = newSession();
  return {
    queryClient,
    handle,
    asked,
    host,
    Wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          EpicSessionContext.Provider,
          { value: handle },
          createElement(
            EpicSessionHostClientContext.Provider,
            { value: client },
            props.children,
          ),
        ),
      ),
  };
}

let fixture: Fixture;

beforeEach(() => {
  recordWholeChatListFixture(HOST_ID, null, 17);
  vi.useFakeTimers();
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  });
  fixture = createFixture();
});

afterEach(() => {
  cleanup();
  fixture.queryClient.clear();
  fixture.handle.store.getState().dispose();
  runtime.client = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  vi.useRealTimers();
});

function openTask(): void {
  renderHook(
    () => {
      useEpicSyncChatRecords(EPIC_ID);
      useEpicChatBackupStatus(EPIC_ID);
    },
    { wrapper: fixture.Wrapper },
  );
}

function setConversion(status: "idle" | "running"): void {
  act(() => {
    fixture.handle.store.setState({
      migration:
        status === "idle"
          ? IDLE_MIGRATION_SLICE
          : { ...IDLE_MIGRATION_SLICE, status, phase: "prepare" },
    });
  });
}

/** Lets answers settle. With 0 the clock stands still. */
async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function askedFor(method: (typeof METHODS)[number]): number {
  return fixture.asked.filter((asked) => asked === method).length;
}

function listFailed(): boolean {
  return fixture.handle.store.getState().chatRecordListFailed;
}

function listedChats(): string[] {
  return Object.keys(fixture.handle.store.getState().chats.byId);
}

describe("reads of a task that is being converted", () => {
  it("asks for nothing while the conversion runs, and once at its end without waiting", async () => {
    setConversion("running");
    openTask();
    await settle(120_000);
    expect(fixture.asked).toEqual([]);

    fixture.host.converted = true;
    setConversion("idle");
    await settle(0);

    for (const method of METHODS) expect(askedFor(method)).toBe(1);
    expect(listedChats()).toEqual(["chat-1"]);
  });

  it("asks again at the end when the first question was refused before the conversion showed", async () => {
    openTask();
    await settle(0);
    for (const method of METHODS) expect(askedFor(method)).toBe(1);

    setConversion("running");
    await settle(10_000);
    const whileStarting = fixture.asked.length;
    await settle(120_000);
    expect(fixture.asked).toHaveLength(whileStarting);
    expect(listedChats()).toEqual([]);

    fixture.host.converted = true;
    setConversion("idle");
    await settle(0);

    expect(fixture.asked).toHaveLength(whileStarting + METHODS.length);
    expect(listedChats()).toEqual(["chat-1"]);
  });

  // A failed list opens the task on its remembered artifact at once, which
  // would use up the one automatic opening before the chats are listed.
  it("does not call the list failed when it was refused before the conversion showed", async () => {
    openTask();
    await settle(10_000);
    expect(listFailed()).toBe(true);

    setConversion("running");
    await settle(10_000);
    expect(listFailed()).toBe(false);

    fixture.host.converted = true;
    setConversion("idle");
    expect(listFailed()).toBe(false);
    await settle(0);
    expect(listFailed()).toBe(false);
    expect(listedChats()).toEqual(["chat-1"]);
  });

  it("asks for nothing when the connection drops and returns during the conversion", async () => {
    setConversion("running");
    openTask();
    await settle(0);
    for (const hostTransportStatus of ["reconnecting", "open"] as const) {
      act(() => {
        fixture.handle.store.setState({ hostTransportStatus });
      });
      await settle(0);
    }
    expect(fixture.asked).toEqual([]);

    fixture.host.converted = true;
    setConversion("idle");
    await settle(0);

    for (const method of METHODS) expect(askedFor(method)).toBe(1);
    expect(listedChats()).toEqual(["chat-1"]);
  });

  it("asks at once for a task that needs no conversion", async () => {
    fixture.host.converted = true;
    openTask();
    await settle(0);

    for (const method of METHODS) expect(askedFor(method)).toBe(1);
    expect(listedChats()).toEqual(["chat-1"]);
  });
});
