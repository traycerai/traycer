import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEpicConversationPlacement } from "@/hooks/host/use-composer-placement";
import {
  newBotHost,
  type NewBotHostAnswer,
  type NewBotHostFacts,
} from "@/lib/composer/new-bot-host";
import {
  computerRow,
  leasesOf,
  newBotFacts,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  composerSurfaceKey,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * The placement of a task's New bot dialog:
 *
 *     override ?? the draft's own host ?? pin(task) ?? newBotHost(task)
 *
 * These pin the TIERS and the KEYS: which host answers in each state, that the
 * task pin is per task (two tasks, two memories; the landing composer's
 * untouched; the pin of an earlier version unread), and that only the serving
 * computer reports itself as following a derivation move.
 *
 * The pin store, the draft store and the authority store are real. The rule is
 * the real `newBotHost` over facts the case states; only the hook that gathers
 * them, the client resolver and the directory are stubbed at their seams.
 */

vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: () => () => {},
}));

const mocks = vi.hoisted(() => ({
  effectiveHostId: { current: "host-effective" },
  answer: { current: null as NewBotHostAnswer | null },
}));

vi.mock("@/hooks/host/use-new-bot-host", () => ({
  useNewBotHost: () => requireAnswer(),
  readNewBotHost: () => requireAnswer(),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => ({
    getActiveHostId: () => hostId ?? "app-wide-mutable",
  }),
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mocks.effectiveHostId.current,
  useDerivedEffectiveHostId: () => mocks.effectiveHostId.current,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "Studio Mac",
    unavailability: null,
  }),
  useRemoteSessionPollReadiness: () => true,
}));

const EPIC_A = "epic-a";
const EPIC_B = "epic-b";

function requireAnswer(): NewBotHostAnswer {
  if (mocks.answer.current === null) throw new Error("no rule answer set");
  return mocks.answer.current;
}

/** The rule's answer for an account whose computers are `ready` and serving `serving`. */
function ruleAnswers(
  ready: readonly string[],
  facts: Partial<NewBotHostFacts>,
): void {
  mocks.answer.current = newBotHost(
    newBotFacts({
      hosts: ready.map((hostId) =>
        computerRow(hostId, {
          owner: { kind: "own" },
          local: false,
          offline: false,
        }),
      ),
      leases: leasesOf("ready", ...ready),
      ...facts,
    }),
  );
}

function publishFleet(
  leases: ReadonlyArray<{
    readonly hostId: string;
    readonly status: "ready" | "dead";
  }>,
  effectiveHostId: string,
): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: effectiveHostId,
    effectiveHostId,
    servingPeer: { kind: "computer", hostId: effectiveHostId },
    noPeerPresentation: null,
    // Built per ARM, not with a conditional field: `HostLeaseSnapshot` is a
    // discriminated union, and a mapped object with a `"ready" | "dead"` status
    // is neither member.
    leases: leases.map((lease) =>
      lease.status === "dead"
        ? { hostId: lease.hostId, status: "dead", dead: { reason: "offline" } }
        : { hostId: lease.hostId, status: "ready", dead: null },
    ),
    selectionRevision: 1,
  });
  mocks.effectiveHostId.current = effectiveHostId;
}

function placement(epicId: string, overrideHostId: string | null) {
  return renderHook(() =>
    useEpicConversationPlacement({ epicId, overrideHostId }),
  );
}

beforeEach(() => {
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  mocks.effectiveHostId.current = "host-effective";
  ruleAnswers(["host-effective", "host-last"], {
    servingHostId: "host-effective",
  });
});

afterEach(() => {
  cleanup();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  mocks.answer.current = null;
});

describe("useEpicConversationPlacement", () => {
  it("resolves the serving computer when the rule has nothing better, and FOLLOWS it", () => {
    const { result } = placement(EPIC_A, null);

    expect(result.current.target.resolvedHostId).toBe("host-effective");
    expect(result.current.followsEffective).toBe(true);
    expect(result.current.target.client?.getActiveHostId()).toBe(
      "app-wide-mutable",
    );
  });

  it("resolves the host the person last started a bot on, which no derivation move re-points", () => {
    ruleAnswers(["host-effective", "host-last"], {
      servingHostId: "host-effective",
      lastUsedHostId: "host-last",
    });
    const { result } = placement(EPIC_A, null);

    expect(result.current.target.resolvedHostId).toBe("host-last");
    expect(result.current.pin.isPinned).toBe(false);
    expect(result.current.followsEffective).toBe(false);
    // The READ client addresses the host the chip shows, not the ambient one:
    // folders and models of one machine are not read from another.
    expect(result.current.target.client?.getActiveHostId()).toBe("host-last");
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-last",
    );
  });

  it("the task's pin outranks the rule, and is per task", () => {
    ruleAnswers(["host-effective", "host-last"], {
      servingHostId: "host-effective",
      lastUsedHostId: "host-last",
    });
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC_B), "host-b-pick");
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(composerSurfaceKey("tab-test"), "host-landing-pin");
    });
    const epicA = placement(EPIC_A, null);
    const epicB = placement(EPIC_B, null);

    expect(epicA.result.current.target.resolvedHostId).toBe("host-last");
    expect(epicA.result.current.pin.isPinned).toBe(false);
    expect(epicB.result.current.target.resolvedHostId).toBe("host-b-pick");
    expect(epicB.result.current.pin.isPinned).toBe(true);
    expect(epicB.result.current.followsEffective).toBe(false);

    act(() => {
      epicA.result.current.pin.setSelection("host-a-pick");
    });
    const selections = useSurfaceHostSelectionStore.getState().selections;
    expect(selections[newBotSurfaceKey(EPIC_A)]).toBe("host-a-pick");
    expect(selections[newBotSurfaceKey(EPIC_B)]).toBe("host-b-pick");
    expect(selections[composerSurfaceKey("tab-test")]).toBe("host-landing-pin");
  });

  it("does not read the pin an earlier version kept for the task", () => {
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newConversationSurfaceKey(EPIC_A), "host-old-pin");
    });
    const { result } = placement(EPIC_A, null);

    expect(result.current.target.resolvedHostId).toBe("host-effective");
    expect(result.current.pin.isPinned).toBe(false);
  });

  it("the draft's own host outranks the task's pin", () => {
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC_A), "host-pin");
      const drafts = useNewConversationModalStore.getState();
      drafts.setContent(EPIC_A, {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      });
      drafts.setPlacedHost(EPIC_A, {
        hostId: "host-draft",
        chosenBy: "person",
      });
    });
    const { result } = placement(EPIC_A, null);

    expect(result.current.target.resolvedHostId).toBe("host-draft");
    expect(result.current.pin.isPinned).toBe(true);
  });

  it("a caller-NAMED host outranks every tier and freezes the picker (§55)", () => {
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC_A), "host-pick");
    });
    const { result } = placement(EPIC_A, "host-named");

    expect(result.current.target.resolvedHostId).toBe("host-named");
    expect(result.current.target.isPinned).toBe(true);
    expect(result.current.followsEffective).toBe(false);
  });

  it("a caller-NAMED host whose lease is offline stays the destination and refuses, and so does a pin", () => {
    // A stopped sandbox's give-back names its host: the message goes there or
    // nowhere, never to the rule's answer.
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC_A), "host-sandbox");
      publishFleet(
        [
          { hostId: "host-sandbox", status: "dead" },
          { hostId: "host-effective", status: "ready" },
        ],
        "host-effective",
      );
    });
    const pinned = placement(EPIC_A, null);
    const named = placement(EPIC_A, "host-sandbox");

    expect(pinned.result.current.submitTarget.resolvedHostId).toBe(
      "host-sandbox",
    );
    expect(named.result.current.submitTarget.resolvedHostId).toBe(
      "host-sandbox",
    );
    expect(named.result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-sandbox",
    );
    expect(named.result.current.submitTarget.namedHostDead).toBe(true);
  });

  it("a DEAD pin stays the host while it is down, and nothing is suggested instead", () => {
    ruleAnswers(["host-effective", "host-last"], {
      servingHostId: "host-effective",
      lastUsedHostId: "host-last",
    });
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC_A), "host-picked");
      publishFleet(
        [
          { hostId: "host-picked", status: "dead" },
          { hostId: "host-last", status: "ready" },
          { hostId: "host-effective", status: "ready" },
        ],
        "host-effective",
      );
    });
    const { result } = placement(EPIC_A, null);

    expect(result.current.pin.selection).toBe("host-picked");
    expect(result.current.pin.honoredSelection).toBe("host-picked");
    expect(result.current.target.resolvedHostId).toBe("host-picked");
    expect(result.current.nothingCanTake).toBe(false);
    expect(result.current.followsEffective).toBe(false);

    act(() => {
      publishFleet(
        [
          { hostId: "host-picked", status: "ready" },
          { hostId: "host-last", status: "ready" },
          { hostId: "host-effective", status: "ready" },
        ],
        "host-effective",
      );
    });
    expect(result.current.target.resolvedHostId).toBe("host-picked");
  });

  it("does not wait on the owner of a machine the rule shows when a caller named another host", () => {
    mocks.answer.current = newBotHost(
      newBotFacts({
        hosts: [
          {
            ...computerRow("host-this", {
              owner: { kind: "own" },
              local: true,
              offline: false,
            }),
            kind: null,
          },
        ],
        leases: leasesOf("ready", "host-this"),
        ownersRead: false,
      }),
    );

    expect(placement(EPIC_A, "host-named").result.current.ownerPending).toBe(
      false,
    );
  });

  it("reports this machine's owner still being read, and that it may not take the task's bots", () => {
    const machine = computerRow("host-this", {
      owner: { kind: "own" },
      local: true,
      offline: false,
    });
    mocks.answer.current = newBotHost(
      newBotFacts({
        hosts: [{ ...machine, kind: null }],
        leases: leasesOf("ready", "host-this"),
        ownersRead: false,
      }),
    );
    const reading = placement(EPIC_A, null);
    mocks.answer.current = newBotHost(
      newBotFacts({
        hosts: [{ ...machine, kind: "machine", item: null }],
        leases: leasesOf("ready", "host-this"),
        team: { kind: "read", teamId: null },
      }),
    );
    const foreign = placement(EPIC_A, null);

    expect(reading.result.current.ownerPending).toBe(true);
    expect(reading.result.current.thisComputerAllowed).toBe(true);
    expect(foreign.result.current.ownerPending).toBe(false);
    expect(foreign.result.current.thisComputerAllowed).toBe(false);
  });
});
