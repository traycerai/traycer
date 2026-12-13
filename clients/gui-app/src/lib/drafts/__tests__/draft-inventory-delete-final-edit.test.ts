import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

function words(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const PENDING_FILE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: null,
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: 12,
            uploadState: "pending",
          },
        },
      ],
    },
  ],
};

const COMPLETE_FILE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: "a".repeat(64),
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: 12,
          },
        },
      ],
    },
  ],
};

const MARKER: LandingDraftIntro = {
  kind: "task",
  environment: {
    id: "team-1",
    bucket: "team",
    ownerId: "team-1",
    hostId: null,
  },
  badgeColor: null,
  openedAt: 1,
  accountId: null,
  hostId: null,
};

function press(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

/** A marked draft holding `words("first")`, listed as the Drafts list holds it. */
function markedDraft(): LandingDraftTab {
  const store = useLandingDraftStore.getState();
  const id = store.createDraft(null);
  store.setDraftContent(id, words("first"), null);
  store.setDraftIntro(id, MARKER);
  const row = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (row === undefined) throw new Error("expected a draft");
  return row;
}

function reset(): void {
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftRetirementsForTests();
  window.localStorage.clear();
}

beforeEach(reset);
afterEach(reset);

describe("deleting a draft whose editor has not written its last words yet", () => {
  it("Undo brings back the last words and the marker", () => {
    const listed = markedDraft();
    const runtime = draftRuntimeRegistry.getOrHydrate(listed.id);
    if (runtime === null) throw new Error("expected a runtime");
    // Inside the debounce: the store still holds "first".
    runtime.setSnapshot(words("first and final"), null);
    expect(useLandingDraftStore.getState().drafts[0]?.content).toEqual(
      words("first"),
    );

    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(outcome.undo(press())).toBe(true);

    const restored = useLandingDraftStore.getState().drafts.at(0);
    expect(restored?.content).toEqual(words("first and final"));
    expect(restored?.intro).toEqual(MARKER);
  });
});

describe("deleting a draft with work still on its way in", () => {
  it("is refused while an upload is held, and works once it lands", () => {
    const listed = markedDraft();
    const runtime = draftRuntimeRegistry.getOrHydrate(listed.id);
    if (runtime === null) throw new Error("expected a runtime");
    const release = runtime.beginWork();
    const before = useLandingDraftStore.getState().drafts;

    expect(deleteLandingDraftRow(listed, null, null)).toEqual({
      deleted: false,
      busy: true,
    });
    expect(useLandingDraftStore.getState().drafts).toEqual(before);

    runtime.setSnapshot(COMPLETE_FILE, null);
    release();
    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(outcome.undo(press())).toBe(true);
    const restored = useLandingDraftStore.getState().drafts.at(0);
    expect(restored?.content).toEqual(COMPLETE_FILE);
    expect(restored?.intro).toEqual(MARKER);
  });

  it("is refused while a file in the snapshot is still pending", () => {
    const listed = markedDraft();
    const runtime = draftRuntimeRegistry.getOrHydrate(listed.id);
    if (runtime === null) throw new Error("expected a runtime");
    runtime.setSnapshot(PENDING_FILE, null);

    expect(deleteLandingDraftRow(listed, null, null)).toEqual({
      deleted: false,
      busy: true,
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);

    runtime.setSnapshot(COMPLETE_FILE, null);
    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(press())).toBe(true);
    expect(useLandingDraftStore.getState().drafts.at(0)?.content).toEqual(
      COMPLETE_FILE,
    );
  });
});

describe("deleting a draft whose send waits for a starting sandbox", () => {
  const SURFACE = "landing:window-test";

  it("is refused while the stage holds its send, and works once the stage lets go", () => {
    const listed = markedDraft();
    const staged = useStagedSandboxStore.getState();
    staged.stage(SURFACE, STAGED_NEW_TARGET);
    staged.report(SURFACE, { sendTaken: true, ownerId: listed.id });
    const before = useLandingDraftStore.getState().drafts;

    expect(deleteLandingDraftRow(listed, null, null)).toEqual({
      deleted: false,
      busy: true,
    });
    expect(useLandingDraftStore.getState().drafts).toEqual(before);
    expect(useStagedSandboxStore.getState().bySurface[SURFACE]).toMatchObject({
      sendTaken: true,
      ownerId: listed.id,
    });

    useStagedSandboxStore
      .getState()
      .report(SURFACE, { sendTaken: false, ownerId: null });
    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(outcome.undo(press())).toBe(true);
    const restored = useLandingDraftStore.getState().drafts.at(0);
    expect(restored?.content).toEqual(words("first"));
    expect(restored?.intro).toEqual(MARKER);
  });
});
