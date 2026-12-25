import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmAppUpdateInstall,
  requestAppUpdateInstall,
} from "@/lib/app-update/request-app-update-install";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
  DesktopCompatRecoveryPlan,
} from "@/lib/windows/types";
import type { UnsyncedEditsEntry } from "@/stores/epics/open-epic/session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { holdTypedOpening } from "@/components/layout/bridges/__tests__/window-reload-test-support";
import { clearOpeningSends } from "@/stores/sandboxes/opening-send-store";

const SNAPSHOT: DesktopAppUpdateSnapshot = {
  sequence: 0,
  status: "idle",
  currentVersion: "1.0.0",
  allowPrerelease: false,
  latestVersion: null,
  latestCompatibilityEpoch: null,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: null,
  lastCheckIntent: null,
};

class FakeBridge implements DesktopAppUpdatesBridge {
  readonly installUpdate = vi.fn(() => Promise.resolve(SNAPSHOT));
  getSnapshot(): Promise<DesktopAppUpdateSnapshot> {
    return Promise.resolve(SNAPSHOT);
  }
  checkForUpdates(
    _intent: DesktopAppUpdateCheckIntent,
  ): Promise<DesktopAppUpdateSnapshot> {
    return Promise.resolve(SNAPSHOT);
  }
  setAllowPrerelease(_allow: boolean): Promise<DesktopAppUpdateChannelChange> {
    return Promise.resolve({ outcome: "changed", snapshot: SNAPSHOT });
  }
  resolveCompatRecovery(): Promise<DesktopCompatRecoveryPlan> {
    return Promise.resolve({
      route: "manual",
      rcCandidateVersion: null,
      stagedVersion: null,
    });
  }
  downloadUpdate(): Promise<DesktopAppUpdateSnapshot> {
    return Promise.resolve(SNAPSHOT);
  }
  onChange(): { dispose(): void } {
    return { dispose: () => undefined };
  }
}

interface CrossWindowReport {
  readonly epics: ReadonlyArray<UnsyncedEditsEntry>;
}

interface WindowWithLifecycle {
  runnerHost?: {
    appLifecycle?: {
      unsyncableWorkAcrossWindows(): Promise<CrossWindowReport>;
    };
  };
}

function entry(epicId: string): UnsyncedEditsEntry {
  return {
    epicId,
    title: `Epic ${epicId}`,
    queueSize: 1,
    isDirty: true,
    unsyncable: true,
  };
}

function mainAnswers(report: CrossWindowReport): () => number {
  const read = vi.fn(() => Promise.resolve(report));
  (window as WindowWithLifecycle).runnerHost = {
    appLifecycle: { unsyncableWorkAcrossWindows: read },
  };
  return () => read.mock.calls.length;
}

beforeEach(() => {
  useDesktopDialogStore.getState().close();
});

afterEach(() => {
  delete (window as WindowWithLifecycle).runnerHost;
  clearOpeningSends();
});

describe("requestAppUpdateInstall and confirmAppUpdateInstall", () => {
  it("prompts once for genuine unsyncable rows reported across windows", async () => {
    const bridge = new FakeBridge();
    const checks = mainAnswers({ epics: [entry("a")] });

    await requestAppUpdateInstall(bridge);

    expect(checks()).toBe(1);
    expect(bridge.installUpdate).not.toHaveBeenCalled();
    const state = useDesktopDialogStore.getState();
    expect(state.activeDialog).toBe("update-unsynced-confirm");
    expect(state.updateUnsyncedEpics.map((epic) => epic.epicId)).toEqual(["a"]);
  });

  it("installs immediately when no unsyncable rows exist", async () => {
    const bridge = new FakeBridge();
    mainAnswers({ epics: [] });

    await requestAppUpdateInstall(bridge);

    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
    expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
  });

  it.each([
    { shell: "has no cross-window check", rejects: false },
    { shell: "has a cross-window check that rejects", rejects: true },
  ])(
    "asks about text typed in this window's opening when the shell $shell",
    async ({ rejects }) => {
      if (rejects)
        (window as WindowWithLifecycle).runnerHost = {
          appLifecycle: {
            unsyncableWorkAcrossWindows: () =>
              Promise.reject(new Error("main did not answer")),
          },
        };
      holdTypedOpening();
      const bridge = new FakeBridge();

      await requestAppUpdateInstall(bridge);

      expect(bridge.installUpdate).not.toHaveBeenCalled();
      const state = useDesktopDialogStore.getState();
      expect(state.activeDialog).toBe("update-unsynced-confirm");
      expect(state.updateUnsyncedEpics).toEqual([
        {
          epicId: "epic-opening",
          title: "next",
          queueSize: 0,
          isDirty: true,
          unsyncable: true,
        },
      ]);
    },
  );

  it("confirmAppUpdateInstall closes the dialog and installs directly without re-polling", () => {
    const bridge = new FakeBridge();
    const checks = mainAnswers({ epics: [entry("a"), entry("b")] });
    useDesktopDialogStore
      .getState()
      .openUpdateUnsyncedConfirm({ epics: [entry("a")] });

    confirmAppUpdateInstall(bridge);

    expect(checks()).toBe(0);
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
    expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
  });
});
