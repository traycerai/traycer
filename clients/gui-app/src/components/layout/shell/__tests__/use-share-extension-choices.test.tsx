import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { IShareExtensionHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { useShareExtensionChoices } from "@/components/layout/shell/use-share-extension-choices";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

type Choices = Parameters<IShareExtensionHost["setChoices"]>[0];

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
    expect(published).toEqual([
      { userId: "user-me", tracyEnabled: true, accountContext: personal },
      { userId: "user-me", tracyEnabled: false, accountContext: personal },
      { userId: "user-me", tracyEnabled: false, accountContext: team },
      { userId: "user-other", tracyEnabled: false, accountContext: team },
    ]);
  });
});
