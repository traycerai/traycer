/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { WORKTREE_INTENT_STAGING_CAP } from "@/stores/worktree/worktree-intent-staging-persisted";
import * as shared from "./main-owns-retirement.fixture";
import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";

import {
  LANDING,
  SIBLING,
  landingDraft,
  worktree,
  stage,
  shown,
  onDisk,
  openOnMain,
  ready,
  holdSends,
  slotsOf,
  closeWindows,
} from "./worktree-staging-across-windows.fixture";

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  it(
    "brings no cleared pick back when a window that heard Clear stages its next pick",
    async () => {
      const pair = await shared.bootMainOnA();
      const second = await openOnMain(pair, "clear-w2", ready);
      const first = await openOnMain(pair, "clear-w1", ready);
      try {
        stage(first, LANDING, "/before-clear");
        await vi.waitFor(() => {
          expect(shown(second, LANDING)).toContain("/before-clear");
        });
        await pair.main.service.clear({ requestId: "clear-staging" });
        await vi.waitFor(() => {
          expect(shown(first, LANDING)).toBe("null");
          expect(shown(second, LANDING)).toBe("null");
        });
        stage(second, SIBLING, "/after-clear");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/after-clear");
        });
        expect(await onDisk(pair)).not.toContain("/before-clear");
        const reopened = await openOnMain(pair, "clear-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, SIBLING)).toContain("/after-clear");
        });
        expect(shown(reopened, LANDING)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "applies the proven Clear before a suspended window can load the next account admission",
    async () => {
      const pair = await shared.bootMainOnA();
      await openOnMain(pair, "clear-initiator", ready);
      const resumed = await openOnMain(pair, "clear-suspended", ready);
      const preferences = await import("@/lib/persist/preference-storage");
      let applied = 0;
      const stop = preferences.subscribeDraftsClear((revision) => {
        applied = revision;
      });
      try {
        stage(resumed, LANDING, "/pre-clear-pick");
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/pre-clear-pick"),
        );
        resumed.bridge.holdCleared = true;
        const load = resumed.bridge.loadAccount.bind(resumed.bridge);
        const loaded = Promise.withResolvers<number>();
        vi.spyOn(resumed.bridge, "loadAccount").mockImplementation(
          async (request) => {
            const appliedAtRequest = applied;
            const result = await load(request);
            if (result.kind === "loaded") loaded.resolve(appliedAtRequest);
            return result;
          },
        );

        // Main's admission reaches this window while its Clear event is queued.
        const { revision } = await pair.main.service.clear({
          requestId: "clear-suspended",
        });
        expect(await loaded.promise).toBe(revision);
        expect(shown(resumed, LANDING)).toBe("null");
        stage(resumed, SIBLING, "/post-clear-pick");
        resumed.bridge.releaseCleared();
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/post-clear-pick"),
        );
        expect(await onDisk(pair)).not.toContain("/pre-clear-pick");
        expect(preferences.appliedClearCount()).toBe(1);
      } finally {
        stop();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each(["draft close", "window detach"])(
    "releases live staging when the last sibling placement leaves through %s",
    async (placementChange) => {
      const pair = await shared.bootMainOnA();
      const window = await openOnMain(pair, "ending-draft", ready);
      pair.main.openWindow("retained-copy");
      const windows = new PerWindowState(null);
      pair.main.attachSavedLandingWindows(windows, null);
      const draftId = "finished";
      try {
        for (const windowId of ["ending-draft", "retained-copy"]) {
          await windows.update(windowId, {
            landingDraftEdits: [
              {
                kind: "create",
                clearRevision: 0,
                draft: {
                  id: draftId,
                  namedHostId: LANDING.hostId,
                  content: { type: "doc" },
                  selection: null,
                  lastTouchedAt: 0,
                  settings: null,
                  workspace: null,
                  closed: false,
                },
              },
            ],
          });
        }
        stage(window, landingDraft(draftId), "/ending-pick");
        stage(window, SIBLING, "/unrelated-pick");
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/ending-pick"),
        );

        await windows.update("ending-draft", {
          landingDraftEdits: [
            { kind: "remove", draftId, ownershipEpoch: null },
          ],
        });
        expect(await onDisk(pair)).toContain("/ending-pick");
        if (placementChange === "draft close") {
          await windows.update("retained-copy", {
            landingDraftEdits: [
              {
                kind: "set",
                draftId,
                ownershipEpoch: null,
                clearRevision: 0,
                fields: { closed: true },
              },
            ],
          });
        } else {
          pair.main.closeWindow("retained-copy");
        }
        await vi.waitFor(async () => {
          const saved = await onDisk(pair);
          expect(saved).not.toContain("/ending-pick");
          expect(saved).toContain("/unrelated-pick");
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "evicts the same slots at the cap in the window and on disk",
    async () => {
      const pair = await shared.bootMainOnA();
      const window = await openOnMain(pair, "at-cap", ready);
      try {
        const slots = WORKTREE_INTENT_STAGING_CAP + 1;
        for (let index = 0; index < slots; index += 1) {
          stage(window, landingDraft(`cap-${index}`), `/cap-${index}`);
        }
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain(`"/cap-${slots - 1}"`);
        });
        const disk = slotsOf(await onDisk(pair));
        const view = Object.keys(
          window.opened.staging.useWorktreeIntentStagingStore.getState()
            .intentByKey,
        ).sort();
        expect(disk).toHaveLength(WORKTREE_INTENT_STAGING_CAP);
        expect(view).toEqual(disk);
        expect(shown(window, landingDraft("cap-0"))).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a sibling's branch staged while this window's primary restamp is on its way",
    async () => {
      const pair = await shared.bootMainOnA();
      const second = await openOnMain(pair, "restamp-w2", ready);
      const first = await openOnMain(pair, "restamp-w1", ready);
      try {
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(LANDING, {
            entries: [worktree("/alpha", true), worktree("/beta", false)],
          });
        await vi.waitFor(() => {
          expect(shown(second, LANDING)).toContain("/beta");
        });
        const transit = holdSends(first.bridge);
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .restampPrimary(LANDING, "/beta");
        second.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .stageBranchName(LANDING, "/alpha", "sibling-branch");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("sibling-branch");
        });
        transit.release();

        const alpha = worktree("/alpha", false);
        const expected: WorktreeIntent = {
          entries: [
            { ...alpha, branch: { ...alpha.branch, name: "sibling-branch" } },
            worktree("/beta", true),
          ],
        };
        await vi.waitFor(() => {
          expect(
            first.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
          expect(
            second.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
        });
        const reopened = await openOnMain(pair, "restamp-reopen", ready);
        await vi.waitFor(() => {
          expect(
            reopened.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
