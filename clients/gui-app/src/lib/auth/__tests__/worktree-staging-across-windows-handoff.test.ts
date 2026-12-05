/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import * as shared from "./main-owns-retirement.fixture";

import {
  DISPATCH_SLOT,
  local,
  shown,
  onDisk,
  openOnMain,
  ready,
  holdNotices,
  openStagingSend,
  closeWindows,
  bootOnAAlone,
} from "./worktree-staging-across-windows.fixture";

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  it(
    "settles a hand-back main refused, so a later release leaves the sibling's pick",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "hand-back-w2", ready);
      const first = await openOnMain(pair, "hand-back-w1", ready);
      const chat = await openStagingSend(DISPATCH_SLOT.ownerId, false);
      const handedBack: WorktreeIntent = { entries: [local("/handed-back")] };
      const siblings: WorktreeIntent = { entries: [local("/sibling-pick")] };
      try {
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(DISPATCH_SLOT, handedBack);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/handed-back");
        });
        const sent = chat.trySend();
        if (sent === null) throw new Error("expected the chat to send");
        expect(sent.worktreeIntent).toEqual(handedBack);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).not.toContain("/handed-back");
          expect(shown(second, DISPATCH_SLOT)).toBe("null");
        });

        const notices = holdNotices(first.bridge);
        second.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(DISPATCH_SLOT, siblings);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/sibling-pick");
        });
        const before =
          first.opened.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT);
        chat.reject(sent.clientActionId);
        // The hand-back shows at once, and main's refusal moves the slot on.
        await vi.waitFor(() => {
          expect(
            first.opened.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT),
          ).toBeGreaterThanOrEqual(before + 2);
        });
        notices.release();
        chat.release(sent.clientActionId);

        await vi.waitFor(() => {
          expect(
            first.opened.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
          ).toEqual(siblings);
        });
        const disk = await onDisk(pair);
        expect(disk).toContain("/sibling-pick");
        expect(disk).not.toContain("/handed-back");
        const reopened = await openOnMain(pair, "hand-back-reopen", ready);
        await vi.waitFor(() => {
          expect(
            reopened.opened.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
          ).toEqual(siblings);
        });
      } finally {
        chat.dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
