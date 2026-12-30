// Install the composer mocks before loading the editor and draft stores.
import {
  distinctPngBytes,
  editorDocument,
  installDecodeOrderDouble,
  mocks,
  render,
  setGates,
  sha256Hex,
  speech,
  typed,
  waitForEditorReady,
  waitForPasteToSettle,
} from "./landing-composer-lifecycle-support";
import { KeyedLandingComposerHarness } from "./keyed-landing-composer-harness";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";
import { type ReactElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
} from "@/lib/composer/composer-clipboard";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { landingDraftKey } from "@/lib/persist";
import { imageHashKeys } from "@/lib/composer/landing-image-store";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  reserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  isOpenLandingDraft,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  attachedFileNames,
  fileTransfer,
  pdfFile,
  typedPathSpans,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  STAGED_NEW_TARGET,
  stagedExistingTarget,
} from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { LandingComposer } from "../landing-composer";

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));

const TEST_OWNER = "paste-lifecycle-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(TEST_OWNER);

/** A keyed real composer for every draft that is open, as the tab host mounts them. */
function OpenDraftsHarness(): ReactElement {
  const drafts = useLandingDraftStore((state) => state.drafts);
  return (
    <>
      {drafts.filter(isOpenLandingDraft).map((draft) => (
        <div key={draft.id} data-testid={`open-draft-${draft.id}`}>
          <LandingComposer
            draftId={draft.id}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </div>
      ))}
    </>
  );
}

/** Drafts persist only under a signed-in account, so every case binds one. */
function signInTestOwner(store: typeof useAuthStore): void {
  store.setState({
    status: "signed-in",
    profile: { userId: TEST_OWNER, userName: TEST_OWNER, email: "" },
    contextMetadata: { userId: TEST_OWNER, username: TEST_OWNER },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  signInTestOwner(useAuthStore);
});

afterEach(() => {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  window.localStorage.clear();
});

describe("landing paste lifecycle (real draft-runtime registry + keyed LandingComposer)", () => {
  it("saves nothing and throws nothing while no account is signed in", () => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });

    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, typed("typed while signed out"), null);

    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toContain(draftId);
    expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBeNull();
    expect(window.localStorage.getItem(landingDraftKey(null))).toBeNull();
  });

  it("keeps the editor on the pool and restores its persisted draft when a computer is ready", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const workspace = {
      path: "/fake/repo",
      name: "fake-repo",
      repoIdentifier: null,
      hostId: "host-test",
    };
    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftId, [workspace]);

    const view = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await userEvent.type(editor, "fake landing draft");
    await waitFor(() =>
      expect(
        JSON.stringify(useLandingDraftStore.getState().drafts[0]?.content),
      ).toContain("fake landing draft"),
    );
    const savedBytes = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (savedBytes === null) throw new Error("landing draft was not persisted");
    const savedDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (savedDraft === undefined) throw new Error("landing draft was lost");

    act(() => {
      authority.goCold("host-test");
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(editor.textContent).toContain("fake landing draft");

    view.unmount();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, savedBytes);
    vi.resetModules();
    signInTestOwner((await import("@/stores/auth/auth-store")).useAuthStore);
    const freshLandingDraftModule =
      await import("@/stores/home/landing-draft-store");
    expect(freshLandingDraftModule.useLandingDraftStore).not.toBe(
      useLandingDraftStore,
    );
    await freshLandingDraftModule.useLandingDraftStore.persist.rehydrate();
    const freshDraft = freshLandingDraftModule.useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(freshDraft?.content).toEqual(savedDraft.content);
    expect(freshDraft?.workspace.folders).toEqual([workspace.path]);

    await useLandingDraftStore.persist.rehydrate();
    const restoredView = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    act(() => {
      authority.connectComputer("host-test");
      authority.finishReturnDamping();
    });
    await waitForEditorReady();
    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual([workspace.path]);
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }).textContent,
    ).toContain("fake landing draft");
    restoredView.unmount();
  });

  // Pre-mint mount identity: the null→id activeDraftId flip must not remount
  // the editor. Assert DOM node identity survives the first image-atom
  // snapshot that creates the draft (the exact seam the pre-mint fix targets).
  it("preserves the editor DOM node across the null→id activeDraftId flip", async () => {
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    const editorBefore = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    const bytes = bytesOf([8, 8, 8]);
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "stable.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });

    const editorAfter = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    expect(editorAfter).toBe(editorBefore);
  });

  // Seam 1: null-bound paste → pre-minted draft create (no remount) →
  // pending survives → resolve write → hash-only in editor, draft store, and
  // both serializers.
  it("null-bound mixed paste creates a draft without remounting and converges to hash-only everywhere", async () => {
    // localStorage is only written when NO desktop bridge is installed
    // (`setLandingDraftDesktopProjectionBridge` disables local persistence).
    // Exercise localStorage first, then the desktop seam, then settle.
    const bytes1 = bytesOf([1, 1, 1]);
    const bytes2 = bytesOf([2, 2, 2]);
    const hash1 = await sha256Hex(bytes1);
    const hash2 = await sha256Hex(bytes2);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(
      mixedContent(bytesToBase64(bytes1), bytesToBase64(bytes2)),
    );

    // Synchronous draft creation for image-bearing null-bound edit.
    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    // The pre-minted id becomes the draft's real id (no remount): the
    // in-memory draft is written directly from the live edit and keeps the
    // still-pending b64 nodes verbatim (canonical in-memory content).
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms).toHaveLength(2);
      expect(atoms.every((atom) => atom.b64content !== null)).toBe(true);
      expect(atoms.every((atom) => atom.hash === null)).toBe(true);
    });

    // Seam 2a (localStorage partialize while pending): drops still-pending nodes.
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      expect(serializedHasStringB64(raw)).toBe(false);
      // Pending-only paste: both images stripped → no imageAttachment remains.
      expect(raw).not.toContain("imageAttachment");
    });

    // Seam 2b (desktop projection while pending): same strip.
    // Installing the bridge disables further localStorage writes (desktop mode).
    const desktopPatches: DesktopPerWindowStatePatch[] = [];
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        desktopPatches.push(patch);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    // Touch the draft so the store subscription projects outbound.
    const pendingContent = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId)?.content;
    expect(pendingContent).toBeDefined();
    useLandingDraftStore.getState().setDraftContent(
      draftId ?? "",
      {
        type: "doc",
        content: [
          ...(pendingContent?.content ?? []),
          {
            type: "paragraph",
            content: [{ type: "text", text: "Project pending paste" }],
          },
        ],
      },
      null,
    );
    await waitFor(() => {
      expect(desktopPatches.length).toBeGreaterThan(0);
    });
    const latestDesktop = latestProjectedContent(desktopPatches);
    expect(serializedHasStringB64(JSON.stringify(latestDesktop ?? {}))).toBe(
      false,
    );
    expect(JSON.stringify(latestDesktop)).toContain("Project pending paste");
    expect(JSON.stringify(latestDesktop)).not.toContain("imageAttachment");

    // Submit stays gated while ingest is in flight (across the flip).
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("true");
    });

    // Release durable writes (order reversed) and wait for rewrite.
    await waitFor(() => {
      expect(setGates.has(hash1)).toBe(true);
      expect(setGates.has(hash2)).toBe(true);
    });
    setGates.get(hash2)?.release();
    setGates.get(hash1)?.release();

    // Live per-draft runtime mirror (replaces the deleted global
    // `useLandingComposerStore`) converges synchronously with the editor.
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });

    // Draft store (after debounce flush) holds hash-only.
    await act(async () => {
      draftRuntimeRegistry.flush(draftId);
      await Promise.resolve();
    });
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });

    // Desktop projection after settle is hash-only (no string b64 payload).
    await waitFor(() => {
      const projected = latestProjectedContent(desktopPatches);
      const text = JSON.stringify(projected ?? {});
      expect(text).toContain(hash1);
      expect(text).toContain(hash2);
      expect(serializedHasStringB64(text)).toBe(false);
    });

    // localStorage after settle: re-enable local persistence (drop bridge) and
    // force one write so the partialize path records the hash-only draft.
    setLandingDraftDesktopProjectionBridge(null);
    const settledContent = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId)?.content;
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId ?? "", settledContent ?? emptyDoc(), null);
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).toContain(hash1);
      expect(raw).toContain(hash2);
      expect(serializedHasStringB64(raw)).toBe(false);
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });

    // Editor handle converges too (read-back path through the live runtime).
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    const editorAtoms = collectImageAtoms(handle?.getJSON() ?? emptyDoc());
    expect(editorAtoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
  });

  it("null-bound image-only paste creates a draft without remounting and converges hash-only", async () => {
    const bytes = bytesOf([9, 9, 9]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "only.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.b64content).not.toBeNull();
      expect(atoms[0]?.hash).toBeNull();
    });

    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    setGates.get(hash)?.release();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.hash).toBe(hash);
      expect(atoms[0]?.b64content).toBeNull();
    });
  });

  it("keeps a pasted image's draft open beside the new draft until the debounce flush settles", async () => {
    const bytes = bytesOf([7, 7, 7]);
    const hash = await sha256Hex(bytes);
    const first = useLandingDraftStore.getState().createDraft(null);

    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "held.png"));
    // The image is being stored: the editor's live snapshot is ahead of the
    // stored draft, and the debounce has not flushed it.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));

    const second = useLandingDraftStore.getState().createDraft(null);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([first, second].sort());

    await act(async () => {
      setGates.get(hash)?.release();
      await Promise.resolve();
    });
    await act(async () => {
      draftRuntimeRegistry.flushAll();
      await Promise.resolve();
    });
    const storedHashes = (draftId: string) =>
      collectImageAtoms(
        useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
          ?.content ?? emptyDoc(),
      ).map((atom) => atom.hash);
    await waitFor(() => expect(storedHashes(first)).toEqual([hash]));
    await waitFor(() =>
      expect(
        useLandingDraftStore
          .getState()
          .drafts.filter(isOpenLandingDraft)
          .map(({ id }) => id)
          .sort(),
      ).toEqual([first, second].sort()),
    );

    // A reload: the image is in the saved draft, which the control lists.
    const saved = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (saved === null) throw new Error("expected the saved drafts");
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
    await useLandingDraftStore.persist.rehydrate();

    expect(storedHashes(first)).toEqual([hash]);
    expect(
      listDraftInventory({
        scope: {
          surface: "landing",
          activeDraftId: useLandingDraftStore.getState().activeDraftId,
        },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toContain(first);
    expect(
      useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
    ).toHaveLength(2);
  });

  it("leaves a non-storable format INLINE and stores no bytes for it", async () => {
    // The landing composer long carried its own copy of the pending-image
    // ingest, and that copy had no notion of a storable format: it started a
    // store job for any decodable image, so a pasted BMP was hashed here and
    // then refused by the host's writer, while its budget reservation was taken
    // and never released.
    //
    // The shared hook's rule - a format the host refuses stays INLINE, reserves
    // nothing and starts no job - is what this asserts on the landing surface.
    const bytes = bytesOf([7, 7, 7]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(nonStorableContent(bytesToBase64(bytes)));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    // The DISCRIMINATOR, and the reason this is not merely a same-tick read:
    // an ingest job in flight holds the pending indicator true, and this test
    // releases no gate, so a BMP job that wrongly started would hold it true
    // until this `waitFor` gave up. Settling to "false" is therefore positive
    // evidence that no job is outstanding - not just that none had registered
    // yet when the assertion ran.
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });

    // And nothing reached the store under its hash. `setGates` records every
    // `LandingImageWrite.put` that got that far, so an entry here would mean a job ran.
    expect(setGates.has(hash)).toBe(false);

    // Inline is the ACCEPTED outcome, not a rejection: the draft still sends
    // this image, just not hash-only.
    const atoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(atoms).toHaveLength(1);
    expect(atoms[0]?.b64content).not.toBeNull();
    expect(atoms[0]?.hash).toBeNull();
  });

  // Seam 2 standalone (also covered above while pending): partialize + desktop.
  it("serialization seams strip pending b64 while the in-memory draft keeps it", async () => {
    const desktopPatches: DesktopPerWindowStatePatch[] = [];
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        desktopPatches.push(patch);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const storedBeforePaste = window.localStorage.getItem(
      LANDING_DRAFT_PERSIST_KEY,
    );

    const bytes = bytesOf([3, 3, 3]);
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "pending.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      const atoms = collectImageAtoms(
        useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
      );
      expect(atoms[0]?.b64content).not.toBeNull();
    });

    // In-memory keeps a real string b64 payload.
    const inMemoryAtoms = collectImageAtoms(
      useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
    );
    expect(inMemoryAtoms[0]?.b64content).not.toBeNull();

    // With a desktop projection installed the paste writes nothing to localStorage.
    expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(
      storedBeforePaste,
    );

    // Desktop projection strips the pending node entirely.
    const outbound = latestProjectedContent(desktopPatches);
    expect(serializedHasStringB64(JSON.stringify(outbound ?? {}))).toBe(false);
    expect(JSON.stringify(outbound ?? {})).not.toContain("imageAttachment");
  });

  // Seam 3: unmount mid-ingest → remount restarts job, stays gated, converges.
  it("unmount mid-ingest remount restarts ingest, gates submit, and converges", async () => {
    const bytes = bytesOf([4, 4, 4]);
    const hash = await sha256Hex(bytes);

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "mid.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    // Hold the durable write open so remount must start a NEW job.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    expect(screen.getByTestId("lifecycle-attachment-pending").textContent).toBe(
      "true",
    );

    // Full unmount of the keyed composer (navigate-away).
    view.unmount();
    // Aborting the first mount schedules reclaim; keep that as a spy only so
    // we don't race a deleting sweep against the still-pending remount.
    mocks.scheduleLandingImageReconcile.mockClear();

    // Remount on the same draft id (navigate-back) — the registry runtime
    // (and the real draft store it mirrors) still holds the pending b64 node.
    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.b64content).not.toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("true");
    });

    // Remount re-entry started a new image write flight; release it.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    setGates.get(hash)?.release();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms[0]?.hash).toBe(hash);
      expect(atoms[0]?.b64content).toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });
  });

  it("releases each pasted image reservation before staggered remount re-entry", async () => {
    const bytesA = bytesOf([1, 2, 3]);
    const bytesB = bytesOf([4, 5, 6]);
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const competing = reserveLandingImageBudget("near-cap", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - 6 },
    ]);
    expect(competing).not.toBeNull();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );
    await waitFor(() => {
      expect(setGates.has(hashA)).toBe(true);
      expect(setGates.has(hashB)).toBe(true);
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // Settle only A. Its original job must release A's anonymous share before
    // the remounted job reserves the hash-aware share; B remains fully pending
    // and keeps its own reservation throughout.
    setGates.get(hashA)?.release();
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(2);
      expect(atoms[0]?.hash).toBe(hashA);
      expect(atoms[0]?.b64content).toBeNull();
      expect(atoms[1]?.hash).toBeNull();
      expect(atoms[1]?.b64content).not.toBeNull();
    });

    setGates.get(hashB)?.release();
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms[1]?.hash).toBe(hashB);
      expect(atoms[1]?.b64content).toBeNull();
    });
    competing?.release();
  });

  it("re-reserves a pending image after an inactive gap and KEEPS it when capacity was consumed", async () => {
    const bytes = bytesOf([6, 6, 6]);
    const hash = await sha256Hex(bytes);

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "gap.png"));

    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    await act(async () => {
      setGates.get(hash)?.release();
      await Promise.resolve();
      await Promise.resolve();
    });

    const competingReservation = reserveLandingImageBudget("other-draft", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES },
    ]);
    expect(competingReservation).not.toBeNull();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // The user is TOLD - the refusal still toasts - and the image STAYS.
    //
    // This is a migration of bytes the draft already holds inline, not a paste
    // being admitted: `b64content` is the durable copy and the draft sends with
    // it exactly as it is. Deleting the node here destroyed an attachment the
    // user may no longer have anywhere, for no reason but a full budget at the
    // moment they reopened the draft.
    //
    // The accepted cost, stated because it is real: an inline node keeps this
    // draft out of `collectDirtyWrites` (`containsPendingInlineImageNode`), so
    // the row does not SYNC until a later mount migrates it. The draft is still
    // local, still editable, still sendable - and the toast names the exact
    // action that clears it. Every mount retries.
    await waitFor(() => {
      expect(mocks.reportableErrorToast).toHaveBeenCalledWith(
        "Couldn't add the image.",
        expect.objectContaining({
          description:
            "Remove images or close a draft yourself, then try again.",
        }),
        expect.objectContaining({
          message: "The image storage budget was exceeded.",
        }),
      );
    });
    const atoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(atoms).toHaveLength(1);
    // Still INLINE: not rewritten to a hash whose bytes were never charged.
    expect(atoms[0]?.b64content).not.toBeNull();
    competingReservation?.release();
  });

  // Seam 4: deletion ends the wait while the write can still be in flight.
  it("deleting a picture releases Send before the write settles and sweeps IDB", async () => {
    // Call through to the real scheduler so the sweep actually reclaims.
    mocks.scheduleLandingImageReconcile.mockImplementation(() => {
      mocks.actualScheduleLandingImageReconcile?.();
    });

    const bytes = bytesOf([5, 5, 5]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "delete.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    await waitFor(() => expect(setGates.has(hash)).toBe(true));

    const pendingAtoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(pendingAtoms).toHaveLength(1);
    const pendingId = pendingAtoms[0].id;

    mocks.rewriteResults.length = 0;
    mocks.scheduleLandingImageReconcile.mockClear();
    // Re-arm call-through after clear.
    mocks.scheduleLandingImageReconcile.mockImplementation(() => {
      mocks.actualScheduleLandingImageReconcile?.();
    });

    // Remove the pending node before the durable write settles.
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    handle?.removeImageAttachmentById(pendingId);

    await waitFor(() => {
      expect(
        collectImageAtoms(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
            .content ?? emptyDoc(),
        ),
      ).toHaveLength(0);
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });
    setGates.get(hash)?.release();

    await waitFor(() => {
      expect(mocks.scheduleLandingImageReconcile).toHaveBeenCalled();
    });

    // Session release + follow-up IDB delete (debounced reconcile chain).
    await waitFor(
      async () => {
        // Force any pending debounced reconcile to run under real timers.
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 300));
        });
        // A second pass clears keys that were session-protected on the first.
        await mocks.actualReconcile?.();
        await mocks.actualReconcile?.();
        const keys = await imageHashKeys();
        expect(keys).toEqual([]);
        expect(mocks.rewriteResults).toEqual([]);
      },
      { timeout: 3000 },
    );
  });

  // Seam 5: budget rejection → exactly one toast with the budget copy.
  it("budget rejection toasts exactly once with the budget copy (no double toast)", async () => {
    // Fill the partition budget with a large hash-only atom on an inactive draft
    // while activeDraftId stays null (unattributed paste cannot evict).
    const bigSize = 64 * 1024 * 1024;
    useLandingDraftStore.setState({
      drafts: [
        {
          id: "budget-filler",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "filler",
                      fileName: "filler.png",
                      hash: "a".repeat(64),
                      mimeType: "image/png",
                      size: bigSize,
                    },
                  },
                ],
              },
            ],
          },
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
        },
      ],
      activeDraftId: null,
    });

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    const bytes = bytesOf([6, 6, 6]);
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "blocked.png"));

    await waitFor(() => {
      expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
    });
    expect(mocks.reportableErrorToast).toHaveBeenCalledWith(
      "Couldn't add the image.",
      {
        description: "Create a draft or remove images before trying again.",
      },
      {
        title: "Could not add image",
        message: "The image storage budget was exceeded.",
        code: null,
        source: "Composer",
      },
    );
    // No pending image was admitted — read back through the live editor
    // handle (a null-bound paste never attaches a registry runtime to
    // inspect, since no draft was created for it).
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    expect(collectImageAtoms(handle?.getJSON() ?? emptyDoc())).toHaveLength(0);
    // Budget path must not also fire the generic corrupted/too-large toast.
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  // Seam 6: restart simulation — rehydrate from stripped serialized state;
  // the pending image is absent (accepted imperfection: process exit mid-ingest).
  it("restart from serialized stripped state drops the pending image (accepted imperfection)", async () => {
    const bytes = bytesOf([7, 7, 7]);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "restart.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(
        collectImageAtoms(
          useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
        )[0]?.b64content,
      ).not.toBeNull();
    });

    // Capture the serialized (stripped) payload — process-exit durable form.
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      expect(raw).not.toContain("b64content");
    });
    const serialized = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    expect(serialized).not.toBeNull();

    // Simulate restart: wipe live stores, keep only the serialized form.
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, serialized ?? "{}");
    await useLandingDraftStore.persist.rehydrate();

    const rehydrated = useLandingDraftStore.getState().drafts;
    expect(rehydrated).toHaveLength(1);
    // Accepted imperfection: pending b64 was never in the serialized form, so
    // the image is gone after process restart mid-ingest.
    expect(
      collectImageAtoms(rehydrated[0]?.content ?? emptyDoc()),
    ).toHaveLength(0);
    expect(
      serializedHasStringB64(JSON.stringify(rehydrated[0]?.content ?? {})),
    ).toBe(false);
  });

  // Concurrency fix: structured paste launches ONE background job per pending
  // image node, synchronously and without awaiting one another
  // (`runPendingImageJob`/`trackPendingImageJob`). Before the mount's
  // preparation session serialized `prepare` calls, two pasted inline images
  // both called `createImageBitmap` in the SAME tick. `mixedContent` below
  // uses PNG-magic-but-header-less bytes (`distinctPngBytes`, via
  // `pngBytesOfSize`) specifically so the fallback DECODE path is reached -
  // the file's other fixtures (`bytesOf([...])`) deliberately mismatch their
  // declared MIME and never reach `createImageBitmap` at all.
  it("serializes structured-paste decodes: two pasted images never hold two bitmaps at once", async () => {
    const bytesA = distinctPngBytes(1);
    const bytesB = distinctPngBytes(2);
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const double = installDecodeOrderDouble();

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Both images were accepted into the document, but the OLD code would
    // have called `createImageBitmap` for BOTH in this same tick. With the
    // session queue, only the first has started.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);

    double.gates[0]?.();
    await waitFor(() => expect(double.gates).toHaveLength(2));
    // The second decode only starts after the first bitmap's close ran -
    // this is the assertion an unserialized (both-in-one-tick) launch fails.
    expect(double.events).toEqual([
      "decode-call:0",
      "close:0",
      "decode-call:1",
    ]);

    double.gates[1]?.();

    // Drive the rest to completion through the existing durable-write gate
    // (both images are verbatim after decode: small dims, under the output
    // ceiling, so the prepared bytes equal the source bytes and hash the
    // same as `bytesOf`-based cases elsewhere in this file).
    await waitFor(() => {
      expect(setGates.has(hashA)).toBe(true);
      expect(setGates.has(hashB)).toBe(true);
    });
    setGates.get(hashA)?.release();
    setGates.get(hashB)?.release();

    const draftId = useLandingDraftStore.getState().activeDraftId;
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hashA, hashB]);
    });
  });

  // Same defect, the remount re-entry path: `reingestPendingImages` loops
  // synchronously over every still-pending atom and calls
  // `startPendingImageIngest` for each - the second mount's own launch site
  // that does not await between jobs.
  it("serializes remount re-entry decodes: two still-pending images decode one at a time on the new mount", async () => {
    const bytesA = distinctPngBytes(3);
    const bytesB = distinctPngBytes(4);
    const double = installDecodeOrderDouble();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Only the first mount's first decode has started; leave it (and the
    // still-queued second image) unsettled and navigate away, exactly like
    // "unmount mid-ingest remount restarts ingest" above.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    mocks.scheduleLandingImageReconcile.mockClear();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // The remount's re-entry has two still-pending atoms (both b64, neither
    // hashed) and launches a job for each. The OLD code would have started
    // BOTH new decodes in this same tick; the queue means only one more.
    await waitFor(() => expect(double.gates).toHaveLength(2));
    expect(double.events).toEqual(["decode-call:0", "decode-call:1"]);

    double.gates[1]?.();
    await waitFor(() => expect(double.gates).toHaveLength(3));
    expect(double.events).toEqual([
      "decode-call:0",
      "decode-call:1",
      "close:1",
      "decode-call:2",
    ]);
  });

  // Both queued images must release their charges on abort, before either
  // decode settles. The competing reservation leaves exactly their size free.
  it("keeps a remounted image whose anonymous reservation was released on abort, at the exact budget cap", async () => {
    const bytesA = distinctPngBytes(1);
    const bytesB = distinctPngBytes(2);
    const pastedBytes = bytesA.byteLength + bytesB.byteLength;
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const double = installDecodeOrderDouble();

    const competing = reserveLandingImageBudget("near-cap-abort-release", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - pastedBytes },
    ]);
    expect(competing).not.toBeNull();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Only the first image's decode has started - the second job's own
    // `prepare` call is queued behind it on the same mount's session,
    // so NEITHER original job has settled, and both still
    // hold their own anonymous reservation.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    // Tightness check: the budget is exactly full right now - a third byte
    // cannot be reserved.
    const probeBeforeUnmount = reserveLandingImageBudget("probe-before", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeBeforeUnmount).toBeNull();

    view.unmount();
    mocks.scheduleLandingImageReconcile.mockClear();

    // Tightness check: unmounting aborts both original jobs, and with the
    // abort-bound release BOTH anonymous charges free immediately - neither
    // job's decode or store had to settle first. Exactly `pastedBytes`
    // fits now; not one byte more was freed, and not one byte less.
    const probeAfterUnmount = reserveLandingImageBudget("probe-after-unmount", [
      { hash: null, bytes: pastedBytes },
    ]);
    expect(probeAfterUnmount).not.toBeNull();
    const probeOverAfterUnmount = reserveLandingImageBudget("probe-over", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeOverAfterUnmount).toBeNull();
    probeAfterUnmount?.release();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // Remount re-entry launches a new job for each still-pending atom.
    await waitFor(() => expect(double.gates).toHaveLength(2));

    double.gates[1]?.();
    await waitFor(() => expect(setGates.has(hashA)).toBe(true));
    setGates.get(hashA)?.release();

    await waitFor(() => expect(double.gates).toHaveLength(3));
    double.gates[2]?.();
    await waitFor(() => expect(setGates.has(hashB)).toBe(true));
    setGates.get(hashB)?.release();

    // Both images SURVIVE remount: rewritten to a hash and still in the
    // document, never removed by a `postStoreReservation === null` refusal.
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hashA, hashB]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });
    // Budget is exactly full again (no slack) after both hash-aware charges.
    const probeAfterRemount = reserveLandingImageBudget("probe-after-remount", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeAfterRemount).toBeNull();

    competing?.release();
  });
});

// A staged sandbox is where the staged send runs the draft, though the
// placement has not moved. The placement host is this machine here, so a path
// typed into the draft would be one the placement can read and the sandbox
// cannot: the dropped file travels as an attachment instead.
describe("landing composer: a file dropped while a sandbox is staged", () => {
  const REPORT_PATH = "/Users/me/report.pdf";

  beforeEach(() => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    mocks.putBlob.mockResolvedValue({ ok: true });
    mocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
    installHostDirectoryRows([sandboxHostEntry("host-test", null)]);
  });
  afterEach(resetHostDirectoryRows);

  it("is typed as a path, and not uploaded, when nothing is staged", async () => {
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    dropReport();
    await waitForPasteToSettle();

    expect(typedPathSpans(editorDocument())).toEqual([REPORT_PATH]);
    expect(attachedFileNames(editorDocument())).toEqual([]);
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it.each([
    { staged: "a new sandbox", target: STAGED_NEW_TARGET },
    {
      staged: "a resting sandbox on another computer",
      target: stagedExistingTarget("sandbox-host"),
    },
  ])(
    "is attached once this device keeps it, with no path typed and no upload, when $staged is staged",
    async ({ target }) => {
      render(<KeyedLandingComposerHarness />);
      await waitForEditorReady();
      stageOnLandingSurface(target);

      dropReport();
      await waitFor(() => expect(setGates.size).toBe(1));
      expect(attachedFileNames(editorDocument())).toEqual([]);
      for (const gate of setGates.values()) gate.release();
      await waitForPasteToSettle();

      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual(["report.pdf"]);
      expect(mocks.putBlob).not.toHaveBeenCalled();
    },
  );
});

describe("attachment work and dictation keep their draft open on this device", () => {
  beforeEach(() => setMobileApp(true));
  afterEach(() => setMobileApp(false));
  const REPORT_PATH = "/Users/me/report.pdf";

  function rowOfDraft(draftId: string) {
    return useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
  }

  /** The person opens one draft, then a second, over the source draft. */
  function openTwoOtherDrafts(): void {
    useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().createDraft(null);
  }

  /** The source draft is still open and its editor is still mounted. */
  function expectHeldOpen(draftId: string): void {
    expect(rowOfDraft(draftId)?.closedOnThisDevice).toBeUndefined();
    expect(screen.getByTestId(`open-draft-${draftId}`)).toBeTruthy();
  }

  async function reloadFromSaved(): Promise<void> {
    const saved = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (saved === null) throw new Error("expected the saved drafts");
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
    await useLandingDraftStore.persist.rehydrate();
  }

  /**
   * Starts the work held at its first async step, opens two other drafts,
   * checks the source stays open, lets the work land, and checks the content
   * is in the draft, in the saved drafts after a reload, and that only then
   * is the draft closed on this device.
   */
  async function expectHeldThenLanded(args: {
    readonly draftId: string;
    readonly start: () => Promise<void> | void;
    readonly finish: () => Promise<void>;
    readonly landed: (content: JsonContent) => boolean;
  }): Promise<void> {
    const { draftId } = args;
    await args.start();
    openTwoOtherDrafts();
    expectHeldOpen(draftId);

    await args.finish();
    await act(async () => {
      draftRuntimeRegistry.flushAll();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(args.landed(rowOfDraft(draftId)?.content ?? emptyDoc())).toBe(
        true,
      ),
    );
    await waitFor(() =>
      expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
    );

    await reloadFromSaved();
    expect(args.landed(rowOfDraft(draftId)?.content ?? emptyDoc())).toBe(true);
    expect(rowOfDraft(draftId)?.closed).toBe(false);
  }

  function pngFile(bytes: Uint8Array<ArrayBuffer>, name: string): File {
    return new File([bytes], name, { type: "image/png" });
  }

  function hasImageHash(hash: string): (content: JsonContent) => boolean {
    return (content) =>
      collectImageAtoms(content).some((atom) => atom.hash === hash);
  }

  it("holds a clipboard image file through its decode and its store write, then keeps it in the draft and the saved drafts", async () => {
    const bytes = distinctPngBytes(21);
    const hash = await sha256Hex(bytes);
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: async () => {
        fireEvent.paste(screen.getByTestId("composer-editor"), {
          clipboardData: fileTransfer([pngFile(bytes, "clip.png")]),
        });
        await waitFor(() => expect(double.gates).toHaveLength(1));
      },
      finish: async () => {
        double.gates[0]?.();
        await waitFor(() => expect(setGates.has(hash)).toBe(true));
        // Still held at the store write, after the decode is over.
        expectHeldOpen(first);
        await act(async () => {
          setGates.get(hash)?.release();
          await Promise.resolve();
        });
      },
      landed: hasImageHash(hash),
    });
  });

  it("holds a dropped file through its read and its store write while a sandbox is staged, attaches it once, and keeps it in the saved drafts", async () => {
    mocks.localHostId = "host-test";
    mocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
    const body = new TextEncoder().encode("pdf body");
    const hash = await sha256Hex(body);
    const read = Promise.withResolvers<ArrayBuffer>();
    const report = pdfFile("report.pdf");
    Object.defineProperty(report, "arrayBuffer", { value: () => read.promise });
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    stageOnLandingSurface(STAGED_NEW_TARGET);

    await expectHeldThenLanded({
      draftId: first,
      start: () => {
        fireEvent.drop(screen.getByTestId("composer-editor"), {
          dataTransfer: fileTransfer([report]),
        });
      },
      finish: async () => {
        read.resolve(body.buffer);
        await waitFor(() => expect(setGates.has(hash)).toBe(true));
        // Still held at the store write, after the read is over.
        expectHeldOpen(first);
        await act(async () => {
          setGates.get(hash)?.release();
          await Promise.resolve();
        });
      },
      landed: (content) => attachedFileNames(content).join() === "report.pdf",
    });
  });

  it("holds a dropped path while it resolves, then types it into the draft and the saved drafts", async () => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    const resolved = Promise.withResolvers<string[]>();
    mocks.resolveDroppedFilePaths.mockReturnValue(resolved.promise);
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: () => {
        dropReport();
      },
      finish: async () => {
        resolved.resolve([REPORT_PATH]);
        await Promise.resolve();
      },
      landed: (content) => JSON.stringify(content).includes(REPORT_PATH),
    });
  });

  it("holds the draft for an image the attach picker hands over, as for a paste", async () => {
    const bytes = distinctPngBytes(22);
    const hash = await sha256Hex(bytes);
    mocks.pickedImage.current = pngFile(bytes, "picked.png");
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: async () => {
        fireEvent.click(screen.getByTestId("lifecycle-attach-images"));
        await waitFor(() => expect(double.gates).toHaveLength(1));
      },
      finish: async () => {
        double.gates[0]?.();
        await waitFor(() => expect(setGates.has(hash)).toBe(true));
        await act(async () => {
          setGates.get(hash)?.release();
          await Promise.resolve();
        });
      },
      landed: hasImageHash(hash),
    });
  });

  it.each(["requesting", "recording", "transcribing"] as const)(
    "keeps the draft open while dictation is %s, then lands the transcript in it before the draft is closed here",
    async (state) => {
      const first = useLandingDraftStore.getState().createDraft(null);
      render(<OpenDraftsHarness />);
      await waitForEditorReady();
      const editor = mocks.capturedHandle.current;
      if (editor === null) throw new Error("expected the editor");

      await expectHeldThenLanded({
        draftId: first,
        start: () => {
          act(() => {
            mocks.dictation.state = state;
            for (const listener of mocks.dictation.listeners) listener();
          });
        },
        finish: async () => {
          editor.insertDictatedText("spoken words");
          await act(async () => {
            mocks.dictation.state = "idle";
            for (const listener of mocks.dictation.listeners) listener();
            await Promise.resolve();
          });
        },
        landed: (content) => JSON.stringify(content).includes("spoken words"),
      });
    },
  );

  describe("a dictation whose session outlives its button", () => {
    const FALLBACK_MS = 15_000;
    const CAP_MS = 60_000;
    const globalWithAudio = globalThis as { AudioContext?: unknown };
    let originalAudioContext: unknown;
    let originalMediaDevices: PropertyDescriptor | undefined;

    class FakeScriptProcessor {
      onaudioprocess: unknown = null;
      connect(): void {}
      disconnect(): void {}
    }
    class FakeAudioContext {
      state = "running";
      readonly sampleRate = 16_000;
      readonly destination = {};
      createMediaStreamSource(): {
        connect(): void;
        disconnect(): void;
      } {
        return { connect: () => undefined, disconnect: () => undefined };
      }
      createScriptProcessor(): FakeScriptProcessor {
        return new FakeScriptProcessor();
      }
      resume(): Promise<void> {
        return Promise.resolve();
      }
      close(): Promise<void> {
        return Promise.resolve();
      }
    }

    beforeEach(() => {
      mocks.dictation.real = true;
      useSettingsStore.setState({ voiceInputEnabled: true });
      originalAudioContext = globalWithAudio.AudioContext;
      globalWithAudio.AudioContext = FakeAudioContext;
      originalMediaDevices = Object.getOwnPropertyDescriptor(
        navigator,
        "mediaDevices",
      );
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: () =>
            Promise.resolve({ getTracks: () => [{ stop: () => undefined }] }),
        },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
      globalWithAudio.AudioContext = originalAudioContext;
      if (originalMediaDevices !== undefined) {
        Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
      } else {
        Reflect.deleteProperty(navigator, "mediaDevices");
      }
    });

    /** Runs the clock, and the work-settled pass the store queues behind it. */
    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    /**
     * Dictation in draft A, stopped, then the person opens another draft and
     * the clock runs to `finalAtMs` after Stop (`null`: past the cap with no
     * transcript). Returns what the speech client was told.
     */
    async function dictateThenSwitch(args: {
      readonly finalAtMs: number | null;
    }): Promise<{ readonly draftId: string; readonly closeCalls: number }> {
      const first = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(first, typed("Prior text"), null);
      render(<OpenDraftsHarness />);
      await waitForEditorReady();

      fireEvent.click(screen.getByTestId("lifecycle-dictation-toggle"));
      await waitFor(() =>
        expect(speech.FakeSpeechStreamClient.instances).toHaveLength(1),
      );
      const client = speech.FakeSpeechStreamClient.instances[0];
      act(() => {
        client.callbacks.onReady();
      });
      await waitFor(() => {
        expect(screen.getByTestId("lifecycle-dictation-stop")).toBeTruthy();
      });
      // Edits made so far are written before the clock is faked, so no write
      // from before it is left waiting on a timer that never runs.
      await act(async () => {
        draftRuntimeRegistry.flushAll();
        await Promise.resolve();
      });
      vi.useFakeTimers();
      fireEvent.click(screen.getByTestId("lifecycle-dictation-stop"));
      expect(client.flushCalls).toBe(1);

      // The person opens another draft while the transcript is on its way.
      useLandingDraftStore.getState().createDraft(null);
      await advance(0);
      expectHeldOpen(first);

      // The button gives up waiting at the fallback; the session does not.
      await advance(FALLBACK_MS);
      expectHeldOpen(first);
      if (args.finalAtMs === null) {
        await advance(CAP_MS);
      } else {
        await advance(args.finalAtMs - FALLBACK_MS);
        expectHeldOpen(first);
        await act(async () => {
          client.callbacks.onTranscript({
            text: "late words",
            isFinal: true,
          });
          await Promise.resolve();
        });
        // The words are in, but the host has not said it is done.
        expectHeldOpen(first);
        await act(async () => {
          client.callbacks.onFlushed();
          await Promise.resolve();
        });
      }
      // The inserted words are written to the draft after the edit debounce.
      await advance(1_000);
      vi.useRealTimers();
      return { draftId: first, closeCalls: client.closeCalls };
    }

    it.each([16_000, 59_000])(
      "keeps the draft open for a final transcript that arrives %i ms after Stop, lands it, and closes the draft only once the session has ended",
      async (finalAtMs) => {
        const { draftId, closeCalls } = await dictateThenSwitch({ finalAtMs });

        await waitFor(() =>
          expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
        );
        expect(closeCalls).toBe(1);
        await act(async () => {
          draftRuntimeRegistry.flushAll();
          await Promise.resolve();
        });
        const landed = (content: JsonContent | undefined) =>
          JSON.stringify(content).includes("late words");
        expect(landed(rowOfDraft(draftId)?.content)).toBe(true);
        await reloadFromSaved();
        expect(landed(rowOfDraft(draftId)?.content)).toBe(true);
        expect(JSON.stringify(rowOfDraft(draftId)?.content)).toContain(
          "Prior text",
        );
      },
    );

    it("lets go of the draft at the late-final cap when no transcript comes, keeping its prior text", async () => {
      const { draftId, closeCalls } = await dictateThenSwitch({
        finalAtMs: null,
      });

      await waitFor(() =>
        expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
      );
      expect(closeCalls).toBe(1);
      expect(JSON.stringify(rowOfDraft(draftId)?.content)).toContain(
        "Prior text",
      );
      expect(JSON.stringify(rowOfDraft(draftId)?.content)).not.toContain(
        "late words",
      );
    });
  });

  it("releases the hold when the image store rejects, keeps the prior text, and then closes the draft here", async () => {
    const bytes = distinctPngBytes(23);
    const hash = await sha256Hex(bytes);
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(first, typed("Prior text"), null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    fireEvent.paste(screen.getByTestId("composer-editor"), {
      clipboardData: fileTransfer([pngFile(bytes, "clip.png")]),
    });
    await waitFor(() => expect(double.gates).toHaveLength(1));
    openTwoOtherDrafts();
    expectHeldOpen(first);

    double.gates[0]?.();
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    await act(async () => {
      setGates.get(hash)?.reject(new Error("the image store refused it"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(rowOfDraft(first)?.closedOnThisDevice).toBe(true),
    );
    expect(JSON.stringify(rowOfDraft(first)?.content)).toContain("Prior text");
    expect(collectImageAtoms(rowOfDraft(first)?.content ?? emptyDoc())).toEqual(
      [],
    );
  });
});

function pasteComposerContent(content: JsonContent): void {
  const html = buildComposerClipboardHtml(
    content,
    composerClipboardPlainText(content),
  );
  fireEvent.paste(screen.getByTestId("composer-editor"), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/html"],
      getData: (type: string) => (type === "text/html" ? html : ""),
    },
  });
}

function dropReport(): void {
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([pdfFile("report.pdf")]),
  });
}

/** Stages `target` under the key the landing composer stages under. */
function stageOnLandingSurface(target: StagedSandboxTarget): void {
  const surfaceKey = renderHook(() => useComposerSurfaceHostKey());
  act(() => {
    useStagedSandboxStore.getState().stage(surfaceKey.result.current, target);
  });
  surfaceKey.unmount();
}

function mixedContent(b64a: string, b64b: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "A" },
          {
            type: "imageAttachment",
            attrs: {
              id: "src-1",
              fileName: "one.png",
              b64content: b64a,
              mimeType: "image/png",
              size: 3,
            },
          },
          { type: "text", text: "B" },
          {
            type: "imageAttachment",
            attrs: {
              id: "src-2",
              fileName: "two.png",
              b64content: b64b,
              mimeType: "image/png",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

function imageOnlyContent(b64: string, fileName: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `src-${fileName}`,
              fileName,
              b64content: b64,
              mimeType: "image/png",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

/** A single non-storable (BMP) image node - a format the host's writer refuses. */
function nonStorableContent(b64: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "src-bmp",
              fileName: "shot.bmp",
              b64content: b64,
              mimeType: "image/bmp",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

function emptyDoc(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

/** True when any image atom carries a non-null string `b64content` payload. */
function latestProjectedContent(
  patches: readonly DesktopPerWindowStatePatch[],
) {
  for (const patch of [...patches].reverse()) {
    for (const edit of [...(patch.landingDraftEdits ?? [])].reverse()) {
      if (edit.kind === "create") return edit.draft.content;
      if (edit.kind === "set" && edit.fields.content !== undefined)
        return edit.fields.content;
    }
  }
  throw new Error("No draft content was projected");
}

function serializedHasStringB64(serialized: string | null): boolean {
  if (serialized === null) return false;
  // Match only real base64 payloads, not the `"b64content":null` attr that a
  // hash-only node may still carry after rewrite.
  return /"b64content"\s*:\s*"[^"]+"/.test(serialized);
}

function bytesOf(values: readonly number[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(values);
}
