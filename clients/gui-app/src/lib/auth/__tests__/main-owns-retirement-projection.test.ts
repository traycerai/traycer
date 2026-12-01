import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { worktreeIntentStagingKey } from "@/lib/persist";

describe("main owns retirement: cross-window projection", () => {
  shared.setupMainRetirementSuite();

  it(
    "5. a late B validation cannot replace C after the file adopts C",
    async () => {
      const observed = await shared.lateBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "5c. a rotate-first B reconciliation cannot replace C",
    async () => {
      const observed = await shared.rotateFirstBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "5b. a failed B validation keeps A signed in and retries the stored B pair",
    async () => {
      const observed = await shared.failedBValidationRetriesFromStore();
      expect(observed.firstUserId).toBe("user-2");
      expect(observed.secondUserId).toBe("user-2");
      expect(observed.sessionToken).toBe("account-b-token");
      expect(observed.fileUserId).toBe("user-2");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6. a late window adopts main's committed session after its local read fails",
    async () => {
      const pair = await shared.lateJoinerReadsMainSessionAfterEio();
      expect(shared.windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(shared.windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(pair.session.get().token).toBe("account-a-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6b. a held main get cannot replace a newer auth-session change",
    async () => {
      const pair = await shared.lateHeldBridgeGetCannotOverwriteNewerSession();
      expect(shared.windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(shared.windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(pair.session.get().token).toBe("account-b-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4c. each outside removal retires the current A or B session",
    async () => {
      for (const next of [
        { token: "account-a2-token", accountId: "user-1" },
        { token: "account-b-token", accountId: "user-2" },
      ]) {
        const pair = await shared.bootPair(
          "account-a-token",
          shared.ACCOUNT_A,
          shared.PROFILE_A,
          { realWatcher: true },
        );
        const dispose = shared.registerDesktopStateRemovalIpc(pair);
        pair.file.gate.open = false;
        try {
          await shared.removeOutside(pair);
          await shared.signInAs(pair.first, pair.host, next.token);
          await vi.waitFor(async () => {
            expect(await shared.credentialsUser(pair.file.environment)).toBe(
              next.accountId,
            );
          });
          shared.stage(next.accountId, "staged-before-outside-delete");
          await shared.removeOutside(pair);

          expect(pair.session.get().status).toBe("signed-out");
          expect(shared.browserPrincipal(pair.session)).toBeNull();
          expect(
            await shared.credentialsUser(pair.file.environment),
          ).toBeNull();
          expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
          expect(await shared.accountPresent(pair.main, "user-2")).toBe(
            next.accountId === "user-1",
          );
          expect(
            localStorage.getItem(worktreeIntentStagingKey(next.accountId)),
          ).toBeNull();
        } finally {
          dispose();
        }
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
