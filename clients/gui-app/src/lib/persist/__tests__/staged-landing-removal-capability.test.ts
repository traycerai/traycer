import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DraftImageStore } from "../../../../../desktop/src/electron-main/draft-images/draft-image-store";
import { systemDesktopStateClock } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  captureDesktopStagedLandingRemovalCapability,
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "../undelivered-sends-port";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "./undelivered-sends-test-main";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  resetUndeliveredSendsForTests();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("staged landing source-removal capability", () => {
  it("is held until main has installed source removal, and only while it stays installed", async () => {
    const session = new DesktopStateTestAuthSession();
    const main = await DesktopStateTestMain.createWithSession(session);
    cleanups.push(async () => {
      await main.quit();
      await rm(main.directory, { recursive: true, force: true });
    });
    main.setSignedIn("user-a", "user-a@example.com");
    const clock = new ManualSendsClock();
    // The window state is built without following the accounts yet.
    const ledger = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
      [main.service, main.directory, clock, session],
      () => () => undefined,
    );
    cleanups.push(() => ledger.close());
    const images = new DraftImageStore({
      directory: join(main.directory, "draft-images"),
      logger: { info: () => undefined, warn: () => undefined },
      ledger: main.service,
      clock: systemDesktopStateClock,
    });
    cleanups.push(() => images.dispose());
    await images.load();
    // Loading starts the clear-cutoff write; cleanup can remove its directory before it settles.
    await images.clearCompleted();
    const sends = await UndeliveredSendsTestMain.attach({
      service: main.service,
      folder: main.directory,
      clock,
      fs: nodeUndeliveredSendsFs,
    });
    cleanups.push(() => sends.close());

    // A window whose bridge has no pending-return operation.
    installDesktopUndeliveredSends(sends.bridgeFor("window-1"));
    expect(captureDesktopStagedLandingRemovalCapability()).toBeNull();

    sends.attachPendingLandingReturn(main.admissions, ledger.windows, images);
    resetUndeliveredSendsForTests();
    const bridge = sends.bridgeFor("window-1");
    if (bridge.finishLandingReturn === undefined)
      throw new Error("missing pending return IPC");
    installDesktopUndeliveredSends(bridge);
    expect(
      bridge.finishLandingReturn({ kind: "source-removal-capability" }),
    ).toBe("held");
    expect(captureDesktopStagedLandingRemovalCapability()).toBeNull();

    const stopFollowing = ledger.windows.followAccounts(main.admissions);
    expect(
      bridge.finishLandingReturn({ kind: "source-removal-capability" }),
    ).toBe("source-removal-v1");
    const capability = captureDesktopStagedLandingRemovalCapability();
    expect(capability?.()).toBe(true);

    stopFollowing();
    expect(
      bridge.finishLandingReturn({ kind: "source-removal-capability" }),
    ).toBe("held");
    expect(captureDesktopStagedLandingRemovalCapability()).toBeNull();
  });
});
