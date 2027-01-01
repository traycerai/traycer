/**
 * The host the Start page places a new task on while nothing is picked: the
 * one order for a new bot answers for the chip, for the reads and for the
 * create alike. A host that was picked is never replaced by it.
 */
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountFactsOverride,
  resetAccountFacts,
} from "@/hooks/host/__tests__/new-task-host-seams";
import { useAwayComputerNotice } from "@/hooks/composer/use-away-computer-notice";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import {
  accountFacts,
  computerOption,
  sandboxOption,
} from "@/lib/composer/__tests__/new-task-host-fixture";
import { readComposerHostIdSnapshot } from "@/lib/composer/composer-host-snapshot";
import { setWebApp } from "@/lib/mobile-app";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { markSuggestion } from "@/lib/sandboxes/sandbox-suggestions";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: () => () => {},
}));
vi.mock("@/hooks/host/use-open-connect-computer", () => ({
  useOpenConnectComputer: () => () => undefined,
}));
vi.mock("@/lib/bots-in-tasks/older-computer", () => ({
  useOlderTraycerHostIds: () => new Set<string>(),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () =>
    accountFactsOverride.current.localHostId ?? null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => ({
    getActiveHostId: () => hostId ?? "app-wide-mutable",
  }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newAccountFactsModule(await importOriginal()),
);
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);

const WINDOW_KEY = composerSurfaceKey("tab-test");
const DRAFT = "draft-1";
const MAC = "host-mac";
const SANDBOX = "host-sandbox";

function mountAccount(readyComputers: readonly string[]) {
  const authority = mountTestSelectionAuthority({
    hosts: readyComputers.map((hostId) => ({
      hostId,
      kind: "remote",
      teamOwned: false,
      route: "relay",
    })),
    accountId: ACCOUNT,
    readyComputers,
  });
  authority.publishRegistry(readyComputers);
  return authority;
}

function startPage(draftId: string | null) {
  return renderHook(() => useComposerPlacement(null, draftId));
}

const ACCOUNT = "user-me";

beforeEach(() => {
  useAuthStore.setState({
    profile: {
      userId: ACCOUNT,
      userName: "Me",
      email: "me@example.test",
      avatarUrl: null,
    },
  });
  useSurfaceHostSelectionStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  cleanup();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({ profile: null });
  resetAccountFacts();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
});

describe("the Start page with no computer to place a new task on", () => {
  it("selects the person's awake sandbox, reads from it and stages no new one", () => {
    mountAccount([]);
    accountFactsOverride.current = accountFacts({
      hosts: [
        computerOption(MAC, "me", true),
        sandboxOption(SANDBOX, "awake", "me", false),
      ],
      servingHostId: null,
      unleased: [MAC],
    });

    const { result } = startPage(null);

    expect(result.current.target.resolvedHostId).toBe(SANDBOX);
    expect(result.current.target.client?.getActiveHostId()).toBe(SANDBOX);
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(SANDBOX);
    expect(result.current.pin.readResolvedHostId()).toBe(SANDBOX);
    expect(readComposerHostIdSnapshot(null)).toBe(SANDBOX);
    expect(result.current.placedByRule).toBe(true);
    expect(result.current.nothingCanTake).toBe(false);
    expect(useStagedSandboxStore.getState().bySurface).toEqual({});
  });

  it("keeps the sandbox dialable while idle and releases it when it ends", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: SANDBOX, kind: "sandbox", teamOwned: false, route: "relay" },
      ],
      accountId: ACCOUNT,
      readyComputers: [SANDBOX],
    });
    authority.publishRegistry([SANDBOX]);
    accountFactsOverride.current = {
      hosts: [sandboxOption(SANDBOX, "awake", "me", false)],
      viewerId: ACCOUNT,
      ownersRead: true,
      sandboxList: "read",
    };
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(null);
    const { result } = startPage(id);
    act(() => drafts.setDraftRunSelection(id, PICKED_SETTINGS, true));
    expect(result.current.submitTarget.resolvedHostId).toBe(SANDBOX);
    expect(result.current.pin.isPinned).toBe(false);
    expect(result.current.connecting).toBe(false);
    act(() => {
      authority.loseSession(SANDBOX);
    });
    expect(authority.snapshot().leases).toContainEqual({
      hostId: SANDBOX,
      status: "connecting",
      dead: null,
    });
    expect(result.current.submitTarget.resolvedHostId).toBe(SANDBOX);
    expect(result.current.connecting).toBe(false);
    act(() => {
      accountFactsOverride.current = {
        ...accountFactsOverride.current,
        hosts: [],
      };
      authority.publishFleet([], null);
      authority.publishRegistry([]);
    });
    expect(result.current.target.resolvedHostId).toBeNull();
    expect(result.current.nothingCanTake).toBe(true);
    expect(readComposerHostIdSnapshot(id)).toBeNull();
  });

  it("suggests a new sandbox, and wakes nothing, while the only sandbox sleeps", () => {
    mountAccount([]);
    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption(SANDBOX, "suspended", "me", false)],
      servingHostId: null,
      unleased: [],
    });

    const { result } = startPage(null);

    expect(result.current.target.resolvedHostId).toBeNull();
    expect(result.current.nothingCanTake).toBe(true);
  });

  it("names a waking sandbox of its own instead of suggesting a second one", () => {
    mountAccount([]);
    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption(SANDBOX, "suspended", "me", false)],
      servingHostId: null,
      unleased: [],
    });
    const { result, rerender } = startPage(null);
    expect(result.current.nothingCanTake).toBe(true);

    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption(SANDBOX, "resuming", "me", false)],
      servingHostId: null,
      unleased: [],
    });
    rerender();

    expect(result.current.target.resolvedHostId).toBe(SANDBOX);
    expect(result.current.nothingCanTake).toBe(false);
  });

  it("does not move a draft typed under a suggested new sandbox to a sandbox that wakes", () => {
    mountAccount([]);
    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption(SANDBOX, "awake", "me", false)],
      servingHostId: null,
      unleased: [],
    });
    const suggested = { ...STAGED_NEW_TARGET };
    markSuggestion(suggested, false);
    act(() => {
      useStagedSandboxStore.getState().stage(WINDOW_KEY, suggested);
    });
    const untyped = startPage(DRAFT);
    // A suggestion nobody typed under gives way to the awake sandbox.
    expect(untyped.result.current.target.resolvedHostId).toBe(SANDBOX);
    untyped.unmount();

    const typed = { ...STAGED_NEW_TARGET };
    markSuggestion(typed, true);
    act(() => {
      useStagedSandboxStore.getState().clear(WINDOW_KEY);
      useStagedSandboxStore
        .getState()
        .stage(landingDraftOwnSurfaceKey(DRAFT), typed);
    });
    const afterTyping = startPage(DRAFT);

    expect(afterTyping.result.current.target.resolvedHostId).toBeNull();
  });
});

describe("a host picked on the Start page", () => {
  it("is not replaced when the order would answer another host", () => {
    mountAccount([MAC]);
    accountFactsOverride.current = accountFacts({
      hosts: [
        computerOption(MAC, "me", true),
        sandboxOption(SANDBOX, "awake", "me", false),
      ],
      servingHostId: null,
      unleased: [],
    });
    useSurfaceHostSelectionStore.getState().setSelection(WINDOW_KEY, MAC);
    const { result, rerender } = startPage(null);
    expect(result.current.target.resolvedHostId).toBe(MAC);

    accountFactsOverride.current = accountFacts({
      hosts: [sandboxOption(SANDBOX, "awake", "me", false)],
      servingHostId: SANDBOX,
      unleased: [],
    });
    rerender();

    expect(result.current.target.resolvedHostId).toBe(MAC);
    expect(result.current.placedByRule).toBe(false);
    expect(readComposerHostIdSnapshot(null)).toBe(MAC);
  });
});

describe("a New task draft on a computer", () => {
  const other = "host-other";
  const hosts = [
    computerOption(MAC, "me", true),
    computerOption(other, "me", false),
  ];
  function serving(hostId: string) {
    accountFactsOverride.current = accountFacts({
      hosts,
      servingHostId: hostId,
      unleased: [hostId === MAC ? other : MAC],
    });
  }

  it("holds a model choice before the sandbox list settles and releases a removed computer", () => {
    const authority = mountAccount([MAC, other]);
    serving(MAC);
    accountFactsOverride.current = {
      ...accountFactsOverride.current,
      sandboxList: "pending",
    };
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(null);
    const page = startPage(id);
    act(() => drafts.setDraftRunSelection(id, PICKED_SETTINGS, true));
    page.unmount();
    serving(other);
    authority.stopComputer(MAC, "snapshot");
    const restored = startPage(id);
    expect(restored.result.current.target.resolvedHostId).toBe(MAC);
    expect(restored.result.current.connecting).toBe(true);
    expect(readComposerHostIdSnapshot(id)).toBe(MAC);
    act(() => {
      authority.publishFleet(
        authority.fleetComputers().filter((host) => host.hostId === other),
        null,
      );
    });
    expect(restored.result.current.target.resolvedHostId).toBe(other);
    expect(readComposerHostIdSnapshot(id)).toBe(other);
  });

  it.each(["ready", "disabled"] as const)(
    "waits for the serving remote computer to reconnect with cloud %s",
    (pool) => {
      const authority = mountTestSelectionAuthority({
        hosts: [
          { hostId: other, kind: "remote", teamOwned: false, route: "relay" },
        ],
        accountId: ACCOUNT,
        readyComputers: [other],
        authenticatedSessions: true,
        pool,
      });
      authority.publishRegistry([other]);
      accountFactsOverride.current = {
        hosts: [computerOption(other, "me", false)],
        viewerId: ACCOUNT,
        localHostId: null,
        ownersRead: true,
        sandboxList: "read",
      };
      const drafts = useLandingDraftStore.getState();
      const id = drafts.createDraft(null);
      const { result } = startPage(id);
      act(() => drafts.setDraftRunSelection(id, PICKED_SETTINGS, true));
      expect(result.current.pin.isPinned).toBe(true);
      expect(result.current.connecting).toBe(false);
      act(() => {
        authority.loseSession(other);
      });
      expect(authority.snapshot().returnWatchHostIds ?? []).toEqual([]);
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: other },
        leases: [{ hostId: other, status: "connecting" }],
      });
      expect(result.current.connecting).toBe(true);
      expect(result.current.submitTarget.resolvedHostId).toBe(other);
      expect(readComposerHostIdSnapshot(id)).toBe(other);
      act(() => {
        authority.connectComputer(other);
      });
      expect(result.current.connecting).toBe(false);
      act(() => {
        authority.goCold(other);
        authority.stopComputer(other, "snapshot");
        authority.finishReturnDamping();
      });
      expect(authority.snapshot().leases).toContainEqual({
        hostId: other,
        status: "dead",
        dead: { reason: "offline" },
      });
      expect(result.current.connecting).toBe(true);
      expect(result.current.submitTarget.namedHostDead).toBe(true);
    },
  );

  function mountPair() {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: MAC, kind: "local", teamOwned: false, route: "direct" },
        { hostId: other, kind: "remote", teamOwned: false, route: "relay" },
      ],
      accountId: ACCOUNT,
      localHostId: MAC,
      readyComputers: [MAC, other],
      authenticatedSessions: true,
      pool: "disabled",
    });
    authority.publishRegistry([MAC, other]);
    serving(MAC);
    return authority;
  }

  function restoredRemoteDraft() {
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(null);
    drafts.setDraftRunSelection(id, PICKED_SETTINGS, true);
    drafts.setHeldComputer(id, other);
    return startPage(id).result;
  }

  it("allows a dial to an idle remote computer but waits if it stops", () => {
    const authority = mountPair();
    const page = restoredRemoteDraft();
    expect(page.current.connecting).toBe(false);
    expect(page.current.submitTarget.resolvedHostId).toBe(other);
    act(() => {
      authority.loseSession(other);
    });
    expect(authority.snapshot().effectiveHostId).toBe(MAC);
    expect(authority.snapshot().returnWatchHostIds ?? []).toEqual([]);
    expect(authority.snapshot().leases).toContainEqual({
      hostId: other,
      status: "connecting",
      dead: null,
    });
    expect(page.current.connecting).toBe(false);
    expect(page.current.submitTarget.resolvedHostId).toBe(other);
    expect(page.current.submitTarget.namedHostDead).toBe(false);
    act(() => {
      authority.stopComputer(other, "snapshot");
    });
    expect(page.current.connecting).toBe(true);
    expect(page.current.submitTarget.namedHostDead).toBe(true);
  });

  it("waits for a remote computer watched for return while the cloud serves", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [],
      accountId: ACCOUNT,
      pool: "ready",
      authenticatedSessions: true,
    });
    authority.publishFleet(
      [{ hostId: other, kind: "remote", teamOwned: false, route: "relay" }],
      null,
    );
    authority.publishRegistry([other]);
    accountFactsOverride.current = {
      hosts: [computerOption(other, "me", false)],
      viewerId: ACCOUNT,
      ownersRead: true,
      sandboxList: "read",
    };
    const page = restoredRemoteDraft();
    expect(authority.snapshot().servingPeer?.kind).toBe("pool");
    expect(authority.snapshot().returnWatchHostIds).toContain(other);
    expect(authority.snapshot().leases).toContainEqual({
      hostId: other,
      status: "connecting",
      dead: null,
    });
    expect(page.current.connecting).toBe(true);
    expect(page.current.submitTarget.resolvedHostId).toBe(other);
    expect(page.current.submitTarget.namedHostDead).toBe(false);
    act(() => {
      authority.stopComputer(other, "snapshot");
    });
    expect(page.current.connecting).toBe(true);
    expect(page.current.submitTarget.namedHostDead).toBe(true);
  });

  it("keeps typed text on its computer through an outage while an untouched draft follows", () => {
    const authority = mountPair();
    const drafts = useLandingDraftStore.getState();
    const occupied = drafts.createDraft(null);
    const empty = drafts.createDraft(null);
    const one = startPage(occupied);
    const two = startPage(empty);
    act(() => {
      drafts.setDraftContent(
        occupied,
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hello" }] },
          ],
        },
        null,
      );
    });
    act(() => {
      authority.loseSession(MAC);
    });
    expect(authority.snapshot().effectiveHostId).toBe(MAC);
    expect(one.result.current.connecting).toBe(true);
    expect(readComposerHostIdSnapshot(occupied)).toBe(MAC);
    act(() => {
      serving(other);
      authority.goCold(MAC);
      authority.stopComputer(MAC, "snapshot");
      authority.finishReturnDamping();
    });
    expect(authority.snapshot().effectiveHostId).toBe(other);
    expect(one.result.current.connecting).toBe(true);
    expect(one.result.current.target.resolvedHostId).toBe(MAC);
    expect(one.result.current.submitTarget.namedHostDead).toBe(true);
    expect(readComposerHostIdSnapshot(occupied)).toBe(MAC);
    expect(two.result.current.target.resolvedHostId).toBe(other);
    expect(readComposerHostIdSnapshot(empty)).toBe(other);
    act(() => {
      authority.connectComputer(MAC);
    });
    expect(one.result.current.connecting).toBe(false);
    expect(one.result.current.target.resolvedHostId).toBe(MAC);
    act(() => {
      drafts.setDraftContent(
        occupied,
        { type: "doc", content: [{ type: "paragraph" }] },
        null,
      );
    });
    expect(one.result.current.target.resolvedHostId).toBe(other);
    expect(readComposerHostIdSnapshot(occupied)).toBe(other);
  });

  it("lets go of an offline computer with the website's Use another computer", () => {
    setWebApp(true);
    try {
      const authority = mountPair();
      const drafts = useLandingDraftStore.getState();
      const id = drafts.createDraft(null);
      const page = renderHook(() => {
        const placement = useComposerPlacement(null, id);
        const { shown } = useAwayComputerNotice(
          { shown: null, dismiss: null, anotherSpeaks: false },
          placement,
          { id, namedHostId: null },
          // The notice reads a computer's directory entry.
          hosts.map((host) => ({
            ...host,
            entry: { ...mockLocalHostEntry, hostId: host.hostId },
          })),
        );
        return { placement, shown };
      });
      act(() => drafts.setDraftRunSelection(id, PICKED_SETTINGS, true));
      act(() => {
        serving(other);
        authority.goCold(MAC);
        authority.stopComputer(MAC, "snapshot");
        authority.finishReturnDamping();
      });
      expect(page.result.current.placement.target.resolvedHostId).toBe(MAC);
      const action = page.result.current.shown?.action;
      expect(action?.label).toBe("Use another computer");

      act(() => action?.onAction());

      expect(page.result.current.placement.target.resolvedHostId).toBe(other);
      expect(readComposerHostIdSnapshot(id)).toBe(other);
      expect(page.result.current.shown).toBeNull();
    } finally {
      setWebApp(false);
    }
  });
});
