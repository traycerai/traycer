import { describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import { join } from "node:path";
import { bindDesktopAccountRetirement } from "../../../../../desktop/src/electron-main/desktop-state/desktop-account-retirement";
import { LandingSendStore } from "../../../../../desktop/src/electron-main/desktop-state/landing-send-store";
import { DesktopStateStore } from "../../../../../desktop/src/electron-main/windows/desktop-state-store";
import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  UndeliveredSendsTestMain,
  ManualSendsClock,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import * as main from "@/lib/auth/__tests__/main-owns-retirement.fixture";

describe("pending sandbox sends across registered account sign-out", () => {
  main.setupMainRetirementSuite();

  it("keeps A's waiting message private from B and restores it for A", async () => {
    const pair = await main.bootOnA();
    const stopRetirement = main.registerDesktopStateRemovalIpc(pair);
    const clock = new ManualSendsClock();
    const sendsMain = await UndeliveredSendsTestMain.attach({
      service: pair.main.service,
      folder: pair.main.directory,
      clock,
      fs: nodeUndeliveredSendsFs,
    });
    const {
      installDesktopUndeliveredSends,
      resetUndeliveredSendsForTests,
      writeUndeliveredSends,
    } = await import("@/lib/persist/undelivered-sends-port");
    installDesktopUndeliveredSends(sendsMain.bridgeFor("driver-window"));
    const fixture = await import("./pending-sandbox-send-fixture");
    const { usePendingSandboxSendStore } =
      await import("@/stores/sandboxes/pending-sandbox-send-store");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { sandboxSummaryFixture } =
      await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
    const { readStagedSandbox } =
      await import("@/stores/composer/staged-sandbox-store");
    const { persistKey, recordMapStorageKey, STORE_KEYS } =
      await import("@/lib/persist/keys");
    const logger = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const landing = new LandingSendStore({
      directory: pair.main.directory,
      fs: nodeUndeliveredSendsFs,
      clock,
      logger,
      ledger: pair.main.service,
    });
    landing.load();
    const windows = new DesktopStateStore({
      filePath: join(pair.main.directory, "desktop-windows.json"),
      logger,
    });
    await windows.load();
    const liveWindows = new PerWindowState(windows);
    const stopAccountRetirement = bindDesktopAccountRetirement(
      pair.main.service,
      pair.session,
      {
        undelivered: sendsMain.store,
        landing,
        windows,
        liveWindows: () => liveWindows,
      },
    );

    try {
      fixture.userSignedIn();
      fixture.seed({
        ...fixture.SEEDED,
        send: { text: "private waiting message" },
      });
      const send = usePendingSandboxSendStore.getState().sends[fixture.SEND_ID];
      const stage = readStagedSandbox(fixture.SURFACE);
      if (stage === null)
        throw new Error("seed did not create its pending sandbox stage");
      expect(send.text).toBe("private waiting message");
      const pendingKey = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        fixture.SEND_ID,
      );
      const stageKey = recordMapStorageKey(
        persistKey(STORE_KEYS.stagedSandboxSend),
        fixture.SURFACE,
      );
      const seeded = writeUndeliveredSends(
        [
          {
            kind: "put",
            key: pendingKey,
            value: JSON.stringify(send),
            expected: null,
          },
          {
            kind: "put",
            key: stageKey,
            value: JSON.stringify(stage),
            expected: null,
          },
        ],
        0,
      );
      expect(seeded.kind).toBe("written");
      expect(
        JSON.stringify(
          sendsMain.store.call(
            {
              kind: "list",
              name: "traycer-gui-app:pending-sandbox-sends",
            },
            { windowId: null },
          ).response,
        ),
      ).toContain("private waiting message");
      expect(
        JSON.stringify(
          sendsMain.store.call(
            {
              kind: "list",
              name: "traycer-gui-app:staged-sandbox-sends",
            },
            { windowId: null },
          ).response,
        ),
      ).toContain("send-1");

      await pair.first.service.signOut();
      await pair.main.service.flush();
      expect(sendsMain.read(pendingKey)).toBe(JSON.stringify(send));
      expect(sendsMain.read(stageKey)).toBe(JSON.stringify(stage));
      await main.signInAs(pair.first, pair.host, "account-b-token");
      act(() => {
        useAuthStore.getState().setSignedIn(
          {
            userId: main.ACCOUNT_B.id,
            userName: "V",
            email: main.ACCOUNT_B.email,
          },
          { userId: main.ACCOUNT_B.id, username: "V" },
          [],
        );
      });
      const sandbox = sandboxSummaryFixture({
        id: fixture.SANDBOX_ID,
        hostId: fixture.SANDBOX_HOST,
        state: "awake",
      });
      const sandboxReadAt = Date.now() + 120_000;
      fixture.answerSandboxRows([sandbox], sandboxReadAt);
      fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_READY);
      expect(useAuthStore.getState().profile?.userId).toBe(main.ACCOUNT_B.id);
      expect(
        usePendingSandboxSendStore.getState().sends[fixture.SEND_ID]?.text,
      ).toBe("private waiting message");
      const bView = fixture.mount();
      expect(screen.queryByText("private waiting message")).toBeNull();
      expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
      expect(fixture.createChatCalls()).toEqual([]);
      bView.unmount();

      await pair.first.service.signOut();
      await main.signInAs(pair.first, pair.host, "account-a-token");
      fixture.userSignedIn();
      expect(
        usePendingSandboxSendStore.getState().sends[fixture.SEND_ID]?.text,
      ).toBe("private waiting message");
      const create = fixture.deferred<CreateChatResponseV12>();
      fixture.mocks.createChatDeferred = create.promise;
      fixture.answerSandboxRows([sandbox], sandboxReadAt);
      fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_READY);
      fixture.mount();
      await fixture.waitForCreateChats(1);
      expect(screen.getByText("private waiting message")).toBeDefined();
      await fixture.resolvePendingCreate(create);
      expect(fixture.createChatCalls()).toHaveLength(1);
    } finally {
      stopAccountRetirement();
      stopRetirement();
      resetUndeliveredSendsForTests();
      landing.dispose();
      await sendsMain.close();
    }
  });
});
