/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";

import {
  ACCOUNT,
  LANDING,
  SIBLING,
  NEW_CONVERSATION,
  landingDraft,
  stage,
  shown,
  onDisk,
  openOnMain,
  ready,
  releaseHeldLoad,
  closeWindows,
} from "./worktree-staging-across-windows.fixture";

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  it(
    "keeps a pick made before the account's records arrive, and a reopen shows it",
    async () => {
      const pair = await shared.bootMainOnA();
      const early = await openOnMain(pair, "before-install", (bridge) => {
        bridge.holdNextLoad = true;
      });
      try {
        await early.bridge.waitForHeldLoadCount(1);
        stage(early, LANDING, "/before-install");
        expect(shown(early, LANDING)).toContain("/before-install");
        releaseHeldLoad(early.bridge);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/before-install");
        });
        expect(shown(early, LANDING)).toContain("/before-install");
        const reopened = await openOnMain(pair, "after-install", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, LANDING)).toContain("/before-install");
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "drops a pick made before the records arrive when the window signs out first",
    async () => {
      const pair = await shared.bootMainOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const early = await openOnMain(pair, "held-sign-out", (bridge) => {
        bridge.holdNextLoad = true;
      });
      try {
        await early.bridge.waitForHeldLoadCount(1);
        stage(early, LANDING, "/held-at-sign-out");
        pair.file.gate.open = false;
        await early.opened.service.signOut();
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        releaseHeldLoad(early.bridge);
        await shared.signInAs(early.opened, pair.host, "account-a2-token");
        await vi.waitFor(() => {
          expect(shared.windowFace(early.opened).userId).toBe(ACCOUNT);
        });
        expect(shown(early, LANDING)).toBe("null");
        expect(await onDisk(pair)).not.toContain("/held-at-sign-out");
        const reopened = await openOnMain(pair, "held-sign-out-reopen", ready);
        expect(shown(reopened, LANDING)).toBe("null");
      } finally {
        dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "narrates a release of a pick a signed-out window keeps on this device",
    async () => {
      const pair = await shared.bootMainOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const window = await openOnMain(pair, "signed-out-release", ready);
      try {
        await window.opened.service.signOut();
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        stage(window, LANDING, "/signed-out-pick");
        expect(shown(window, LANDING)).toContain("/signed-out-pick");
        const narrated: string[] = [];
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .releaseRepointedLandingDraft(LANDING, "host-next", () =>
            narrated.push("released"),
          );
        await vi.waitFor(() => {
          expect(narrated).toEqual(["released"]);
        });
        expect(shown(window, LANDING)).toBe("null");
      } finally {
        dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "saves a pick made while B's records are on their way into B's record only",
    async () => {
      const pair = await shared.bootMainOnA();
      const window = await openOnMain(pair, "gap-edit", ready);
      try {
        stage(window, SIBLING, "/a-settled");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/a-settled");
        });
        window.bridge.holdNextLoad = true;
        await shared.signInAs(window.opened, pair.host, "account-b-token");
        await window.bridge.waitForHeldLoadCount(1);
        stage(window, LANDING, "/gap-for-b");
        releaseHeldLoad(window.bridge);
        await vi.waitFor(async () => {
          expect(
            await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id),
          ).toContain("/gap-for-b");
        });
        expect(await onDisk(pair)).not.toContain("/gap-for-b");
        expect(shown(window, SIBLING)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a transient pick through a sibling's write and drops it on a switch to B",
    async () => {
      const pair = await shared.bootMainOnA();
      const second = await openOnMain(pair, "transient-w2", ready);
      const first = await openOnMain(pair, "transient-w1", ready);
      try {
        stage(first, NEW_CONVERSATION, "/transient-a");
        stage(second, SIBLING, "/sibling-write");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toContain("/sibling-write");
        });
        expect(shown(first, NEW_CONVERSATION)).toContain("/transient-a");
        expect(await onDisk(pair)).not.toContain("/transient-a");

        await shared.signInAs(first.opened, pair.host, "account-b-token");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toBe("null");
        });
        expect(shown(first, NEW_CONVERSATION)).toBe("null");
        await shared.signInAs(first.opened, pair.host, "account-a2-token");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toContain("/sibling-write");
        });
        expect(shown(first, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "moves a pick out of the record into a transient slot: the record drops it and the window keeps it",
    async () => {
      const pair = await shared.bootMainOnA();
      const second = await openOnMain(pair, "move-out-w2", ready);
      const first = await openOnMain(pair, "move-out-w1", ready);
      try {
        stage(first, LANDING, "/moved-out");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/moved-out");
        });
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .migrateKeyForAllHosts(LANDING, NEW_CONVERSATION);
        expect(shown(first, NEW_CONVERSATION)).toContain("/moved-out");
        expect(shown(first, LANDING)).toBe("null");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).not.toContain("/moved-out");
          expect(shown(second, LANDING)).toBe("null");
        });
        expect(shown(first, NEW_CONVERSATION)).toContain("/moved-out");
        expect(shown(second, NEW_CONVERSATION)).toBe("null");
        const reopened = await openOnMain(pair, "move-out-reopen", ready);
        expect(shown(reopened, LANDING)).toBe("null");
        expect(shown(reopened, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "moves a transient pick into the record: the record gains it and a reopen shows it",
    async () => {
      const pair = await shared.bootMainOnA();
      const window = await openOnMain(pair, "move-in", ready);
      const destination = landingDraft("moved-in");
      try {
        stage(window, NEW_CONVERSATION, "/moved-in");
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .migrateKeyForAllHosts(NEW_CONVERSATION, destination);
        expect(shown(window, destination)).toContain("/moved-in");
        expect(shown(window, NEW_CONVERSATION)).toBe("null");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/moved-in");
        });
        expect(shown(window, destination)).toContain("/moved-in");
        const reopened = await openOnMain(pair, "move-in-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, destination)).toContain("/moved-in");
        });
        expect(shown(reopened, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
