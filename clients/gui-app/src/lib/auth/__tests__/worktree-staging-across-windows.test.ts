/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { describe, expect, it, vi } from "vitest";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import * as shared from "./main-owns-retirement.fixture";
import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";

import {
  landingDraft,
  stage,
  shown,
  onDisk,
  openOnMain,
  ready,
  pinsOnDisk,
  type StagingWindow,
  closeWindows,
  bootOnAAlone,
} from "./worktree-staging-across-windows.fixture";

interface SharedStagedDraft {
  readonly pair: shared.Pair;
  readonly windows: PerWindowState;
  readonly pinned: StagingWindow;
  readonly following: StagingWindow;
  readonly slot: Extract<WorktreeStagingKey, { surface: "landing" }>;
  readonly pinKey: string;
  readonly storedPinKey: string;
  /** The following window lets go of the slot; returns what it narrated. */
  readonly release: (nextHostId: string) => string[];
}

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  /**
   * A landing draft open in two windows, the pinned one's pick on the
   * draft's slot, and its composer pinned to that slot's host.
   */
  async function shareStagedDraft(
    namedHostId: string | undefined,
  ): Promise<SharedStagedDraft> {
    const pair = await bootOnAAlone();
    const pinned = await openOnMain(pair, "staging-pinned", ready);
    const following = await openOnMain(pair, "staging-following", ready);
    const windows = new PerWindowState(null);
    pair.main.attachSavedLandingWindows(windows, null);
    const slot = landingDraft("shared-draft");
    const pinKey = pinned.opened.surface.surfaceHostKey(
      "composer",
      "staging-pinned",
    );
    // As the record's JSON spells it.
    const storedPinKey = JSON.stringify(pinKey).slice(1, -1);
    for (const windowId of ["staging-pinned", "staging-following"]) {
      await windows.update(windowId, {
        landingDraftEdits: [
          {
            kind: "create",
            clearRevision: 0,
            draft: {
              id: "shared-draft",
              content: { type: "doc" },
              selection: null,
              lastTouchedAt: 0,
              settings: null,
              workspace: null,
              closed: false,
              ...(windowId === "staging-pinned" && namedHostId !== undefined
                ? { namedHostId }
                : {}),
            },
          },
        ],
      });
    }
    pinned.opened.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection(pinKey, slot.hostId);
    stage(pinned, slot, "/pinned-pick");
    await vi.waitFor(async () => {
      expect(await pinsOnDisk(pair)).toContain(storedPinKey);
      expect(await onDisk(pair)).toContain("/pinned-pick");
      expect(shown(following, slot)).toContain("/pinned-pick");
    });
    const narrated: string[] = [];
    return {
      pair,
      windows,
      pinned,
      following,
      slot,
      pinKey,
      storedPinKey,
      release: (nextHostId) => {
        following.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .releaseRepointedLandingDraft(slot, nextHostId, () =>
            narrated.push("following"),
          );
        return narrated;
      },
    };
  }

  async function expectReleased(draft: SharedStagedDraft): Promise<void> {
    const narrated = draft.release("following-host");
    await vi.waitFor(() => {
      expect(narrated).toEqual(["following"]);
    });
    expect(await onDisk(draft.pair)).not.toContain("/pinned-pick");
    await vi.waitFor(() => {
      expect(shown(draft.pinned, draft.slot)).toBe("null");
    });
  }

  it(
    "keeps the pick a pinned window shows when a window following the app-wide host lets go of the same draft's slot",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const narrated = draft.release("following-host");
        await vi.waitFor(() => {
          expect(shown(draft.following, draft.slot)).toContain("/pinned-pick");
        });
        expect(await onDisk(draft.pair)).toContain("/pinned-pick");
        expect(shown(draft.pinned, draft.slot)).toContain("/pinned-pick");
        expect(narrated).toEqual([]);

        // Once no other window shows that draft on that host, it clears.
        draft.pinned.opened.surface.useSurfaceHostSelectionStore
          .getState()
          .setSelection(draft.pinKey, null);
        await vi.waitFor(async () => {
          expect(await pinsOnDisk(draft.pair)).not.toContain(
            draft.storedPinKey,
          );
        });
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window's draft names another host, whatever that window's pin",
    async () => {
      try {
        await expectReleased(await shareStagedDraft("host-named-elsewhere"));
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "revisits a retained slot on the next repoint after the pinned window closed its draft",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const firstRepoint = draft.release("middle-host");
        await vi.waitFor(() =>
          expect(shown(draft.following, draft.slot)).toContain("/pinned-pick"),
        );
        expect(firstRepoint).toEqual([]);
        await draft.windows.update("staging-pinned", {
          landingDraftEdits: [
            {
              kind: "set",
              draftId: "shared-draft",
              ownershipEpoch: null,
              clearRevision: 0,
              fields: { closed: true },
            },
          ],
        });
        const oldHost = draft.slot.hostId;
        if (oldHost === null) throw new Error("the slot names its host");
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 1,
          preferredHostId: oldHost,
          targetHostId: oldHost,
          effectiveHostId: oldHost,
          servingPeer: { kind: "computer", hostId: oldHost },
          noPeerPresentation: null,
          leases: [],
        });
        await draft.pair.main.service.flush();
        expect(await onDisk(draft.pair)).toContain("/pinned-pick");
        const receive = draft.following.bridge.receive.bind(
          draft.following.bridge,
        );
        const inTransit = vi
          .spyOn(draft.following.bridge, "receive")
          .mockImplementation((change) => {
            if (
              change.kind !== "record" ||
              change.id.key !== "traycer-gui-app:worktree-intent-staging"
            )
              receive(change);
          });
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 2,
          preferredHostId: "following-host",
          targetHostId: "following-host",
          effectiveHostId: "following-host",
          // A repoint: the computer the app moved to serves it. With no peer
          // serving, the following window's placement is unresolved and main
          // keeps the slot.
          servingPeer: { kind: "computer", hostId: "following-host" },
          noPeerPresentation: null,
          leases: [],
        });
        await vi.waitFor(async () =>
          expect(await onDisk(draft.pair)).not.toContain("/pinned-pick"),
        );
        inTransit.mockRestore();
        expect(shown(draft.following, draft.slot)).toContain("/pinned-pick");
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window has closed, though its draft is saved",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        draft.pair.main.closeWindow("staging-pinned");
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window's pin is on a host whose lease is dead",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const pinnedHost = draft.slot.hostId;
        if (pinnedHost === null) throw new Error("the slot names its host");
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 1,
          preferredHostId: "host-following",
          targetHostId: "host-following",
          effectiveHostId: "host-following",
          servingPeer: null,
          noPeerPresentation: null,
          leases: [
            { hostId: "host-following", status: "ready", dead: null },
            {
              hostId: pinnedHost,
              status: "dead",
              dead: { reason: "offline" },
            },
          ],
        });
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
