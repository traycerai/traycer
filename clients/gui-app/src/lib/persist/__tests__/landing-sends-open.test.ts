import { expect, it, onTestFinished, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import { DesktopStateStore } from "../../../../../desktop/src/electron-main/windows/desktop-state-store";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import { DesktopStateTestAuthSession } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  installDesktopLandingSends,
  desktopLandingDraftPresentation,
  useLandingSendStamps,
} from "../landing-sends-port";

it.each(["combined", "lost", "snapshot only", "held"])(
  "opens delivery state before hydration with a %s retirement reply",
  async (mode) => {
    const main = await LandingSendsTestMain.start(null);
    onTestFinished(() => main.remove());
    const first = main.openWindow("writer").landingSends;
    const draftId = "previous-draft";
    first.call({
      kind: "retire-draft",
      draftId,
      clearRevision: 0,
      hostDeleted: false,
      deleteTarget: { accountId: "person", hostId: "host" },
    });
    const reader = main.openWindow("reader").landingSends;
    const call = reader.call.bind(reader);
    const calls = vi.spyOn(reader, "call");
    if (mode === "snapshot only" || mode === "held")
      calls.mockImplementationOnce((request) => {
        const answer = call(request);
        if (answer.kind !== "retirement-view")
          throw new Error("expected snapshot");
        if (mode === "held") return { ...answer, deliveries: null };
        return { kind: answer.kind, snapshot: answer.snapshot };
      });
    if (mode === "lost") main.loseNextReply("reader", "retirement-view");
    installDesktopLandingSends(reader);
    expect(desktopLandingDraftPresentation(draftId, undefined)).toBe(
      mode === "lost" ? "unavailable" : "retired",
    );
    if (mode === "held")
      expect(useLandingSendStamps.getState().view).toBeNull();
    else
      expect(useLandingSendStamps.getState().view?.deliveries).toContainEqual(
        expect.objectContaining({ draftId }),
      );
    expect(calls.mock.calls.map(([request]) => request.kind)).toEqual(
      mode === "lost" || mode === "snapshot only"
        ? ["retirement-view", "list"]
        : ["retirement-view"],
    );
  },
);

class ListenerCountingSession extends DesktopStateTestAuthSession {
  private readonly changeListeners = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();

  override on(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void {
    this.changeListeners.add(listener);
    super.on(event, listener);
  }

  override off(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void {
    this.changeListeners.delete(listener);
    super.off(event, listener);
  }

  activeListeners(): number {
    return this.changeListeners.size;
  }
}

/** Counts the `onChange` and `removeOnClear` subscriptions still standing on `service`. */
function trackServiceSubscriptions(service: DesktopStateService): () => number {
  let active = 0;
  const counted = (stop: () => void): (() => void) => {
    active += 1;
    let live = true;
    return () => {
      if (live) {
        live = false;
        active -= 1;
      }
      stop();
    };
  };
  const onChange = service.onChange.bind(service);
  const removeOnClear = service.removeOnClear.bind(service);
  const onChangeSpy = vi
    .spyOn(service, "onChange")
    .mockImplementation((listener) => counted(onChange(listener)));
  const removeOnClearSpy = vi
    .spyOn(service, "removeOnClear")
    .mockImplementation((names) => counted(removeOnClear(names)));
  onTestFinished(() => {
    onChangeSpy.mockRestore();
    removeOnClearSpy.mockRestore();
  });
  return () => active;
}

it("stops what an attach subscribed when binding its windows throws", async () => {
  const folder = await mkdtemp(
    join(tmpdir(), "traycer-landing-attach-rollback-"),
  );
  const clock = new ManualSendsClock();
  const service = new DesktopStateService({
    directory: folder,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  });
  onTestFinished(async () => {
    await service.flush();
    await rm(folder, { recursive: true, force: true });
  });
  await service.load();
  const session = new ListenerCountingSession();
  const activeServiceSubscriptions = trackServiceSubscriptions(service);
  const bindError = new Error("bindWindows failed");

  await expect(
    LandingSendsTestMain.attachWithDraftAccountAndWindows(
      [service, folder, clock, session],
      () => {
        throw bindError;
      },
    ),
  ).rejects.toBe(bindError);
  expect(activeServiceSubscriptions()).toBe(0);
  expect(session.activeListeners()).toBe(0);
  await service.clear({ requestId: "clear-after-failed-attach" });
  await service.flush();
  session.set({
    status: "signed-in",
    token: "test-token",
    profile: {
      userId: "account-a",
      userName: "account-a display",
      email: "account-a@example.com",
    },
    credentialVersion: 0,
  });
  expect(existsSync(join(folder, "landing-sends.json"))).toBe(false);

  const flushError = new Error("flush failed");
  const flushSpy = vi
    .spyOn(DesktopStateStore.prototype, "flush")
    .mockImplementationOnce(async function (this: DesktopStateStore) {
      // The one-shot stand-in is spent, so this call reaches the real flush.
      await DesktopStateStore.prototype.flush.call(this);
      throw flushError;
    });
  let caught: unknown = null;
  try {
    await LandingSendsTestMain.attachWithDraftAccountAndWindows(
      [service, folder, clock, session],
      () => {
        throw bindError;
      },
    );
  } catch (error) {
    caught = error;
  } finally {
    flushSpy.mockRestore();
  }
  if (!(caught instanceof AggregateError))
    throw new Error("expected AggregateError");
  expect(caught.errors).toEqual([bindError, flushError]);
  expect(activeServiceSubscriptions()).toBe(0);
  expect(session.activeListeners()).toBe(0);
});
