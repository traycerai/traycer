import { describe, expect, it } from "vitest";
import * as shared from "./main-owns-retirement.fixture";

describe("main owns retirement: recovery interleavings", () => {
  shared.setupMainRetirementSuite();

  it(
    "9. the late window's sign-out ends the offline A session",
    async () => {
      const ended = await shared.lateWindowSignsOutOfflineA();
      expect(ended.sessionStatus).toBe("signed-out");
      expect(ended.profileUserId).toBeNull();
      expect(ended.recordsA).toBe(false);
      expect(ended.fileUserId).toBeNull();
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "12. a CLI switch has one outcome whether the watcher or the rotate is noticed first",
    async () => {
      const watcher = await shared.switchByWatcher();
      const rotated = await shared.switchByRotate();
      expect(rotated).toEqual(watcher);
      expect(rotated.accountA).toBe(true);
      expect(rotated.stagingA).toBe("staged-a");
      expect(rotated.principal).toBe("user-2");
      expect(rotated.fileUserId).toBe("user-2");
      expect(rotated.windowStatus).toBe("signed-in");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "A3b. an A credential replacement then explicit sign-out retires A through main",
    async () => {
      const ended = await shared.rotatedBearerSignOut();
      expect(ended.status).toBe("signed-out");
      expect(ended.fileUserId).toBeNull();
      expect(ended.recordsA).toBe(false);
      expect(ended.windowStatus).toBe("signed-out");
      expect(ended.principal).toBeNull();
    },
    shared.TEST_TIMEOUT_MS,
  );
});
