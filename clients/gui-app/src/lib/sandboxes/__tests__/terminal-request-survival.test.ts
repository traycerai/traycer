import { renderHook, act } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  tabSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { harness, PERSONAL_NEW } from "./staged-sandbox-run-harness";

const START_NOW = 1_000_000;

const LOST: SandboxCreateFetchResult = {
  kind: "network-error",
  detail: "reply lost",
};

function signIn(): void {
  const previous = useAuthStore.getState();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "A" },
  });
  onTestFinished(() => {
    useAuthStore.setState({
      status: previous.status,
      profile: previous.profile,
      contextMetadata: previous.contextMetadata,
    });
  });
}

function installLocks(): void {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
}

describe("a terminal create key that must outlive other writers", () => {
  it("keeps a draft terminal's key when another window saves its older copy of the draft", async () => {
    const draftId = "draft-two-windows";
    const surfaceKey = composerSurfaceKey("two-windows");
    const target = { ...PERSONAL_NEW, name: "two-windows" };
    signIn();
    installLocks();
    const previousDrafts = useLandingDraftStore.getState();
    previousDrafts.createDraftWithId(draftId, null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: previousDrafts.drafts,
        activeDraftId: previousDrafts.activeDraftId,
      });
    });
    const draftsKey = persistKey(STORE_KEYS.landingDraft);
    // What window B holds when window A presses.
    const storage = useLandingDraftStore.persist.getOptions().storage;
    if (!storage) throw new Error("the draft store has no storage");
    const staleCopy = await storage.getItem(draftsKey);
    if (staleCopy === null) throw new Error("the draft was not saved");

    const answer = Promise.withResolvers<SandboxCreateFetchResult>();
    onTestFinished(() => {
      answer.resolve(LOST);
    });
    const first = harness(
      { createSandbox: () => answer.promise },
      true,
      START_NOW,
    );
    useStagedSandboxStore.getState().stage(surfaceKey, target);
    useStagedSandboxStore.getState().report(surfaceKey, {
      openTerminal: true,
      ownerId: draftId,
    });
    const pressed = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      { ...first.deps, userId: "user-a" },
    );
    await vi.waitFor(() => expect(first.auth.requests).toHaveLength(1));
    const key = first.auth.requests[0].clientRequestId;
    if (!key) throw new Error("expected a terminal create key");

    // Window B's ordinary save of its whole draft list, older than the press.
    await storage.setItem(draftsKey, staleCopy);

    answer.resolve(LOST);
    await pressed;
    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    await useLandingDraftStore.persist.rehydrate();
    const composer = renderHook(() =>
      useLandingReturnedSandbox(surfaceKey, draftId, true),
    );
    onTestFinished(() => {
      composer.unmount();
    });
    // Nothing restored means the person picks again.
    if (readStagedSandbox(surfaceKey) === null)
      useStagedSandboxStore.getState().stage(surfaceKey, target);
    const second = harness({ createSandbox: () => LOST }, true, START_NOW);
    await act(async () => {
      useStagedSandboxStore.getState().report(surfaceKey, {
        openTerminal: true,
        ownerId: draftId,
      });
      await runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        { ...second.deps, userId: "user-a" },
      );
    });

    expect(
      second.auth.requests.map((request) => request.clientRequestId),
    ).toEqual([key]);
  });

  it("sends the create again when Retry follows a save that storage dropped", async () => {
    const taskId = "task-dropped-save";
    const tabKey = tabSurfaceKey("new-terminal", "tab-dropped-save");
    const target = { ...PERSONAL_NEW, name: "dropped-save" };
    signIn();
    installLocks();
    const { auth, deps } = harness(
      { createSandbox: () => LOST },
      true,
      START_NOW,
    );
    const saved: string[] = [];
    let dropped = false;
    const writeLocal = localStorage.setItem.bind(localStorage);
    const writeSession = sessionStorage.setItem.bind(sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ): void {
        const pressKey = readStagedSandbox(tabKey)?.clientRequestId;
        if (
          this === localStorage &&
          key.includes("staged-sandbox-sends") &&
          pressKey &&
          value.includes(pressKey)
        ) {
          saved.push(key);
          // Storage silently loses the first save of the press's key.
          if (!dropped) {
            dropped = true;
            return;
          }
        }
        if (this === localStorage) writeLocal(key, value);
        else writeSession(key, value);
      });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const press = (): Promise<void> => {
      useStagedSandboxStore.getState().report(tabKey, { sendTaken: true });
      return runStagedSandbox(
        tabKey,
        false,
        { taskId, resume: false },
        { ...deps, userId: "user-a" },
      );
    };
    useStagedSandboxStore.getState().stage(tabKey, target);
    await press();
    const putsAfterFirst = saved.length;
    expect(dropped).toBe(true);
    expect(auth.requests).toEqual([]);

    await press();

    expect(saved.length).toBeGreaterThan(putsAfterFirst);
    const retriedKey = readStagedSandbox(tabKey)?.clientRequestId;
    expect(retriedKey).toBeTruthy();
    expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
      retriedKey,
    ]);
  });
});
