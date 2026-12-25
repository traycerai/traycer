import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useKeptRunSettings } from "@/hooks/composer/use-kept-run-settings";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";

const EPIC = "task";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: "work",
};
const OTHER_SETTINGS: ChatRunSettings = { ...SETTINGS, model: "opus" };
/** From before settings were kept per computer. */
const OLD_TASK_SETTINGS: ChatRunSettings = { ...SETTINGS, model: "haiku" };

interface Box {
  readonly epicId: string | null;
  readonly hostId: string;
}

/** A New bot box that keeps what it starts from, as the callers do. */
function mountBox(initial: Box) {
  return renderHook(
    (box: Box) => {
      const { settings, keep } = useKeptRunSettings(box.epicId, box.hostId);
      keep(settings);
      return settings;
    },
    { initialProps: initial },
  );
}

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  });
}

function keepOldTaskRecord(): void {
  useComposerRunSettingsStore.setState({
    legacyEpicRunSettingsByEpicId: {
      [EPIC]: { settings: OLD_TASK_SETTINGS, updatedAt: 1 },
    },
  });
}

beforeEach(() => {
  useComposerRunSettingsStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", profile: null });
});

describe("the agent a New bot box keeps", () => {
  it("is dropped when another account signs in, and does not come back", () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings("first", SETTINGS, 1);
    signIn("alice");
    const box = mountBox({ epicId: null, hostId: "first" });
    box.rerender({ epicId: null, hostId: "blank" });
    expect(box.result.current).toEqual(SETTINGS);

    signIn("bob");
    expect(box.result.current).toBeNull();

    signIn("alice");
    expect(box.result.current).toBeNull();
  });

  it("starts from the task's old record, not what its computer ran in other tasks", () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings("first", SETTINGS, 1);
    keepOldTaskRecord();
    const box = mountBox({ epicId: EPIC, hostId: "first" });
    expect(box.result.current).toEqual(OLD_TASK_SETTINGS);

    box.rerender({ epicId: EPIC, hostId: "first" });

    expect(box.result.current).toEqual(OLD_TASK_SETTINGS);
  });

  it("gives way to the next computer's own settings, not the task's old record", () => {
    const store = useComposerRunSettingsStore.getState();
    store.setEpicRunSettings(EPIC, "first", SETTINGS, 1);
    store.setGlobalRunSettings("second", OTHER_SETTINGS, 2);
    keepOldTaskRecord();
    const box = mountBox({ epicId: EPIC, hostId: "first" });
    expect(box.result.current).toEqual(SETTINGS);

    box.rerender({ epicId: EPIC, hostId: "second" });

    expect(box.result.current).toEqual(OTHER_SETTINGS);
  });
});
