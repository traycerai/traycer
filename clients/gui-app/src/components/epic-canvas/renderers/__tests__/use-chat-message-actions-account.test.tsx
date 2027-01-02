import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";

import type { InlineEditState } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const surface = vi.hoisted(() => ({
  hostId: "",
  client: null as HostClient<HostRpcRegistry> | null,
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
  hold: null as null | {
    readonly started: () => void;
    readonly release: Promise<void>;
  },
  /** Each Save's preparation, which settles after its send or its refusal. */
  flights: [] as Array<Promise<void>>,
}));
let signIn: RealSignInBinding | null = null;

// The tab's client is a real one; only its lookup is replaced.
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => surface.hostId,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => surface.client,
}));
vi.mock(
  "@/lib/composer/composer-content-image-roots",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/composer/composer-content-image-roots")
      >();
    return {
      ...actual,
      withHeldComposerContentImageRoots: (
        ...args: Parameters<typeof actual.withHeldComposerContentImageRoots>
      ) => {
        const flight = actual.withHeldComposerContentImageRoots(...args);
        surface.flights.push(flight);
        return flight;
      },
    };
  },
);
// The upload's encode, held on demand.
vi.mock("@/lib/composer/image-base64", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/image-base64")>();
  return {
    ...actual,
    bytesToBase64Async: async (bytes: Uint8Array<ArrayBuffer>) => {
      const encoded = await actual.bytesToBase64Async(bytes);
      const hold = surface.hold;
      if (hold !== null) {
        surface.hold = null;
        hold.started();
        await hold.release;
      }
      return encoded;
    },
  };
});

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function doc(text: string, imageHash: string | null): JsonContent {
  const image: JsonContent[] =
    imageHash === null
      ? []
      : [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 9,
              byHashEligible: true,
              hash: imageHash,
            },
          },
        ];
  return {
    type: "doc",
    content: [
      { type: "paragraph", content: [...image, { type: "text", text }] },
    ],
  };
}

function openEdit(imageHash: string): InlineEditState {
  const original: ChatMessage = {
    id: "message-1",
    role: "user",
    content: "before",
    segments: [],
    structuredContent: doc("before", null),
    attachments: [],
    settings: SETTINGS,
    createdAt: 0,
    completedAt: null,
    stopped: null,
    persistentMessageId: "persistent-message-1",
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
  return {
    sessionId: "edit-session-account",
    targetMessageId: "persistent-message-1",
    originalMessage: original,
    initialContent: doc("before", null),
    currentContent: doc("edited", imageHash),
    comments: null,
    revision: 0,
    dirty: true,
    pendingClientActionId: null,
    pendingMessageId: null,
  };
}

function chatActions(
  editUserMessage: ChatActions["editUserMessage"],
): ChatActions {
  return {
    sendMessage: vi.fn(),
    deleteMessageSuffix: vi.fn(),
    editUserMessage,
    revertFileChanges: vi.fn(),
    stopTurn: vi.fn(),
    stopBackgroundItem: vi.fn(),
    stopAllBackgroundItems: vi.fn(),
    stopBackgroundSession: vi.fn(),
    pauseQueue: vi.fn(),
    resumeQueue: vi.fn(),
    queueEdit: vi.fn(),
    queueSettingsUpdate: vi.fn(),
    submitQueueEdit: vi.fn(),
    checkSendDelivery: vi.fn(),
    restampQueuedItemSettings: vi.fn(),
    updateActivePermissionMode: vi.fn(),
    updateActiveProfile: vi.fn(),
    queueCancel: vi.fn(),
    queueReorder: vi.fn(),
    queueSteerNow: vi.fn(),
    queueAbortSteer: vi.fn(),
    approvalDecision: vi.fn(),
    fileEditApprovalDecision: vi.fn(),
    restoreCheckpoint: vi.fn(),
    interviewAnswer: vi.fn(),
    interviewSkip: vi.fn(),
    interviewDeliveryRetry: vi.fn(),
    ackFailedSendRestoration: vi.fn(),
    ackAcceptedAction: vi.fn(),
    takeSetupFailedRestoration: vi.fn(),
    messageDeliveryRestored: vi.fn(),
  };
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  surface.binding = signIn.binding;
  installFreshIndexedDb();
});

afterEach(() => {
  cleanup();
  surface.client = null;
  signIn?.dispose();
  signIn = null;
  surface.binding = null;
  surface.hold = null;
  surface.flights.length = 0;
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

describe("inline edit Save across an account change", () => {
  it("edits nothing as B, keeps the edit open, and the next Save goes out as B once", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    host.signIn("user-a");
    surface.hostId = host.hostId;
    surface.client = host.client;
    const hash = await startImageWrite().put(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
    );
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    surface.hold = { started: started.resolve, release: release.promise };
    const editedAs: Array<string | null> = [];
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => {
      editedAs.push(host.client.getRequestContextUserId());
      return { clientActionId: "action-1", messageId: "sent-message-1" };
    });
    const actions = chatActions(editUserMessage);
    const dispatchUi = vi.fn();
    const edit = openEdit(hash);
    const binding = surface.binding;
    if (binding === null) throw new Error("host runtime binding is missing");
    const view = renderHook(
      () =>
        useChatMessageActions({
          dispatchUi,
          activeInlineEdit: edit,
          canModifyMessages: true,
          sendWaits: false,
          sendWaitsRefusal: () => null,
          canAct: true,
          messageDelivery: null,
          setupCardShown: false,
          workingRowShown: false,
          interviewDeliveryRetryProtocolSupported: true,
          currentComposerSettings: SETTINGS,
          editSettings: SETTINGS,
          slashCatalog: null,
          mentionRoots: [],
          fallbackToGlobalMentionRoots: false,
          isActive: true,
          currentEpicId: "epic-1",
          node: { id: "chat-1", instanceId: "instance-1", name: "Chat" },
          chatTitle: null,
          forkParent: { kind: "known", parentId: null },
          messages: [],
          events: [],
          transcriptWindow: null,
          profile: { userId: "user-1", userName: "T", email: "t@example.com" },
          chatActions: actions,
          pendingActions: {},
          acceptedActions: {},
          confirmingDeleteMessageId: null,
          setForkTarget: vi.fn(),
          worktreeBinding: null,
          revertOnEditOpen: false,
          revertOnEditRevertArtifacts: true,
          messageInput: true,
          queuedCount: 0,
          supplyFiles: supplyWithNoComputer,
          getDraftBlobBridgeSupported: () => true,
          getEditCommentsSupported: () => false,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <HostRuntimeContext.Provider value={binding}>
            {children}
          </HostRuntimeContext.Provider>
        ),
      },
    );
    act(() => {
      view.result.current.revertOnEdit.onDontRevert();
    });
    await started.promise;
    // The press closed its own confirm; nothing after it may touch the edit.
    dispatchUi.mockClear();

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await act(async () => {
      release.resolve();
      await surface.flights[0];
    });

    expect(editUserMessage).not.toHaveBeenCalled();
    expect(host.sent()).toEqual([]);
    expect(dispatchUi).not.toHaveBeenCalled();

    act(() => {
      view.result.current.revertOnEdit.onDontRevert();
    });
    await waitFor(() => {
      expect(editUserMessage).toHaveBeenCalledTimes(1);
    });
    expect(editedAs).toEqual(["user-b"]);
    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: "user-b" },
    ]);
    expect(
      collectImageAtoms(editUserMessage.mock.calls[0][0].content),
    ).toHaveLength(1);
  });
});
import type { ReactNode } from "react";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
