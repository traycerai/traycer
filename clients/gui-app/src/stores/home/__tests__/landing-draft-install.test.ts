import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emptyLandingDraftWorkspaceSnapshot,
  UNADOPTED_LANDING_DRAFT,
  useLandingDraftStore,
  type InstallLandingDraftInput,
} from "@/stores/home/landing-draft-store";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  resetLandingDraftRetirementsForTests,
  retireLandingDraft,
} from "@/lib/drafts/landing-draft-retirement";

const TEST_OWNER = "landing-install-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(TEST_OWNER);

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function snapshot(
  id: string,
  overrides: Partial<InstallLandingDraftInput>,
): InstallLandingDraftInput {
  return {
    id,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "migrated" }] },
      ],
    },
    selection: { from: 1, to: 9 },
    lastTouchedAt: 1_700_000_000_000,
    settings: SETTINGS,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
    ...overrides,
  };
}

/** The landing drafts' snapshot does not fit; every other key does. */
function refuseLandingDraftWrites(): () => void {
  const write = localStorage.setItem.bind(localStorage);
  const refuse = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((name, value) => {
      if (name === LANDING_DRAFT_PERSIST_KEY)
        throw new DOMException("No room", "QuotaExceededError");
      write(name, value);
    });
  return () => refuse.mockRestore();
}

function readDraft(id: string) {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (draft === undefined) throw new Error(`no draft ${id}`);
  return draft;
}

describe("landing draft store: installLandingDraft", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: TEST_OWNER, userName: TEST_OWNER, email: "" },
      contextMetadata: { userId: TEST_OWNER, username: TEST_OWNER },
    });
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    resetLandingDraftRetirementsForTests();
  });

  afterEach(() => {
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    resetLandingDraftRetirementsForTests();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("inserts the snapshot verbatim as a closed, dirty, unadopted row", () => {
    const input = snapshot("installed-1", {});

    expect(useLandingDraftStore.getState().installLandingDraft(input)).toBe(
      true,
    );

    const draft = readDraft("installed-1");
    expect(draft.content).toEqual(input.content);
    expect(draft.selection).toEqual({ from: 1, to: 9 });
    // The caller's timestamp survives - the stash migration ranks rows by it
    // and must not be re-stamped with `Date.now()`.
    expect(draft.lastTouchedAt).toBe(1_700_000_000_000);
    expect(draft.settings).toEqual(SETTINGS);
    expect(draft.closed).toBe(true);
    // Dirty and unadopted: the mirror adopts and publishes it on the next
    // sweep, exactly as a fork does.
    expect(draft.generation).toBe(1);
    expect(draft.syncedGeneration).toBe(0);
    expect(draft.adoption).toEqual(UNADOPTED_LANDING_DRAFT);
    expect(draft.hostRevision).toBe(0);
    expect(draft.supersedes).toBeNull();
  });

  it("keeps the host a draft was opened for through a reload", () => {
    useLandingDraftStore
      .getState()
      .installLandingDraft(snapshot("named", { namedHostId: "host-a" }));
    expect(readDraft("named").namedHostId).toBe("host-a");
    const stored: unknown = JSON.parse(
      localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) ?? "null",
    );
    expect(JSON.stringify(stored)).toContain('"namedHostId":"host-a"');
  });

  it("leaves the store as it was and throws when a saved install cannot be saved", () => {
    useLandingDraftStore.getState().installLandingDraft(snapshot("saved", {}));
    const drafts = useLandingDraftStore.getState().drafts;
    const stored = localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    const allowWrites = refuseLandingDraftWrites();
    try {
      expect(() =>
        useLandingDraftStore
          .getState()
          .installLandingDraft(snapshot("refused", {})),
      ).toThrow("No room");

      // Not an install: the row is gone, and nothing else moved.
      expect(useLandingDraftStore.getState().drafts).toBe(drafts);
      expect(localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(stored);
    } finally {
      allowWrites();
    }
    // Once storage has room, the same install goes through.
    expect(
      useLandingDraftStore
        .getState()
        .installLandingDraft(snapshot("refused", {})),
    ).toBe(true);
  });

  it("keeps the row readable and throws when an in-memory install cannot be saved", () => {
    useLandingDraftStore.getState().installLandingDraft(snapshot("saved", {}));
    const stored = localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    const allowWrites = refuseLandingDraftWrites();
    try {
      expect(() =>
        useLandingDraftStore
          .getState()
          .installLandingDraft(
            snapshot("last-copy", { durability: "in-memory" }),
          ),
      ).toThrow("No room");

      // The last copy there is stays readable, though storage never took it.
      expect(readDraft("last-copy").content).toEqual(
        snapshot("last-copy", {}).content,
      );
      expect(localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(stored);
    } finally {
      allowWrites();
    }
  });

  it("installs an OPEN row when asked, without making it active", () => {
    useLandingDraftStore
      .getState()
      .installLandingDraft(snapshot("installed-open", { closed: false }));

    expect(readDraft("installed-open").closed).toBe(false);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
  });

  it("leaves activeDraftId alone - the composer the user is typing in is not hijacked", () => {
    const activeId = useLandingDraftStore.getState().createDraft(null);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(activeId);

    useLandingDraftStore
      .getState()
      .installLandingDraft(snapshot("installed-2", {}));

    expect(useLandingDraftStore.getState().activeDraftId).toBe(activeId);
    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      activeId,
      "installed-2",
    ]);
  });

  it("refuses a retired id and an id already in the store", () => {
    retireLandingDraft("retired-id", null);
    expect(
      useLandingDraftStore
        .getState()
        .installLandingDraft(snapshot("retired-id", {})),
    ).toBe(false);
    expect(
      useLandingDraftStore.getState().drafts.some((d) => d.id === "retired-id"),
    ).toBe(false);

    expect(
      useLandingDraftStore
        .getState()
        .installLandingDraft(snapshot("installed-3", {})),
    ).toBe(true);
    // A second install for the same id must not overwrite the live row.
    expect(
      useLandingDraftStore.getState().installLandingDraft(
        snapshot("installed-3", {
          content: { type: "doc", content: [{ type: "paragraph" }] },
        }),
      ),
    ).toBe(false);
    expect(readDraft("installed-3").content).toEqual(
      snapshot("installed-3", {}).content,
    );
  });
});
