import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  progressTargetFromPendingMove,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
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
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: tab.subscribe,
}));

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
      signedOutCause: null,
      namedRetirementAccountId: null,
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
    });
  });
}

/** A sign-out that names the signed-in account, so it retires it. */
function signOut(): void {
  act(() => {
    useAuthStore.getState().setSignedOut();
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

function shownInPersonal(): unknown {
  return useSettingsHostScopeStore.getState().hostByEnvironment.personal;
}

function mountBridge(): void {
  render(<SettingsEnvironmentPickPersistLifecycleBridge />);
}

function resetState(): void {
  window.localStorage.clear();
  tab.id = "tab-1";
  useAuthStore.getState().setSignedOutUnclassified();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    pendingMoves: [],
    moveActs: new Map(),
  });
  useSettingsHostScopeStore.getState().reset();
}

beforeEach(resetState);

afterEach(() => {
  cleanup();
  resetState();
});

describe("<SettingsEnvironmentPickPersistLifecycleBridge />", () => {
  const move = {
    hostId: LAPTOP.hostId,
    hostName: LAPTOP.name,
    acceptanceId: "11111111-1111-4111-8111-111111111111",
    direction: "team_to_team" as const,
    sourceEnvironmentId: "env-alice-team",
    destinationKind: "team" as const,
    targetEnvironmentId: "team-b",
    commitGeneration: 5,
  };

  it("ignores an older reply on the same computer and retires pending navigation across account re-entry", () => {
    mountBridge();
    signIn(ALICE_ID);
    const picks = useSettingsEnvironmentPickStore.getState();
    const newer = {
      ...move,
      acceptanceId: "22222222-2222-4222-8222-222222222222",
      targetEnvironmentId: "team-c",
    };
    act(() => {
      picks.setPick(ALICE_TEAM);
      const first = picks.startMove(move.hostId);
      const second = picks.startMove(move.hostId);
      picks.waitForMove({ act: second, userId: ALICE_ID, move: newer });
      picks.waitForMove({ act: first, userId: ALICE_ID, move });
    });
    expect(savedFor(ALICE_ID, tab.id)).toEqual({
      version: 1,
      state: { pick: ALICE_TEAM, host: null, waitingForMove: newer },
    });
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(1);
    signIn(BOB_ID);
    expect(useSettingsEnvironmentPickStore.getState().pendingMoves).toEqual([]);
    signIn(ALICE_ID);
    expect(
      useSettingsEnvironmentPickStore.getState().moveActs.has(move.hostId),
    ).toBe(false);
    expect(savedFor(ALICE_ID, tab.id)).toEqual({
      version: 1,
      state: { pick: ALICE_TEAM, host: null },
    });
  });

  it("a later choice of the same row cancels a saved follow, including after delayed sign-in", () => {
    mountBridge();
    signIn(ALICE_ID);
    const picks = useSettingsEnvironmentPickStore.getState();
    act(() => {
      picks.setPick(ALICE_TEAM);
      picks.waitForMove({
        act: picks.startMove(move.hostId),
        userId: ALICE_ID,
        move,
      });
    });
    cleanup();
    useAuthStore.getState().setSignedOutUnclassified();
    mountBridge();
    signIn(ALICE_ID);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move,
    ).toEqual(move);
    act(() => picks.setPick(ALICE_TEAM));
    expect(savedFor(ALICE_ID, tab.id)).toEqual({
      version: 1,
      state: { pick: ALICE_TEAM, host: null, cloudReconciliations: [move] },
    });
    signIn(BOB_ID);
    expect(useSettingsEnvironmentPickStore.getState().pendingMoves).toEqual([]);
    expect(savedFor(ALICE_ID, tab.id)).toEqual({
      version: 1,
      state: { pick: ALICE_TEAM, host: null },
    });
  });

  it("restores the plan identity after a failed sign-in without assuming the move committed", () => {
    const planId = "33333333-3333-4333-8333-333333333333";
    mountBridge();
    signIn(ALICE_ID);
    const picks = useSettingsEnvironmentPickStore.getState();
    act(() => {
      picks.setPick(ALICE_TEAM);
      picks.waitForMove({
        act: picks.startMove(move.hostId),
        userId: ALICE_ID,
        move,
        executing: true,
        progressTarget: {
          hostId: move.hostId,
          hostName: move.hostName,
          acceptanceId: move.acceptanceId,
          planId,
          commitKnown: false,
          destinationLabel: "Team B",
        },
        onLocal: vi.fn(),
      });
      useAuthStore.getState().setSignedOutUnclassified();
    });
    signIn(ALICE_ID);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(1);
    expect(savedFor(ALICE_ID, tab.id)).toEqual({
      version: 1,
      state: {
        pick: ALICE_TEAM,
        host: null,
        waitingForMove: { ...move, planId },
      },
    });
    cleanup();
    useSettingsEnvironmentPickStore.setState({ pendingMoves: [] });
    mountBridge();
    const restored = useSettingsEnvironmentPickStore.getState().pendingMoves[0];
    expect(restored.move).toEqual({ ...move, planId });
    expect(progressTargetFromPendingMove(restored)).toMatchObject({
      acceptanceId: move.acceptanceId,
      planId,
      commitKnown: false,
    });
    expect(restored.executing).toBeUndefined();
    expect(restored.onLocal).toBeUndefined();
  });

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

  it("restores the exact Personal sibling and its own host selection", () => {
    const pick = { kind: "personal", environmentId: "env-other" } as const;
    const host = { environment: "personal:env-other", ...LAPTOP };
    saveBeforeReload(ALICE_ID, { pick, host });
    mountBridge();
    signIn(ALICE_ID);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment[host.environment],
    ).toMatchObject(LAPTOP);
    act(() => useSettingsHostScopeStore.getState().selectHost(pick, LAPTOP));
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: { pick, host },
    });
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

  it("chooses the saved computer at once, before the account's host lists answer", () => {
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    });
    mountBridge();

    signIn(ALICE_ID);

    expect(shownInPersonal()).toEqual(LAPTOP);
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: { host: { environment: "personal", ...LAPTOP } },
    });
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

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment[
        "team:env-alice-team"
      ],
    ).toBeUndefined();
  });

  it("shows and saves nothing of one account under the next, from the first render after a switch", () => {
    interface Seen {
      readonly userId: string | null;
      readonly pick: EnvironmentPick | null;
      readonly host: unknown;
    }
    const seen: Seen[] = [];
    const now = (): Seen => ({
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      pick: useSettingsEnvironmentPickStore.getState().pick,
      host: shownInPersonal(),
    });
    function Observer(): null {
      const userId = useAuthStore(
        (state) => state.contextMetadata?.userId ?? null,
      );
      const pick = useSettingsEnvironmentPickStore((state) => state.pick);
      const host = useSettingsHostScopeStore(
        (state) => state.hostByEnvironment.personal,
      );
      seen.push({ userId, pick, host });
      useLayoutEffect(() => {
        seen.push(now());
      });
      return null;
    }
    render(
      <EpicSessionLifecycleBridge>
        <SettingsEnvironmentPickPersistLifecycleBridge />
        <Observer />
      </EpicSessionLifecycleBridge>,
    );
    signIn(ALICE_ID);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
      useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, LAPTOP);
    });
    const bobRecord = settingsEnvironmentPickKey(BOB_ID, "tab-1");
    const bobWrites: string[] = [];
    const setItem = Storage.prototype.setItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key === bobRecord) bobWrites.push(value);
      setItem(key, value);
    });
    seen.length = 0;

    signIn(BOB_ID);

    expect(
      seen.filter(
        (entry) =>
          entry.userId === BOB_ID &&
          (entry.pick !== null || entry.host !== undefined),
      ),
    ).toEqual([]);
    expect(bobWrites.filter((value) => value.includes(LAPTOP.hostId))).toEqual(
      [],
    );
  });

  it("restores each account's own computer across switches both ways, in memory and in storage", () => {
    const DESKTOP = { hostId: "host-desktop", name: "Desktop" };
    const aliceRecord = {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    };
    const bobRecord = {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...DESKTOP },
    };
    const first = { hostId: "first-host", name: "First" };
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...first },
    });
    saveBeforeReload(BOB_ID, bobRecord);
    render(
      <EpicSessionLifecycleBridge>
        <SettingsEnvironmentPickPersistLifecycleBridge />
      </EpicSessionLifecycleBridge>,
    );

    signIn(ALICE_ID);
    expect(shownInPersonal()).toEqual(first);
    act(() =>
      useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, LAPTOP),
    );
    signIn(BOB_ID);
    expect(shownInPersonal()).toEqual(DESKTOP);
    expect(savedFor(BOB_ID, "tab-1")).toMatchObject({ state: bobRecord });
    signIn(ALICE_ID);
    expect(shownInPersonal()).toEqual(LAPTOP);
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({ state: aliceRecord });
  });

  it("keeps the pick through a failed sign-in attempt that re-admits the same account", () => {
    saveBeforeReload(ALICE_ID, {
      pick: ALICE_TEAM,
      host: { environment: "team:env-alice-team", ...LAPTOP },
    });
    mountBridge();
    const alice = { userId: ALICE_ID, username: ALICE_ID };
    act(() => {
      useAuthStore.setState({
        status: "unverified",
        signedOutCause: null,
        contextMetadata: alice,
      });
    });

    act(() => {
      useAuthStore.setState({ status: "signing-in", signedOutCause: null });
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        signedOutCause: "attempt-failed",
        contextMetadata: null,
      });
    });
    act(() => {
      useAuthStore.setState({
        status: "unverified",
        signedOutCause: null,
        contextMetadata: alice,
      });
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({
      state: {
        pick: ALICE_TEAM,
        host: { environment: "team:env-alice-team", ...LAPTOP },
      },
    });
  });

  it("clears the pick and the computer when a held failed attempt is then retired, before the next account signs in", () => {
    saveBeforeReload(ALICE_ID, {
      pick: PERSONAL_PICK,
      host: { environment: "personal", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);
    act(() => {
      useAuthStore.setState({ status: "signing-in", signedOutCause: null });
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        signedOutCause: "attempt-failed",
        contextMetadata: null,
      });
    });

    act(() => {
      useAuthStore.getState().noteNamedRetirement(ALICE_ID);
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(shownInPersonal()).toBeUndefined();
    signIn(BOB_ID);

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(shownInPersonal()).toBeUndefined();
    expect(savedFor(ALICE_ID, "tab-1")).toBeNull();
  });

  it("keeps the pick and its saved record through a sign-out shown before its account is named, when the account comes back", () => {
    const record = {
      pick: ALICE_TEAM,
      host: { environment: "team:env-alice-team", ...LAPTOP },
    };
    saveBeforeReload(ALICE_ID, record);
    mountBridge();
    signIn(ALICE_ID);

    act(() => {
      useAuthStore.getState().setCommittedSignOutDisplay();
    });
    signIn(ALICE_ID);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(ALICE_TEAM);
    expect(savedFor(ALICE_ID, "tab-1")).toMatchObject({ state: record });
  });

  it("forgets the pick and the computer chosen inside it on sign-out", () => {
    saveBeforeReload(ALICE_ID, {
      pick: ALICE_TEAM,
      host: { environment: "team:env-alice-team", ...LAPTOP },
    });
    mountBridge();
    signIn(ALICE_ID);

    signOut();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({});
    expect(savedFor(ALICE_ID, "tab-1")).toBeNull();
  });

  it("saves under the new id of a tab whose duplicate took its old one, from the moment the id changes", () => {
    mountBridge();
    signIn(ALICE_ID);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(ALICE_TEAM);
    });

    act(() => {
      tab.rotate("tab-2");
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
