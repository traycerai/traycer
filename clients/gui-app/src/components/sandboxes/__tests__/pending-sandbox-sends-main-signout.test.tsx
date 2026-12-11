import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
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
    const cleanupHold: main.WriteHold = { left: 0, held: 0, release: null };
    const pair = await main.bootPair(
      "account-a-token",
      main.ACCOUNT_A,
      main.PROFILE_A,
      { realWatcher: false, serviceFs: main.holdingFs(cleanupHold) },
    );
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
    const { EpicSessionLifecycleBridge } =
      await import("@/providers/auth-lifecycle-bridge");
    const { usePendingSandboxSendStore } =
      await import("@/stores/sandboxes/pending-sandbox-send-store");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { sandboxSummaryFixture } =
      await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
    const { readStagedSandbox, useStagedSandboxStore } =
      await import("@/stores/composer/staged-sandbox-store");
    const { pendingSendSurfaceKey } =
      await import("@/stores/sandboxes/pending-sandbox-send-store");
    const { persistKey, recordMapStorageKey, STORE_KEYS } =
      await import("@/lib/persist/keys");
    const { pendingSend } =
      await import("@/lib/sandboxes/__tests__/pending-send-fixtures");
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
        landing,
        windows,
        liveWindows: () => liveWindows,
      },
    );
    let signOut: Promise<boolean> | null = null;

    try {
      fixture.userSignedIn();
      const authLifecycle = render(
        <EpicSessionLifecycleBridge>{null}</EpicSessionLifecycleBridge>,
      );
      fixture.seed({
        ...fixture.SEEDED,
        send: {
          text: "private waiting message",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "private waiting message" }],
              },
            ],
          },
        },
      });
      const send = usePendingSandboxSendStore.getState().sends[fixture.SEND_ID];
      const deliveredId = "delivered-send";
      const delivered = pendingSend({
        id: deliveredId,
        text: "already delivered message",
        delivery: {
          chatId: "delivered-chat",
          hostId: fixture.SANDBOX_HOST,
          sandboxId: fixture.SANDBOX_ID,
          readySeconds: 1,
        },
      });
      usePendingSandboxSendStore.getState().add(delivered);
      const stage = readStagedSandbox(fixture.SURFACE);
      if (stage === null)
        throw new Error("seed did not create its pending sandbox stage");
      expect(send.text).toBe("private waiting message");
      const pendingKey = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        fixture.SEND_ID,
      );
      const deliveredKey = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        deliveredId,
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
      expect(sendsMain.read(deliveredKey)).toBe(JSON.stringify(delivered));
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

      cleanupHold.left = 1;
      signOut = pair.first.service.signOut();
      await vi.waitFor(() => expect(cleanupHold.held).toBe(1));
      expect(pair.main.service.sharedAccountRecordsReady()).toBe(false);
      await vi.waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[deliveredId],
        ).toBeUndefined();
        expect(
          usePendingSandboxSendStore.getState().sends[fixture.SEND_ID]?.text,
        ).toBe("private waiting message");
      });
      expect(sendsMain.read(deliveredKey)).toBe("null");
      expect(sendsMain.read(pendingKey)).toBe(JSON.stringify(send));
      expect(sendsMain.read(stageKey)).toBe(JSON.stringify(stage));
      main.releaseHold(cleanupHold);
      await expect(signOut).resolves.toBe(true);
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
      const bSendId = "b-control-send";
      const bSurface = pendingSendSurfaceKey(bSendId);
      usePendingSandboxSendStore.getState().add(
        pendingSend({
          id: bSendId,
          userId: main.ACCOUNT_B.id,
          text: "B-owned control message",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "B-owned control message" }],
              },
            ],
          },
        }),
      );
      const stagedSends = useStagedSandboxStore.getState();
      stagedSends.stage(bSurface, fixture.NEW_TARGET);
      stagedSends.begin(bSurface, false, Date.now() - 24_000, false);
      stagedSends.report(bSurface, {
        ownerId: null,
        sendTaken: true,
        step: "delivering",
        stepAt: Date.now(),
        createdSandboxId: fixture.SANDBOX_ID,
        createdHostId: fixture.SANDBOX_HOST,
        phase: "handoff",
      });
      expect(useAuthStore.getState().profile?.userId).toBe(main.ACCOUNT_B.id);
      expect(
        usePendingSandboxSendStore.getState().sends[fixture.SEND_ID]?.text,
      ).toBe("private waiting message");
      const bView = fixture.mount();
      expect(screen.queryByText("private waiting message")).toBeNull();
      await fixture.waitForCreateChats(1);
      expect(fixture.createChatCalls()).toHaveLength(1);
      expect(
        JSON.stringify(fixture.createChatCalls()[0]?.input.initialMessage),
      ).toContain("B-owned control message");
      expect(
        JSON.stringify(fixture.createChatCalls()[0]?.input.initialMessage),
      ).not.toContain("private waiting message");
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
      await fixture.waitForCreateChats(2);
      expect(screen.getByText("private waiting message")).toBeDefined();
      expect(
        JSON.stringify(fixture.createChatCalls()[1]?.input.initialMessage),
      ).toContain("private waiting message");
      await fixture.resolvePendingCreate(create);
      expect(fixture.createChatCalls()).toHaveLength(2);
      authLifecycle.unmount();
    } finally {
      if (cleanupHold.release !== null) main.releaseHold(cleanupHold);
      await signOut?.catch(() => undefined);
      stopAccountRetirement();
      stopRetirement();
      resetUndeliveredSendsForTests();
      landing.dispose();
      await sendsMain.close();
    }
  });
});
