import "../../../../__tests__/test-browser-apis";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host";

import { useEpicCreateChatForHostClient } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicCreateForClient } from "@/hooks/epic/use-epic-create-mutation";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import type { HostOwnerRead } from "@/lib/host/host-owner";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const encodeGate = vi.hoisted(() => ({
  hold: null as null | {
    readonly started: () => void;
    readonly release: Promise<void>;
  },
}));
const runtime = vi.hoisted(() => ({
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
}));
let signIn: RealSignInBinding | null = null;

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("sonner", () => {
  const say = (line: string) => void shown.lines.push(line);
  return {
    toast: Object.assign(say, {
      warning: say,
      error: say,
      success: say,
      dismiss: () => undefined,
    }),
  };
});

// The re-upload's encode, held on demand: the retry's wait before it sends.
vi.mock("@/lib/composer/image-base64", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/image-base64")>();
  return {
    ...actual,
    bytesToBase64Async: async (bytes: Uint8Array<ArrayBuffer>) => {
      const encoded = await actual.bytesToBase64Async(bytes);
      const hold = encodeGate.hold;
      if (hold !== null) {
        hold.started();
        await hold.release;
      }
      return encoded;
    },
  };
});

const REFUSAL = {
  kind: "missing-attachment-bytes" as const,
  message: "Traycer couldn't find the bytes for one of these images.",
  remedy: "Re-upload the image and try again.",
};

function imageDoc(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "image.png",
          mimeType: "image/png",
          size: 8,
          hash,
          b64content: null,
          byHashEligible: true,
        },
      },
    ],
  };
}

const SETTINGS = {
  ultracode: false,
  harnessId: "codex" as const,
  model: "gpt-5-codex",
  permissionMode: "supervised" as const,
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular" as const,
  profileId: null,
};

function initialMessage(hash: string) {
  return {
    messageId: "message-1",
    clientActionId: "action-1",
    content: sendable(imageDoc(hash)),
    sender: { type: "user" as const, userId: "user-a" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    attachmentsByHash: true,
    sentFromHostId: null,
  };
}

function wrapperFor(host: AccountHost) {
  const binding = runtime.binding;
  if (binding === null) throw new Error("host runtime binding is missing");
  return ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(
      HostRuntimeContext.Provider,
      { value: binding },
      createElement(
        QueryClientProvider,
        { client: host.queryClient },
        children,
      ),
    );
}

const OWN = { kind: "user", id: AUTHENTICATED_USER_FIXTURE_ID } as const;
const TEAM = { id: "team-1", name: "Team" };
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

type Create = (
  host: AccountHost,
  hash: string,
  hostOwner: HostOwnerRead | null,
) => () => Promise<unknown>;

const TASK = {
  epic: {
    id: "epic-1",
    title: "Epic",
    initialUserPrompt: "hi",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "active",
    createdAt: 1,
    updatedAt: 1,
    createdBy: "user-a",
    version: "1",
  },
  repoIdentifiers: [],
  workspaces: [],
  owner: null,
};

const createTask: Create = (host, hash, hostOwner) => {
  const view = renderHook(() => useEpicCreateForClient(host.client), {
    wrapper: wrapperFor(host),
  });
  return () =>
    view.result.current.mutateAsync({
      ...TASK,
      hostOwner,
      chat: {
        chatId: "chat-1",
        hostId: host.hostId,
        parentId: null,
        title: "",
        workspaceMode: "folderless",
        worktreeIntent: null,
        initialMessage: initialMessage(hash),
      },
    });
};

const createChat: Create = (host, hash, hostOwner) => {
  const view = renderHook(() => useEpicCreateChatForHostClient(host.client), {
    wrapper: wrapperFor(host),
  });
  return () =>
    view.result.current.mutateAsync({
      hostOwner,
      epicId: "epic-2",
      hostId: host.hostId,
      parentId: null,
      title: "",
      chatId: "chat-2",
      settings: SETTINGS,
      initialMessage: initialMessage(hash),
    });
};

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  runtime.binding = signIn.binding;
  shown.lines.length = 0;
  installFreshIndexedDb();
});

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  runtime.binding = null;
  encodeGate.hold = null;
  vi.restoreAllMocks();
  getEpicSessionController().__resetForTests();
  resetHostDirectoryRows();
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

/** One create whose image the computer asks for again, held at the re-read. */
async function askedForItsImage(
  method: "epic.create" | "epic.createChat",
  create: Create,
  hostOwner: HostOwnerRead | null,
  moved: Parameters<typeof installHostDirectoryRows>[0],
) {
  let asked = 0;
  const host = createAccountHost({
    "epic.create": () => {
      asked += 1;
      return {
        roomInfo: null,
        task: null,
        ...(asked === 1 ? { refusal: REFUSAL } : {}),
      };
    },
    "epic.createChat": () => {
      asked += 1;
      return { chatId: "chat-2", ...(asked === 1 ? { refusal: REFUSAL } : {}) };
    },
    "drafts.putBlob": () => ({ ok: true }),
  });
  host.signIn("user-a");
  installHostDirectoryRows([sandboxHostEntry(host.hostId, null)]);
  const hash = await startImageWrite().put(PNG);
  const send = create(host, hash, hostOwner);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  encodeGate.hold = { started: started.resolve, release: release.promise };
  const outcome = { settled: Promise.resolve<unknown>(null) };
  await act(async () => {
    outcome.settled = send().catch((error: unknown) => error);
    await started.promise;
  });
  installHostDirectoryRows(moved);
  await act(async () => {
    release.resolve();
    await outcome.settled;
  });
  const sent = (name: string) =>
    host.sent().filter((request) => request.method === name).length;
  return { creates: sent(method), uploads: sent("drafts.putBlob") };
}

describe.each([
  { method: "epic.create", create: createTask },
  { method: "epic.createChat", create: createChat },
] as const)(
  "$method sent again with its image after a wait",
  ({ method, create }) => {
    it("is not sent again once the computer has another owner", async () => {
      const host = mockLocalHostEntry.hostId;
      expect(
        await askedForItsImage(method, create, OWN, [
          sandboxHostEntry(host, TEAM),
        ]),
      ).toEqual({ creates: 1, uploads: 0 });
    });

    it.each([
      { owner: "the same", hostOwner: OWN, row: sandboxHostEntry, team: null },
      {
        owner: "not readable",
        hostOwner: OWN,
        row: sandboxHostEntryWithoutOwner,
        team: null,
      },
      {
        owner: "not saved",
        hostOwner: null,
        row: sandboxHostEntry,
        team: TEAM,
      },
    ])(
      "is sent again when the owner is $owner",
      async ({ hostOwner, row, team }) => {
        expect(
          await askedForItsImage(method, create, hostOwner, [
            row(mockLocalHostEntry.hostId, team),
          ]),
        ).toEqual({ creates: 2, uploads: 1 });
      },
    );
  },
);

describe("epic.create with a message's text and no chat", () => {
  it.each([
    { owner: "another", hostOwner: OWN, team: TEAM, creates: 0 },
    { owner: "the same", hostOwner: OWN, team: null, creates: 1 },
    { owner: "one not saved", hostOwner: null, team: TEAM, creates: 1 },
  ])(
    "is sent $creates times to $owner owner",
    async ({ hostOwner, team, creates }) => {
      const host = createAccountHost({
        "epic.create": () => ({ roomInfo: null, task: null }),
      });
      host.signIn("user-a");
      installHostDirectoryRows([sandboxHostEntry(host.hostId, team)]);
      const view = renderHook(() => useEpicCreateForClient(host.client), {
        wrapper: wrapperFor(host),
      });
      await act(() =>
        view.result.current
          .mutateAsync({ ...TASK, hostOwner })
          .catch(() => undefined),
      );
      expect(
        host.sent().filter(({ method }) => method === "epic.create"),
      ).toHaveLength(creates);
    },
  );
});

/** One chat create the computer holds until the task's file is ready. */
async function heldForTheTaskFile(
  moved: Parameters<typeof installHostDirectoryRows>[0],
) {
  let asked = 0;
  const host = createAccountHost({
    "epic.createChat": () => {
      asked += 1;
      if (asked > 1) return { chatId: "chat-2" };
      throw new HostRpcError({
        code: "TASK_UPDATING",
        message: "The host refused this create. Nothing was changed.",
        requestId: "held-create",
        method: "epic.createChat",
        fatalDetails: null,
      });
    },
    "drafts.putBlob": () => ({ ok: true }),
  });
  host.signIn("user-a");
  installHostDirectoryRows([sandboxHostEntry(host.hostId, null)]);
  const socket = new FakeStreamClient(true);
  const subscribed = Promise.withResolvers<FakeStreamSession>();
  const subscribe = socket.subscribe.bind(socket);
  vi.spyOn(socket, "subscribe").mockImplementation((method, params) => {
    const session = subscribe(method, params);
    subscribed.resolve(session);
    return session;
  });
  vi.spyOn(getEpicSessionController(), "openStatusTransport").mockReturnValue({
    wsStreamClient: socket,
    close: () => undefined,
    closeWithReason: () => undefined,
  });
  const hash = await startImageWrite().put(PNG);
  const send = createChat(host, hash, OWN);
  const outcome = { settled: Promise.resolve<unknown>(null) };
  const session = await act(async () => {
    outcome.settled = send().catch((error: unknown) => error);
    return subscribed.promise;
  });
  session.negotiatedSchemaVersion = { major: 1, minor: 3 };
  installHostDirectoryRows(moved);
  const settled = await act(async () => {
    session.emit(
      {
        kind: "snapshot",
        authorityEpoch: "epoch",
        securityEpoch: 0,
        cloudSyncStatus: "connected",
        durability: "cloud",
        artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
        migration: null,
        hasBinaryPayload: false,
        chatMigrationGeneration: "g1",
        permissionRole: "owner",
        dirty: false,
        deletion: { state: "none" },
      },
      null,
    );
    session.emit(
      {
        kind: "chatMigrationResult",
        authorityEpoch: "epoch",
        generation: "g1",
        seq: 1,
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
        hasBinaryPayload: false,
      },
      null,
    );
    return outcome.settled;
  });
  return {
    settled,
    sends: host.sent().filter((sent) => sent.method === "epic.createChat")
      .length,
  };
}

describe("epic.createChat waiting for the task's file", () => {
  it("is not sent again once the computer has another owner, and says why", async () => {
    const { sends, settled } = await heldForTheTaskFile([
      sandboxHostEntry(mockLocalHostEntry.hostId, TEAM),
    ]);
    expect(sends).toBe(1);
    expect(settled).toBeInstanceOf(Error);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("is sent again when the owner is the same", async () => {
    const { sends, settled } = await heldForTheTaskFile([
      sandboxHostEntry(mockLocalHostEntry.hostId, null),
    ]);
    expect(settled).toMatchObject({ chatId: "chat-2" });
    expect(sends).toBe(2);
    expect(shown.lines).toEqual([]);
  });
});
