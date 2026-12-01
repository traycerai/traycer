import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { browserTabId } from "@/lib/browser-tab-identity";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";

const ALICE_ID = "user-alice";
const BOB_ID = "user-bob";
const ALICE_TEAM: EnvironmentPick = {
  kind: "team",
  environmentId: "env-alice-team",
};

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  });
}

function signOut(): void {
  act(() => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });
}

/** What this window saved for `userId`, as the storage holds it. */
function savedFor(userId: string): unknown {
  const raw = window.localStorage.getItem(
    settingsEnvironmentPickKey(userId, browserTabId()),
  );
  return raw === null ? null : JSON.parse(raw);
}

/** A pick this window saved for `userId` before the reload. */
function saveBeforeReload(userId: string, pick: EnvironmentPick): void {
  window.localStorage.setItem(
    settingsEnvironmentPickKey(userId, browserTabId()),
    JSON.stringify({ state: { pick }, version: 1 }),
  );
}

function mountBridge(): void {
  render(<SettingsEnvironmentPickPersistLifecycleBridge />);
}

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("<SettingsEnvironmentPickPersistLifecycleBridge />", () => {
  it("restores this window's pick for the signed-in account after a reload, as its newest act", () => {
    saveBeforeReload(ALICE_ID, ALICE_TEAM);
    const earlierFollow = useSettingsEnvironmentPickStore
      .getState()
      .startFollow();
    mountBridge();

    signIn(ALICE_ID);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(earlierFollow, { kind: "personal" });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
  });

  it("saves the person's pick for this window and account", () => {
    mountBridge();
    signIn(ALICE_ID);

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(ALICE_TEAM);
    });

    expect(savedFor(ALICE_ID)).toMatchObject({ state: { pick: ALICE_TEAM } });
    expect(savedFor(BOB_ID)).toBeNull();
  });

  it("never applies one account's pick under another", () => {
    saveBeforeReload(ALICE_ID, ALICE_TEAM);
    mountBridge();
    signIn(ALICE_ID);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);

    signIn(BOB_ID);

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });

  it("forgets the pick on sign-out", () => {
    saveBeforeReload(ALICE_ID, ALICE_TEAM);
    mountBridge();
    signIn(ALICE_ID);

    signOut();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(savedFor(ALICE_ID)).toBeNull();
  });
});
