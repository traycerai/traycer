import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";

// This tab's id, which a duplicated tab makes the original give up.
const tab = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    id: "tab-1",
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    rotate: (id: string) => {
      state.id = id;
      for (const listener of listeners) listener();
    },
  };
  return state;
});
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => tab.id,
  subscribeBrowserTabId: tab.subscribe,
}));

// The account's host lists: unanswered until a test answers them.
const lists = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    options: null as HostOptions | null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    answer: (options: HostOptions) => {
      state.options = options;
      for (const listener of listeners) listener();
    },
  };
  return state;
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { useSyncExternalStore } = await import("react");
  const fixtures =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const unanswered = fixtures.hostOptionsFixture({
    hosts: [],
    listsResolved: false,
    isLoading: true,
  });
  return {
    useHostOptions: () =>
      useSyncExternalStore(lists.subscribe, () => lists.options ?? unanswered),
  };
});

const ALICE_ID = "user-alice";
const BOB_ID = "user-bob";
const ALICE_TEAM: EnvironmentPick = {
  kind: "team",
  environmentId: "env-alice-team",
};
const LAPTOP = { hostId: "host-laptop", name: "Laptop" };

interface SavedRecordFixture {
  readonly pick: EnvironmentPick | null;
  readonly host: {
    readonly environment: string;
    readonly hostId: string;
    readonly name: string;
  } | null;
}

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

/** What `windowId` saved for `userId`, as the storage holds it. */
function savedFor(userId: string, windowId: string): unknown {
  const raw = window.localStorage.getItem(
    settingsEnvironmentPickKey(userId, windowId),
  );
  return raw === null ? null : JSON.parse(raw);
}

/** What this tab saved for `userId` before the reload. */
function saveBeforeReload(userId: string, record: SavedRecordFixture): void {
  window.localStorage.setItem(
    settingsEnvironmentPickKey(userId, tab.id),
    JSON.stringify({ state: record, version: 1 }),
  );
}

function answerLists(hostIds: readonly string[]): void {
  act(() => {
    lists.answer(
      hostOptionsFixture({
        hosts: hostIds.map((hostId) =>
          hostScopeOptionFixture({ hostId, name: hostId }),
        ),
      }),
    );
  });
}

function shownInPersonal(): unknown {
  return useSettingsHostScopeStore.getState().hostByEnvironment.personal;
}

function mountBridge(): void {
  render(<SettingsEnvironmentPickPersistLifecycleBridge />);
}

function resetState(): void {
  window.localStorage.clear();
  tab.id = "tab-1";
  lists.options = null;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
}

beforeEach(resetState);

afterEach(() => {
  cleanup();
  resetState();
});

describe("<SettingsEnvironmentPickPersistLifecycleBridge />", () => {
  it("restores this window's pick for the signed-in account after a reload, as its newest act", () => {
    saveBeforeReload(ALICE_ID, { pick: ALICE_TEAM, host: null });
    const earlierFollow = useSettingsEnvironmentPickStore
      .getState()
      .startFollow();
    mountBridge();

    signIn(ALICE_ID);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(earlierFollow, PERSONAL_PICK);
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
  });

  it("saves the person's pick and the computer chosen inside it for this window and account", () => {
    mountBridge();
    signIn(ALICE_ID);

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
      useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, LAPTOP);
    });

    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: {
        pick: PERSONAL_PICK,
        host: { environment: "personal", ...LAPTOP },
      },
    });
    expect(savedFor(BOB_ID, "tab-1")).toBeNull();
  });

  it("shows the saved computer again once the account's host lists list it", () => {
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);
    expect(shownInPersonal()).toBeUndefined();

    answerLists(["host-other", LAPTOP.hostId]);

    expect(shownInPersonal()).toEqual(LAPTOP);
  });

  it("drops a saved computer the account's host lists answer without", () => {
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);

    answerLists(["host-other"]);

    expect(shownInPersonal()).toBeUndefined();
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: { host: null },
    });
  });

  it("does not show the saved computer once the person has picked since the restore", () => {
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });

    answerLists([LAPTOP.hostId]);

    expect(shownInPersonal()).toBeUndefined();
  });

  it("never applies one account's pick or computer under another", () => {
    saveBeforeReload(ALICE_ID, {
      pick: ALICE_TEAM,
      host: { environment: "team:env-alice-team", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);

    signIn(BOB_ID);
    answerLists([LAPTOP.hostId]);

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment[
        "team:env-alice-team"
      ],
    ).toBeUndefined();
  });

  it("forgets the pick on sign-out", () => {
    saveBeforeReload(ALICE_ID, { pick: ALICE_TEAM, host: null });
    mountBridge();
    signIn(ALICE_ID);

    signOut();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(savedFor(ALICE_ID, "tab-1")).toBeNull();
  });

  it("keeps saving under the new id of a tab whose duplicate took its old one", () => {
    mountBridge();
    signIn(ALICE_ID);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(ALICE_TEAM);
    });

    act(() => {
      tab.rotate("tab-2");
    });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });

    expect(savedFor(ALICE_ID, "tab-2")).toMatchObject({
      state: { pick: PERSONAL_PICK },
    });
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: { pick: ALICE_TEAM },
    });
  });
});
