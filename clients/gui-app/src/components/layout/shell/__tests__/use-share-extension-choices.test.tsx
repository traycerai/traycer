import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { IShareExtensionHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { useShareExtensionChoices } from "@/components/layout/shell/use-share-extension-choices";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

type Choices = Parameters<IShareExtensionHost["setChoices"]>[0];

const LAST_HERE: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "last-used-here",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const LAST_ANYWHERE: ChatRunSettings = { ...LAST_HERE, model: "last-used" };
const LAST_WITH_TRACY: ChatRunSettings = {
  ...LAST_HERE,
  model: "last-used-with-tracy",
};

function renderChoices(): Choices[] {
  const published: Choices[] = [];
  const runnerHost = createFakeRunnerHost({
    shareExtension: {
      setChoices: (choices) => {
        published.push(choices);
        return Promise.resolve();
      },
      messagedTracy: () => Promise.resolve(),
    },
  });
  renderHook(() => useShareExtensionChoices(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <RunnerHostProvider runnerHost={runnerHost}>
        {props.children}
      </RunnerHostProvider>
    ),
  });
  return published;
}

function signInAs(userId: string): void {
  useAuthStore.setState({
    contextMetadata: { userId, username: userId },
  });
}

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useComposerRunSettingsStore.setState(
    useComposerRunSettingsStore.getInitialState(),
    true,
  );
  useAccountContextStore.setState(
    useAccountContextStore.getInitialState(),
    true,
  );
});

describe("useShareExtensionChoices", () => {
  it("publishes nothing while signed out", () => {
    const published = renderChoices();

    act(() => {
      useSettingsStore.setState({ tracyEnabled: true });
    });

    expect(published).toEqual([]);
  });

  it("publishes the signed-in person's choices, and again on each change", () => {
    signInAs("user-me");
    useSettingsStore.setState({ tracyEnabled: true });
    const published = renderChoices();

    act(() => {
      useSettingsStore.setState({ tracyEnabled: false });
    });
    act(() =>
      useAccountContextStore
        .getState()
        .setAccountContext({ type: "TEAM", teamId: "team-1" }),
    );
    act(() => signInAs("user-other"));

    const personal = { type: "PERSONAL" };
    const team = { type: "TEAM", teamId: "team-1" };
    const tracySettings = { byHostId: {}, other: null };
    expect(published).toEqual([
      {
        userId: "user-me",
        tracyEnabled: true,
        accountContext: personal,
        tracySettings,
      },
      {
        userId: "user-me",
        tracyEnabled: false,
        accountContext: personal,
        tracySettings,
      },
      {
        userId: "user-me",
        tracyEnabled: false,
        accountContext: team,
        tracySettings,
      },
      {
        userId: "user-other",
        tracyEnabled: false,
        accountContext: team,
        tracySettings,
      },
    ]);
  });

  it("publishes the settings last used on each computer, and for any other", () => {
    signInAs("user-me");
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { "host-1": LAST_HERE },
      legacyGlobalLastRunSettings: LAST_ANYWHERE,
    });

    const published = renderChoices();

    expect(published.at(-1)?.tracySettings).toEqual({
      byHostId: { "host-1": LAST_HERE },
      other: LAST_ANYWHERE,
    });
  });

  it("prefers what Tracy was last sent with on a computer over its general settings", () => {
    signInAs("user-me");
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: {
        "host-1": LAST_HERE,
        "host-2": LAST_HERE,
      },
    });
    const { setEpicRunSettings } = useComposerRunSettingsStore.getState();
    setEpicRunSettings(
      assistantTaskIdFor("user-me"),
      "host-1",
      LAST_WITH_TRACY,
      1,
    );
    setEpicRunSettings("another-task", "host-2", LAST_WITH_TRACY, 1);

    const published = renderChoices();

    expect(published.at(-1)?.tracySettings.byHostId).toEqual({
      "host-1": LAST_WITH_TRACY,
      "host-2": LAST_HERE,
    });
  });

  it("offers the default model for any other computer when none was used", () => {
    signInAs("user-me");
    const published = renderChoices();

    act(() => {
      useSettingsStore.setState({
        defaultSelection: {
          ...useSettingsStore.getState().defaultSelection,
          harnessId: "codex",
          modelSlug: "gpt-5.4",
        },
      });
    });

    expect(published.at(-1)?.tracySettings.other).toMatchObject({
      harnessId: "codex",
      model: "gpt-5.4",
    });
  });
});
