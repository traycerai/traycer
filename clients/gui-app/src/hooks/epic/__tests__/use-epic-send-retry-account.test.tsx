import "../../../../__tests__/test-browser-apis";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import "fake-indexeddb/auto";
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
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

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
    content: imageDoc(hash),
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

/** Starts `send`, and changes account while its retry re-reads the image. */
async function switchDuringReupload<T>(
  host: AccountHost,
  send: () => Promise<T>,
): Promise<T> {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  encodeGate.hold = { started: started.resolve, release: release.promise };
  let outcome: Promise<T> | null = null;
  await act(async () => {
    const sending = send();
    outcome = sending;
    // A send that ends before its re-upload fails here with its own result.
    await Promise.race([
      started.promise,
      sending.then((result) => {
        throw new Error(`no re-upload: ${JSON.stringify(result)}`);
      }),
    ]);
  });
  await act(async () => {
    if (signIn === null) throw new Error("sign-in binding is missing");
    await signIn.switchTo("user-b");
    host.signIn("user-b");
  });
  return act(async () => {
    release.resolve();
    if (outcome === null) throw new Error("the send never started");
    return outcome;
  });
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  runtime.binding = signIn.binding;
  installFreshIndexedDb();
});

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  runtime.binding = null;
  encodeGate.hold = null;
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

describe("a Send retry across an account change", () => {
  it("epic.create rejects the retry after the account changes and sends no request as B", async () => {
    const refused = { roomInfo: null, task: null, refusal: REFUSAL };
    const host = createAccountHost({
      "epic.create": () => refused,
      "drafts.putBlob": () => ({ ok: true }),
    });
    host.signIn("user-a");
    const hash = await startImageWrite().put(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const view = renderHook(() => useEpicCreateForClient(host.client), {
      wrapper: wrapperFor(host),
    });
    const toastCount = toast.getHistory().length;

    const outcome = switchDuringReupload(host, () =>
      view.result.current.mutateAsync({
        request: {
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
          chat: {
            chatId: "chat-1",
            hostId: host.hostId,
            parentId: null,
            title: "",
            workspaceMode: "folderless",
            worktreeIntent: null,
            initialMessage: initialMessage(hash),
          },
        },
        deadline: null,
      }),
    );

    await expect(outcome).resolves.toMatchObject({ refusal: REFUSAL });
    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);
    expect(
      host.sent().filter(({ method }) => method === "epic.getTaskContexts"),
    ).toEqual([]);
    expect(toast.getHistory()).toHaveLength(toastCount);
  });

  it("epic.createChat rejects the retry after the account changes and sends no request as B", async () => {
    const refused = { chatId: "chat-2", refusal: REFUSAL };
    const host = createAccountHost({
      "epic.createChat": () => refused,
      "drafts.putBlob": () => ({ ok: true }),
    });
    host.signIn("user-a");
    const hash = await startImageWrite().put(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const view = renderHook(() => useEpicCreateChatForHostClient(host.client), {
      wrapper: wrapperFor(host),
    });
    const toastCount = toast.getHistory().length;

    const outcome = switchDuringReupload(host, () =>
      view.result.current.mutateAsync({
        epicId: "epic-2",
        hostId: host.hostId,
        parentId: null,
        title: "",
        chatId: "chat-2",
        settings: SETTINGS,
        initialMessage: initialMessage(hash),
      }),
    );

    await expect(outcome).resolves.toMatchObject({ refusal: REFUSAL });
    expect(host.sent()).toEqual([
      { method: "epic.createChat", account: "user-a" },
    ]);
    expect(
      host.sent().filter(({ method }) => method === "epic.getTaskContexts"),
    ).toEqual([]);
    expect(toast.getHistory()).toHaveLength(toastCount);
  });
});
