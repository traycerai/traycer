import {
  setupLandingComposerActions,
  TEST_HOST_ID,
} from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  SOURCE,
  DESTINATION,
  INITIAL,
  PICK,
  choose,
} from "./marked-draft-move-desktop.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { describe, expect, it, vi } from "vitest";
import type { PerWindowLandingDraft } from "../../../../../desktop/src/ipc-contracts/window-types";
import { collectDraftMirrorDirtyWrites } from "@/lib/drafts/draft-mirror-coordinator";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  adoptLandingDraft,
  applyLandingHostDocument,
  flushLandingDraftProjection,
  landingDraftRememberSynced,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function expectWindowMetadata(
  variant: string,
  author: PerWindowLandingDraft,
  mirror: PerWindowLandingDraft | undefined,
) {
  expect(mirror?.workspaceSeedPending).toBeUndefined();
  expect(author.workspaceSeedPending).toBeDefined();
  if (variant === "model" || variant === "folders") {
    expect(author.computerChoice).toBe(
      variant === "model" ? "model" : "folder",
    );
    expect(mirror?.computerChoice).toBeUndefined();
  }
  if (variant === "a computer held only in the newer window") {
    expect(author.heldComputerId).toBeUndefined();
    expect(mirror?.heldComputerId).toBe(TEST_HOST_ID);
  }
}

describe("a synced desktop draft on window close", () => {
  setupLandingComposerActions();
  it.for([
    "text",
    "folders",
    "model",
    "a computer held only in the newer window",
    "image",
    "settings",
    "staged sandbox",
  ])(
    "keeps only the fresh host mirror with %s",
    async (variant, { signal }) => {
      const bound = await openBoundLandingWindow(signal, {
        accountId: ACCOUNT,
        windowId: DESTINATION,
        directory: null,
        bindSends: true,
      });
      const { desktop, preferences } = bound;
      desktop.openWindow(SOURCE);
      const admission = preferences.admissions.current();
      expect(
        preferences.admissions.bind(SOURCE, admission.admissionId, ACCOUNT, 0),
      ).toBe(true);
      expect(
        await desktop.windows.bindLandingAccount(
          SOURCE,
          ACCOUNT,
          admission.admissionId,
        ),
      ).toBe(true);
      const actions = useLandingDraftStore.getState();
      const id = actions.createDraft(null);
      const hash = "ab".repeat(32);
      actions.setDraftContent(
        id,
        variant === "image"
          ? {
              type: "doc",
              content: [
                {
                  type: "imageAttachment",
                  attrs: {
                    id: "img",
                    hash,
                    mimeType: "image/png",
                    fileName: "shot.png",
                  },
                },
              ],
            }
          : INITIAL,
        null,
      );
      if (variant === "folders")
        actions.addDraftResolvedFolders(id, [
          {
            path: "/tmp/demo",
            name: "demo",
            repoIdentifier: null,
            hostId: null,
          },
        ]);
      if (variant === "model")
        actions.setDraftRunSelection(id, PICK.settings, false);
      if (variant === "settings") await choose(bound, id, PICK);
      adoptLandingDraft(id, TEST_HOST_ID);
      if (variant === "staged sandbox") {
        const key = landingDraftOwnSurfaceKey(id);
        useStagedSandboxStore.getState().stage(key, STAGED_NEW_TARGET);
        bound.beforeClose(() => useStagedSandboxStore.getState().clear(key));
      }
      const outgoing = collectDraftMirrorDirtyWrites(TEST_HOST_ID).find(
        (entry) => entry.write.draftId === id,
      );
      if (outgoing?.write.kind !== "landing")
        throw new Error("Missing landing write");
      const { write, generation } = outgoing;
      if (variant === "folders")
        expect(write.workspace?.folders).toHaveLength(1);
      if (variant === "image")
        expect(write.portable.blobHashes).toEqual([hash]);
      landingDraftRememberSynced(id, 1, generation, {
        ownerHostId: TEST_HOST_ID,
      });
      await flushLandingDraftProjection();
      // Freeze the acknowledged projection in W1. Reuse the renderer for a fresh W2 list.
      const author = desktop.windows.get(DESTINATION).landingDrafts.at(0);
      if (!author) throw new Error("Missing acknowledged row");
      expect(author.localContentEditId).toBeDefined();
      expect(author.localContentEdit).toBeUndefined();
      await desktop.windows.update(SOURCE, {
        landingAdmissionId: admission.writeAdmissionId ?? admission.admissionId,
        landingDraftEdits: [
          { kind: "create", draft: author, clearRevision: 0 },
        ],
      });
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      await flushLandingDraftProjection();
      const document = {
        ...landingDocument(id, 1, ""),
        ...write,
        kind: "landing" as const,
        revision: 1,
        ownerHostId: TEST_HOST_ID,
        adoption: { state: "adopted" as const, hostId: TEST_HOST_ID },
      };
      expect(applyLandingHostDocument(document, write.portable.content)).toBe(
        true,
      );
      if (variant === "a computer held only in the newer window")
        actions.setHeldComputer(id, TEST_HOST_ID);
      await flushLandingDraftProjection();
      const mirror = desktop.windows.get(DESTINATION).landingDrafts;
      expect(mirror).toMatchObject([
        { id, content: author.content, workspace: author.workspace },
      ]);
      expectWindowMetadata(variant, author, mirror[0]);
      desktop.windows.closeWindow(SOURCE, [DESTINATION]);
      await desktop.disk.flush();
      expect(
        desktop.disk.durableWindowSnapshots()?.[DESTINATION]?.landingDrafts,
      ).toEqual(mirror);
    },
  );
});
