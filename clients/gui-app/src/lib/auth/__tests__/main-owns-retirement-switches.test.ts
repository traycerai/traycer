import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { EMAIL_BUCKETED_ACCOUNT_KEYS } from "@/lib/persist/routed-preference-keys";

describe("main owns retirement: switch and cleanup", () => {
  shared.setupMainRetirementSuite();

  it(
    "5. a throwing removeItem cannot keep sign-out from publishing",
    async () => {
      const desktop = await shared.throwingSignOut(true);
      const web = await shared.throwingSignOut(false);
      expect(desktop.status).toBe("signed-out");
      expect(desktop.credentialPresent).toBe(false);
      expect(web.status).toBe("signed-out");
      expect(web.credentialPresent).toBe(false);
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6. retiring B after a file-backed switch clears B's bucket and keeps A's",
    async () => {
      const pair = await shared.bootOnA();
      const keyA = shared.stage("user-1", "staged-a");
      const keyB = shared.stage("user-2", "staged-b");
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        await shared.beginSignIn(pair.second, pair.host, "account-b-token");
        await vi.waitFor(async () => {
          expect(await shared.credentialsUser(pair.file.environment)).toBe(
            "user-2",
          );
        });
        await pair.file.store.deleteIfAccount("user-2", undefined);
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });

        expect(localStorage.getItem(keyA)).toBe("staged-a");
        expect(localStorage.getItem(keyB)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountAbsent(pair.main, "user-2")).toBe(true);
        expect(shared.browserPrincipal(pair.session)).toBeNull();
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6b. deleting unadmitted B clears all five B records and leaves A live",
    async () => {
      const pair = await shared.bootOnA();
      const keyA = shared.stage("user-1", "staged-a");
      const keyB = shared.stage("user-2", "staged-b");
      const legacyEmailStaging = shared.stage(
        shared.ACCOUNT_B.email,
        "legacy-b-staging",
      );
      const legacyEmailB = `${EMAIL_BUCKETED_ACCOUNT_KEYS[0]}:${shared.ACCOUNT_B.email}`;
      localStorage.setItem(legacyEmailB, "legacy-b-settings");
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      pair.file.gate.open = false;
      try {
        await pair.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          shared.ACCOUNT_B,
        );
        await pair.file.store.deleteIfAccount("user-2", undefined);
        await pair.main.flush();

        expect(pair.session.get().profile?.userId).toBe("user-1");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(shared.windowFace(pair.first).userId).toBe("user-1");
        expect(shared.windowFace(pair.second).userId).toBe("user-1");
        expect(localStorage.getItem(keyA)).toBe("staged-a");
        expect(localStorage.getItem(legacyEmailStaging)).toBeNull();
        expect(localStorage.getItem(legacyEmailB)).toBeNull();
        expect(localStorage.getItem(keyB)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountAbsent(pair.main, "user-2")).toBe(true);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "7. a user-mismatch rotate during a CLI switch keeps A and adopts B",
    async () => {
      const watcher = await shared.switchByWatcher();
      const rotated = await shared.switchByRotate();
      expect(rotated.windowStatus).toBe("signed-in");
      expect(rotated.windowUserId).toBe("user-2");
      expect(rotated.principal).toBe("user-2");
      expect(rotated.tray).toBe("user-2");
      expect(rotated.fileUserId).toBe("user-2");
      expect(rotated.accountA).toBe(true);
      expect(rotated.stagingA).toBe("staged-a");
      expect(watcher.windowUserId).toBe(rotated.windowUserId);
      expect(watcher.accountA).toBe(rotated.accountA);
      expect(watcher.principal).toBe(rotated.principal);
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "7b. a later A-to-B-to-A switch keeps staging written after A was retired",
    async () => {
      const pair = await shared.bootOnA();
      const keyA = shared.stage("user-1", "old-a-staging");
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        await pair.file.store.deleteIfAccount("user-1", undefined);
        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(shared.windowFace(pair.first).status).toBe("signed-out");
          expect(shared.windowFace(pair.second).status).toBe("signed-out");
          expect(await shared.accountAbsent(pair.main, "user-1")).toBe(true);
          expect(localStorage.getItem(keyA)).toBeNull();
        });
        await shared.signInAs(pair.first, pair.host, "account-a2-token");
        shared.stageMounted(pair.first, "/new-a-staging");
        await vi.waitFor(async () => {
          expect(await shared.stagedOnDisk(pair.main, "user-1")).toContain(
            "/new-a-staging",
          );
        });
        await shared.signInAs(pair.second, pair.host, "account-b-token");
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-b-token");
          expect(shared.browserPrincipal(pair.session)).toBe("user-2");
          expect(shared.windowFace(pair.first).userId).toBe("user-2");
          expect(shared.windowFace(pair.second).userId).toBe("user-2");
          expect(pair.first.service.getCurrentSessionSnapshot()).toMatchObject({
            status: "signed-in",
            token: "account-b-token",
          });
          expect(pair.second.service.getCurrentSessionSnapshot()).toMatchObject(
            {
              status: "signed-in",
              token: "account-b-token",
            },
          );
        });
        await shared.signInAs(pair.first, pair.host, "account-a3-token");
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-a3-token");
          expect(shared.browserPrincipal(pair.session)).toBe("user-1");
          expect(shared.windowFace(pair.first).userId).toBe("user-1");
          expect(shared.windowFace(pair.second).userId).toBe("user-1");
          expect(pair.first.service.getCurrentSessionSnapshot()).toMatchObject({
            status: "signed-in",
            token: "account-a3-token",
          });
          expect(pair.second.service.getCurrentSessionSnapshot()).toMatchObject(
            {
              status: "signed-in",
              token: "account-a3-token",
            },
          );
        });

        expect(await shared.presentRoutes(pair.main, "user-1")).toEqual([
          shared.STAGING,
        ]);
        expect(shared.windowFace(pair.first).userId).toBe("user-1");
        expect(shared.windowFace(pair.second).userId).toBe("user-1");
        expect(await shared.stagedOnDisk(pair.main, "user-1")).toContain(
          "/new-a-staging",
        );
        await vi.waitFor(() => {
          expect(JSON.stringify(shared.mountedStaging(pair.first))).toContain(
            "/new-a-staging",
          );
        });
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
