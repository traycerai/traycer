import { expect, it } from "vitest";
import {
  COMPOSER_SURFACE,
  SwitchableFs,
  TARGET,
  USER,
  openWindow,
  start,
} from "@/lib/persist/__tests__/durable-undelivered-sends.fixture";

it.each(["unchanged", "picked and cleared"] as const)(
  "unwinds only its own retirement of a recovered Open when the source was %s",
  async (source) => {
    const main = await start(null, new SwitchableFs());
    const { staged, pending } = await openWindow(main, "w1");
    const stages = staged.useStagedSandboxStore;
    const store = stages.getState();
    staged.takeComposerStage(COMPOSER_SURFACE, TARGET, false, "settings-open");
    const id = store.begin(COMPOSER_SURFACE, false, 1_000, false);
    store.clearAll();
    await stages.persist.rehydrate();
    const saved = staged.savedComposerCreate(COMPOSER_SURFACE, null);
    if (!saved || !saved.openTerminal || id === null)
      throw new Error("Open did not persist its create");
    store.stage(COMPOSER_SURFACE, TARGET);
    const pick = staged.readStagedSandbox(COMPOSER_SURFACE);
    if (pick === null) throw new Error("Open was not recovered");
    expect(pick.clientRequestId).toBe(id);

    const key = pending.pendingSendSurfaceKey("handed");
    const transfer = staged.handOverStagedSandbox({
      fromSurfaceKey: COMPOSER_SURFACE,
      toSurfaceKey: key,
      userId: USER,
      stage: pick,
      current: () => staged.readStagedSandbox(COMPOSER_SURFACE) === pick,
      patch: {
        clientRequestId: id,
        ownerId: null,
        sendTaken: true,
        openTerminal: false,
      },
      restoreCurrent: () => true,
    });
    if (transfer === null) throw new Error("Open was not handed off");
    const unsubscribe = stages.subscribe(() => {
      if (source === "unchanged") return;
      unsubscribe();
      store.stage(COMPOSER_SURFACE, { ...TARGET, name: "another" });
      store.clear(COMPOSER_SURFACE);
    });
    try {
      transfer.complete();
    } finally {
      unsubscribe();
    }
    expect(staged.savedComposerCreate(COMPOSER_SURFACE, null)).toBeNull();
    if (source === "picked and cleared") {
      expect(transfer.canRestore()).toBe(false);
      expect(transfer.restore()).toBe(false);
      expect(staged.readStagedSandbox(COMPOSER_SURFACE)).toBeNull();
      expect(staged.readStagedSandbox(key)?.clientRequestId).toBe(id);
      return;
    }

    expect(transfer.canRestore()).toBe(true);
    expect(transfer.restore()).toBe(true);
    expect(staged.readStagedSandbox(COMPOSER_SURFACE)).toBe(pick);
    store.clearAll();
    await stages.persist.rehydrate();
    expect(staged.readStagedSandbox(key)).toBeNull();
    expect(staged.savedComposerCreate(COMPOSER_SURFACE, null)).toEqual(saved);
  },
);
