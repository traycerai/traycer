import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  CreateEpicRequestV14,
  CreateEpicResponseV12,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useEpicCreateForClient } from "@/hooks/epic/use-epic-create-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const pollMocks = vi.hoisted(() => ({ pollEpicExistence: vi.fn() }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("sonner", () => ({
  toast: { error: toastMocks.error, success: toastMocks.success },
}));
vi.mock("@/lib/epics/epic-existence-poll", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epics/epic-existence-poll")>();
  return {
    ...actual,
    pollEpicExistence: (
      ...args: Parameters<typeof actual.pollEpicExistence>
    ) => {
      pollMocks.pollEpicExistence();
      return actual.pollEpicExistence(...args);
    },
  };
});

const HOST_ID = mockLocalHostEntry.hostId;
const USER_ID = "user-a";

const MISSING_BYTES: CreateEpicResponseV12 = {
  roomInfo: null,
  task: null,
  refusal: {
    kind: "missing-attachment-bytes",
    message: "Traycer couldn't find the bytes for one of these images.",
    remedy: "Re-upload the image and try again.",
  },
};

const SETTINGS = {
  ultracode: false,
  harnessId: "codex" as const,
  model: "gpt-5.4",
  permissionMode: "supervised" as const,
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic" as const,
  profileId: null,
};

function createVariables(hash: string): CreateEpicRequestV14 {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "a.png",
          mimeType: "image/png",
          size: 9,
          hash,
          b64content: null,
          byHashEligible: true,
        },
      },
    ],
  };
  return {
    epic: {
      id: "epic-ended",
      title: "Epic",
      initialUserPrompt: "hi",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      createdBy: USER_ID,
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    owner: null,
    chat: {
      chatId: "chat-ended",
      parentId: null,
      hostId: HOST_ID,
      title: "Chat",
      worktreeIntent: null,
      initialMessage: {
        messageId: "msg-ended",
        clientActionId: "action-ended",
        content,
        sender: { type: "user", userId: USER_ID },
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
        attachmentsByHash: true,
        sentFromHostId: null,
      },
    },
  };
}

let signIn: RealSignInBinding | null = null;

beforeEach(() => {
  installFreshIndexedDb();
  resetDraftBlobTransportForTests();
  toastMocks.error.mockReset();
  toastMocks.success.mockReset();
  pollMocks.pollEpicExistence.mockReset();
});

afterEach(() => {
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  resetDraftBlobTransportForTests();
  vi.unstubAllGlobals();
});

interface Fixture {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly calls: (method: string) => number;
}

/** The first create ends the sign-in before it answers a missing-bytes refusal. */
function createFixture(
  answerFirst: () => Promise<CreateEpicResponseV12>,
): Fixture {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-ended",
    handlers: {
      "epic.create": answerFirst,
      "drafts.putBlob": () => ({ ok: true as const }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
      origin: "renderer",
    }),
  );
  return {
    requester: spine.createRequester(mockLocalHostEntry),
    wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
    calls: (method) =>
      messenger.calls.filter((call) => call.method === method).length,
  };
}

describe("an epic create whose sign-in ends before missing-byte redispatch", () => {
  it("keeps the original refusal, with no upload, retry, notice or poll in account B", async () => {
    signIn = await createRealSignInBinding();
    const held = signIn;
    bound.binding = held.binding;
    const hash = await startImageWrite().put(new Uint8Array([1, 2, 3, 4]));
    const fixture = createFixture(async () => {
      await held.switchTo("user-b");
      return MISSING_BYTES;
    });
    const { result } = renderHook(
      () => useEpicCreateForClient(fixture.requester),
      { wrapper: fixture.wrapper },
    );

    const response = await result.current.mutateAsync({
      request: createVariables(hash),
      deadline: null,
    });

    expect(response).toEqual(MISSING_BYTES);
    expect(fixture.calls("drafts.putBlob")).toBe(0);
    expect(fixture.calls("epic.create")).toBe(1);
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-b");
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(pollMocks.pollEpicExistence).not.toHaveBeenCalled();
  });

  it("control: with the sign-in unchanged it re-uploads and redispatches", async () => {
    signIn = await createRealSignInBinding();
    bound.binding = signIn.binding;
    const hash = await startImageWrite().put(new Uint8Array([5, 6, 7, 8]));
    let created = 0;
    const fixture = createFixture(() => {
      created += 1;
      return Promise.resolve(
        created === 1
          ? MISSING_BYTES
          : { roomInfo: null, task: null, initialTurnStarted: true },
      );
    });
    const { result } = renderHook(
      () => useEpicCreateForClient(fixture.requester),
      { wrapper: fixture.wrapper },
    );

    await result.current.mutateAsync({
      request: createVariables(hash),
      deadline: null,
    });

    expect(fixture.calls("drafts.putBlob")).toBe(1);
    expect(fixture.calls("epic.create")).toBe(2);
  });
});
