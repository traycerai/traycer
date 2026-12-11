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
  local,
  worktree,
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

  it(
    "keeps both accounts' explicit modes on shared landing drafts across a switch and reopen",
    async () => {
      const pair = await bootOnAAlone();
      const window = await openOnMain(pair, "mode-window", ready);
      const windows = new PerWindowState(null);
      pair.main.attachSavedLandingWindows(windows, null);
      const a = landingDraft("mode-a2");
      const b = landingDraft("mode-b2");
      const folder = "/synthetic/shared-folder";
      const bEntry = {
        ...worktree(folder, true),
        branch: {
          type: "new" as const,
          name: "explicit-b-choice",
          source: "explicit-b-source",
          carryUncommittedChanges: false,
        },
      };
      try {
        await windows.update("mode-window", {
          landingDraftEdits: [a, b].map(({ draftId }) => ({
            kind: "create" as const,
            clearRevision: 0,
            draft: {
              id: draftId,
              content: { type: "doc" },
              selection: null,
              lastTouchedAt: 0,
              settings: null,
              workspace: null,
              closed: false,
              namedHostId: a.hostId ?? undefined,
            },
          })),
        });
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .stageEntry(a, local(folder));
        await vi.waitFor(async () => expect(await onDisk(pair)).toContain(folder));

        await shared.signInAs(window.opened, pair.host, "account-b-token");
        await vi.waitFor(() =>
          expect(shared.windowFace(window.opened).userId).toBe(shared.ACCOUNT_B.id),
        );
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .stageEntry(b, bEntry);
        await vi.waitFor(async () =>
          expect(await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id)).toContain(
            "explicit-b-source",
          ),
        );

        const bRecordEvents: string[] = [];
        const stopRecording = pair.main.service.onChange((change) => {
          if (
            change.kind === "record" &&
            change.id.key === shared.STAGING &&
            change.id.accountId === shared.ACCOUNT_B.id
          ) {
            bRecordEvents.push(JSON.stringify(change.record.value));
          }
        });
        await shared.signInAs(window.opened, pair.host, "account-a-token");
        await vi.waitFor(() =>
          expect(shared.windowFace(window.opened).userId).toBe(shared.ACCOUNT_A.id),
        );
        await pair.main.flush();
        const aBeforePicker = await onDisk(pair);
        const bBeforePicker = await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id);
        expect(aBeforePicker).toContain(folder);
        expect(bBeforePicker).toContain("explicit-b-choice");
        expect(bBeforePicker).toContain("explicit-b-source");

        window.opened.unmount();
        const reopened = await openOnMain(pair, "mode-window", ready);
        expect(shown(reopened, a)).toContain(folder);
        expect(await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id)).toContain(
          "explicit-b-source",
        );
        expect(bRecordEvents.every((record) => record.includes("explicit-b-source"))).toBe(true);
        stopRecording();

        // A real draft close remains allowed to retire its staging slot.
        await windows.update("mode-window", {
          landingDraftEdits: [{
            kind: "set",
            draftId: "mode-b2",
            ownershipEpoch: null,
            clearRevision: 0,
            fields: { closed: true },
          }],
        });
        await vi.waitFor(async () =>
          expect(await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id)).not.toContain(
            "explicit-b-source",
          ),
        );
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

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
          servingPeer: null,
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
          servingPeer: null,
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
