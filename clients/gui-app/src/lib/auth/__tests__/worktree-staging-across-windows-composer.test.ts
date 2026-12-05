/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";

import {
  LANDING,
  SIBLING,
  DISPATCH_SLOT,
  stage,
  shown,
  onDisk,
  openOnMain,
  ready,
  holdSends,
  openStagingSend,
  closeWindows,
  bootOnAAlone,
} from "./worktree-staging-across-windows.fixture";

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  it(
    "shows and sends a pick still on its way to main while a sibling's record arrives, and a reopen holds both",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "staging-w2", ready);
      const first = await openOnMain(pair, "staging-w1", ready);
      const chat = await openStagingSend(DISPATCH_SLOT.ownerId, true);
      try {
        const transit = holdSends(first.bridge);
        stage(first, LANDING, "/w1-landing");
        stage(first, DISPATCH_SLOT, "/w1-chat");
        stage(second, SIBLING, "/w2-pick");
        // Main applied the sibling's write ahead of this window's.
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/w2-pick");
        });
        expect(shown(first, LANDING)).toContain("/w1-landing");
        const sent = chat.clickSend();
        expect(JSON.stringify(sent?.worktreeIntent)).toContain("/w1-chat");

        transit.release();
        await vi.waitFor(async () => {
          const disk = await onDisk(pair);
          expect(disk).toContain("/w1-landing");
          expect(disk).toContain("/w2-pick");
          expect(disk).not.toContain("/w1-chat");
        });
        await vi.waitFor(() => {
          for (const window of [first, second]) {
            expect(shown(window, LANDING)).toContain("/w1-landing");
            expect(shown(window, SIBLING)).toContain("/w2-pick");
            expect(shown(window, DISPATCH_SLOT)).toBe("null");
          }
        });
        const reopened = await openOnMain(pair, "staging-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, LANDING)).toContain("/w1-landing");
        });
        expect(shown(reopened, SIBLING)).toContain("/w2-pick");
        expect(shown(reopened, DISPATCH_SLOT)).toBe("null");
      } finally {
        chat.dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
