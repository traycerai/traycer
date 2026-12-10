import "../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast, Toaster } from "sonner";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  ACCOUNT_B,
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  dismissRetainedDraftToasts,
  resetRetainedDraftToastsForTests,
} from "@/lib/toast/retained-draft-toasts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as draftBlobTransport from "@/lib/drafts/draft-blob-transport";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const surface = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
}));
let signIn: RealSignInBinding | null = null;

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));
// The surface's client is a real one; only its lookup is replaced.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => surface.client,
}));

const DRAFT_ID = "d-account-undo";
const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "a landing draft" }] },
  ],
};

/** Deletes a landing draft, as A, from a list drawing the real toasts. */
async function deleteWithUndoOffered(): Promise<AccountHost> {
  signIn = await createRealSignInBinding();
  surface.binding = signIn.binding;
  const host = createAccountHost({
    "drafts.delete": () => ({ ok: true, deleted: true }),
  });
  surface.client = host.client;
  useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: CONTENT,
    selection: null,
    lastTouchedAt: Date.now() - 1_000,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
  const row: DraftInventoryRow = {
    kind: "landing",
    id: DRAFT_ID,
    preview: "a landing draft",
    content: CONTENT,
    lastTouchedAt: Date.now() - 1_000,
    open: false,
    foreign: false,
    ownerHostId: null,
  };
  render(<Toaster />);
  const view = renderHook(() =>
    useDraftInventoryActions(host.hostId, "start_page"),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <HostRuntimeContext.Provider value={surface.binding}>
          {children}
        </HostRuntimeContext.Provider>
      ),
    },
  );
  act(() => {
    view.result.current.deleteRow(row, "pointer");
  });
  await screen.findByRole("button", { name: "Undo" });
  return host;
}

/** Undo restores under a fresh id, so any draft in the list is a restore. */
function draftTexts(): unknown[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.content);
}

beforeEach(() => {
  installFreshIndexedDb();
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetRetainedDraftToastsForTests();
});

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
  surface.client = null;
  signIn?.dispose();
  signIn = null;
  surface.binding = null;
  useNewConversationModalStore.getState().resetForTests();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("the deleted draft's Undo across an account change", () => {
  it("closes at the identity boundary and leaves the draft deleted", async () => {
    const host = await deleteWithUndoOffered();

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn(ACCOUNT_B);
      // The sign-in bridge's call at an identity transition.
      dismissRetainedDraftToasts();
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });
    expect(draftTexts()).toEqual([]);
  });

  it("restores nothing and raises no toast when clicked after the account changed", async () => {
    const host = await deleteWithUndoOffered();
    const before = toast.getHistory().length;

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn(ACCOUNT_B);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(draftTexts()).toEqual([]);
    expect(toast.getHistory()).toHaveLength(before);
  });

  it("does not publish a restored image under B when sign-in changes during blob preparation", async () => {
    const host = createAccountHost({
      "drafts.delete": () => ({ ok: true, deleted: true }),
      "drafts.putBlob": () => ({ ok: true }),
    });
    signIn = await createRealSignInBinding();
    host.signIn("user-a");
    surface.binding = { ...signIn.binding, hostClient: host.spine };
    surface.client = host.client;
    recordNegotiatedHostManifest(host.hostId, {
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.putBlob": { major: 1, minor: 2 },
      "drafts.upsert": { major: 1, minor: 0 },
    });
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await landingImageStore.startImageWrite().put(bytes);
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "undo-image",
                hash,
                fileName: "undo.png",
                mimeType: "image/png",
                size: bytes.byteLength,
              },
            },
          ],
        },
      ],
    };
    useNewConversationModalStore.getState().setContent("epic-undo", content);
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-undo"
      ];
    if (patch === undefined || patch.draftId === null)
      throw new Error("expected a persisted new-chat draft id");
    const row: DraftInventoryRow = {
      kind: "new-chat",
      id: patch.draftId,
      epicId: "epic-undo",
      ownerHostId: host.hostId,
      epicTitle: "Undo test",
      preview: "image draft",
      content,
      lastTouchedAt: Date.now() - 1_000,
      open: false,
      foreign: false,
    };
    const started = Promise.withResolvers<void>();
    const preparationFinished = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Uint8Array<ArrayBuffer> | undefined>();
    const putDraftBlobsForWrite = draftBlobTransport.putDraftBlobsForWrite;
    const preparation = vi
      .spyOn(draftBlobTransport, "putDraftBlobsForWrite")
      .mockImplementation(async (...args) => {
        try {
          return await putDraftBlobsForWrite(...args);
        } finally {
          preparationFinished.resolve();
        }
      });
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    read.mockImplementationOnce(() => {
      started.resolve();
      return release.promise;
    });
    onTestFinished(() => {
      release.resolve(undefined);
      read.mockRestore();
      preparation.mockRestore();
    });
    render(<Toaster />);
    const view = renderHook(() =>
      useDraftInventoryActions(host.hostId, "start_page"),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <HostRuntimeContext.Provider value={surface.binding}>
            {children}
          </HostRuntimeContext.Provider>
        ),
      },
    );
    act(() => view.result.current.deleteRow(row, "pointer"));
    await screen.findByRole("button", { name: "Undo" });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await started.promise;

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      release.resolve(bytes);
    });

    await preparationFinished.promise;

    expect(host.sent()).toEqual([
      { method: "drafts.delete", account: "user-a" },
    ]);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-undo"]
        ?.content,
    ).toEqual(content);
  });
});
