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
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { toast, type ToastT } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";

import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  forgetDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import {
  emptyLandingDraftWorkspaceSnapshot,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as draftBlobTransport from "@/lib/drafts/draft-blob-transport";
import { writePressEnded, type WritePress } from "@/hooks/use-write-press";
import {
  acquireDraftMirrorSession,
  bindNewChatDraftHost,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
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

function renderRetainedUndoAction(undoToast: ToastT): HTMLElement {
  const action = undoToast.action;
  if (
    action === undefined ||
    action === null ||
    typeof action !== "object" ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  )
    throw new Error("Undo action missing");

  const { getByRole } = render(
    <button type="button" onClick={action.onClick}>
      Invoke retained Undo
    </button>,
  );
  return getByRole("button", { name: "Invoke retained Undo" });
}

/** Deletes a landing draft, as A, from a list drawing the real toasts. */
async function deleteWithUndoOffered(desktopExpiry: boolean): Promise<{
  readonly edits: () => readonly unknown[];
  readonly host: AccountHost;
}> {
  signIn = await createRealSignInBinding();
  surface.binding = signIn.binding;
  vi.spyOn(
    preferenceStorage,
    "accountPreferencesServedByMainProcess",
  ).mockReturnValue(desktopExpiry);
  const update = vi.fn((_patch: DesktopPerWindowStatePatch) =>
    Promise.resolve(),
  );
  setLandingDraftDesktopProjectionBridge({
    update,
    flush: () => Promise.resolve(),
    dispose: () => {},
  });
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
  const view = renderHook(
    () => useDraftInventoryActions(host.hostId, "start_page"),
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
  return {
    edits: () =>
      update.mock.calls.flatMap(([patch]) => patch.landingLineageEdits ?? []),
    host,
  };
}

/** Undo restores under a fresh id, so any draft in the list is a restore. */
function draftTexts(): unknown[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.content);
}

beforeEach(() => installFakeWebLocks().restore);
beforeEach(() => {
  installFreshIndexedDb();
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  // Receipts are kept per account; a reset while signed out reaches only its own.
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
});

afterEach(() => {
  forgetDraftComputers();
  act(() => {
    toast.dismiss();
  });
  cleanup();
  surface.client = null;
  setLandingDraftDesktopProjectionBridge(null);
  signIn?.dispose();
  signIn = null;
  surface.binding = null;
  useNewConversationModalStore.getState().resetForTests();
  resetNegotiatedManifests();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("the deleted draft's Undo across an account change", () => {
  it("does not send the mounted new-agent Delete after its upsert crosses A→B→A", async () => {
    signIn = await createRealSignInBinding();
    const upsertStarted = Promise.withResolvers<void>();
    const releaseUpsert = Promise.withResolvers<void>();
    const upsertFinished = Promise.withResolvers<void>();
    let hostId = "";
    const host = createAccountHost({
      "drafts.list": () => ({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: null,
      }),
      "drafts.upsert": async ({ draft }) => {
        upsertStarted.resolve();
        await releaseUpsert.promise;
        upsertFinished.resolve();
        return {
          draft: {
            ...draft,
            ownerHostId: hostId,
            origin: "own",
            adoption: { state: "adopted", hostId },
            publication: {
              status: "unpublished",
              lastPublishedAt: null,
              publishedRevision: null,
              halted: null,
            },
            revision: 1,
          },
        };
      },
      "drafts.delete": () => ({ deleted: true }),
    });
    hostId = host.hostId;
    host.signIn("user-a");
    surface.binding = { ...signIn.binding, hostClient: host.spine };
    surface.client = host.client;
    recordNegotiatedHostManifest(host.hostId, {
      "drafts.list": { major: 1, minor: 0 },
      "drafts.upsert": { major: 1, minor: 0 },
      "drafts.delete": { major: 1, minor: 0 },
    });
    const session = acquireDraftMirrorSession({
      hostId: host.hostId,
      client: host.client,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    bindNewChatDraftHost("epic-delete", host.hostId);
    const releaseBinding = (): void => {
      unbindNewChatDraftHost("epic-delete", host.hostId);
      releaseDraftMirrorSession(host.hostId);
    };
    onTestFinished(() => {
      releaseUpsert.resolve();
      releaseBinding();
    });

    useNewConversationModalStore.getState().setContent("epic-delete", CONTENT);
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-delete"
      ]?.draftId ?? null;
    if (draftId === null) throw new Error("expected a new-agent draft id");
    await upsertStarted.promise;

    const row: DraftInventoryRow = {
      kind: "new-chat",
      id: draftId,
      epicId: "epic-delete",
      ownerHostId: host.hostId,
      epicTitle: "Delete test",
      preview: "a landing draft",
      content: CONTENT,
      lastTouchedAt: Date.now() - 1_000,
      open: false,
      foreign: false,
    };
    const deleteEntered = Promise.withResolvers<{
      readonly completion: Promise<string>;
      readonly press: WritePress | null;
    }>();
    const deleteOnHostOutcome = session.deleteOnHostOutcome.bind(session);
    const deleteSpy = vi
      .spyOn(session, "deleteOnHostOutcome")
      .mockImplementation((id, press) => {
        const completion = deleteOnHostOutcome(id, press);
        deleteEntered.resolve({ completion, press });
        return completion;
      });
    const view = renderHook(
      () => useDraftInventoryActions(host.hostId, "start_page"),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <HostRuntimeContext.Provider value={surface.binding}>
            {children}
          </HostRuntimeContext.Provider>
        ),
      },
    );
    act(() => view.result.current.deleteRow(row, "pointer"));
    const deleteAttempt = await deleteEntered.promise;
    expect(deleteAttempt.press?.signIn).not.toBeNull();
    expect(host.sent()).toEqual([
      { method: "drafts.list", account: "user-a" },
      { method: "drafts.upsert", account: "user-a" },
    ]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      if (deleteAttempt.press === null)
        throw new Error("expected the mounted Delete press to capture sign-in");
      expect(writePressEnded(deleteAttempt.press)).toBe(true);
      await signIn.switchTo("user-a");
      host.signIn("user-a");
      expect(writePressEnded(deleteAttempt.press)).toBe(true);
      releaseUpsert.resolve();
    });

    await upsertFinished.promise;
    await expect(deleteAttempt.completion).resolves.toBe("failed");
    expect(host.sent()).toEqual([
      { method: "drafts.list", account: "user-a" },
      { method: "drafts.upsert", account: "user-a" },
    ]);
    expect(deleteSpy).toHaveBeenCalledOnce();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-delete"
      ],
    ).toBeUndefined();
  });

  it("closes at the identity boundary and leaves the draft deleted", async () => {
    const { host } = await deleteWithUndoOffered(false);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });
    expect(draftTexts()).toEqual([]);
  });

  it("restores nothing and raises no toast when clicked after the account changed", async () => {
    const { host } = await deleteWithUndoOffered(false);
    const before = toast.getHistory().length;
    const undoToast = toast
      .getToasts()
      .find(
        (entry): entry is ToastT =>
          !("dismiss" in entry) && entry.title === "Deleted",
      );
    if (undoToast === undefined) throw new Error("Undo toast missing");
    const retainedUndoButton = renderRetainedUndoAction(undoToast);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });
    fireEvent.click(retainedUndoButton);

    expect(draftTexts()).toEqual([]);
    expect(toast.getHistory()).toHaveLength(before);
  });

  it("expires Undo when its ended Delete press is clicked before identity dismissal", async () => {
    const { edits } = await deleteWithUndoOffered(true);
    if (signIn === null) throw new Error("sign-in binding is missing");
    const undoToast = toast
      .getToasts()
      .find(
        (entry): entry is ToastT =>
          !("dismiss" in entry) && entry.title === "Deleted",
      );
    if (undoToast === undefined) throw new Error("Undo toast missing");
    const retainedUndoButton = renderRetainedUndoAction(undoToast);
    vi.spyOn(signIn.auth, "signInCurrent").mockReturnValue(false);

    fireEvent.click(retainedUndoButton);

    const finishes = () =>
      edits().filter(
        (edit) =>
          typeof edit === "object" &&
          edit !== null &&
          "kind" in edit &&
          edit.kind === "finish-undo",
      );
    expect(finishes()).toHaveLength(1);
    act(() => useAuthStore.getState().setSignedOut());
    expect(
      edits().filter(
        (edit) =>
          typeof edit === "object" &&
          edit !== null &&
          "kind" in edit &&
          edit.kind === "finish-undo",
      ),
    ).toHaveLength(1);
  });

  it("does not publish a restored image under B when sign-in changes during blob preparation", async () => {
    const host = createAccountHost({
      "drafts.delete": () => ({ ok: true, deleted: true }),
      "drafts.putBlob": () => ({ ok: true }),
    });
    signIn = await createRealSignInBinding();
    host.signIn("user-a");
    // The computer is this account's own, so it is sent drafts at once.
    registerPersonalDraftComputers("user-a", [host.hostId]);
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
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-undo"];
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
    const release = Promise.withResolvers<
      Uint8Array<ArrayBuffer> | undefined
    >();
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
    const view = renderHook(
      () => useDraftInventoryActions(host.hostId, "start_page"),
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
    // Per-account task drafts: user-b does not see user-a's restored draft.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-undo"],
    ).toBeUndefined();
    // Returning to user-a restores user-a's local Undo draft cleanly.
    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-undo"]
        ?.content,
    ).toEqual(content);
  });
});
