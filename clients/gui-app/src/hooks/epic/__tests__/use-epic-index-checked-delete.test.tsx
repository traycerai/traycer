/**
 * A confirmed delete goes out only as `epic.index.deleteSubtree`, carrying the
 * token the person confirmed, under the confirmation and computer the summary
 * was read from. Driven through the real host mutation path against the fake
 * index lane, whose requests and replies are checked against the protocol's
 * schemas.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HostTransportFailureError,
  markTargetAnswer,
  transportFailureBeforeSend,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS } from "@traycer/protocol/host/epic/index-delete";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useEpicIndexCheckedDelete,
  type EpicIndexCheckedDeleteResult,
} from "@/hooks/epic/use-epic-index-checked-delete";
import type { EpicIndexSummaryAuthority } from "@/hooks/epic/use-epic-index-selection-summary";
import type { KnownDeleteRows } from "@/hooks/epic/use-index-delete-refusal";
import type { HostRpcRegistry } from "@/lib/host";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-checked-delete";
const NO_DESCENDANTS = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

let rig: IndexLaneRig;

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];
/** What a computer that serves only the unchecked delete negotiated. */
const LEGACY_COMPUTER = ["epic.deleteArtifact"];

/** Whether the person's selection still stands, as the dialog reads it. */
const selection = { current: true };

function negotiate(methods: readonly string[]): void {
  act(() => recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods));
}

function deleteRequests() {
  return rig.questions.requests("deleteSubtree");
}

function legacyRequests() {
  return rig.questions.requests("deleteArtifact");
}

interface CheckedAction {
  readonly results: Promise<EpicIndexCheckedDeleteResult[]>;
  readonly isCurrent: () => boolean;
}

interface Mounted {
  readonly session: ArtifactIndexSession;
  /** What the hook offers now: `null` for a press that is no longer current. */
  readonly deleteSubtrees: (
    authority: EpicIndexSummaryAuthority,
    targets: readonly {
      artifactId: string;
      subtreeToken: string;
      identityIsCurrent?: () => boolean;
    }[],
    picked: KnownDeleteRows,
    selectionIsCurrent: () => boolean,
  ) => CheckedAction | null;
  /** Whether the computer's delete is known, so the dialogs may offer it. */
  readonly canDelete: () => boolean;
  /** The surrounding task session is now served by the fake's other computer. */
  readonly switchToSecondComputer: () => void;
}

const clientSwitch: {
  setClient: ((client: HostClient<HostRpcRegistry>) => void) | null;
} = {
  setClient: null,
};

function SwitchableClient(props: { readonly children: ReactNode }) {
  const [client, setClient] = useState(rig.questions.hostClient);
  useEffect(() => {
    clientSwitch.setClient = setClient;
  }, [setClient]);
  return (
    <EpicSessionHostClientContext.Provider value={client}>
      {props.children}
    </EpicSessionHostClientContext.Provider>
  );
}

function SwitchableWrapper(props: { readonly children: ReactNode }) {
  return (
    <rig.Wrapper>
      <SwitchableClient>{props.children}</SwitchableClient>
    </rig.Wrapper>
  );
}

async function mount(): Promise<Mounted> {
  const held = renderHook(() => useArtifactIndexSession(), {
    wrapper: rig.Wrapper,
  });
  await waitFor(() => expect(held.result.current).not.toBeNull());
  const session = held.result.current;
  if (session === null) throw new Error("no index session");
  const view = renderHook(() => useEpicIndexCheckedDelete(session), {
    wrapper: SwitchableWrapper,
  });
  return {
    session,
    deleteSubtrees: (authority, targets, picked, selectionIsCurrent) =>
      view.result.current.deleteSubtrees(
        authority,
        targets,
        picked,
        selectionIsCurrent,
      ),
    canDelete: () => view.result.current.canDelete,
    switchToSecondComputer: () => {
      act(() => clientSwitch.setClient?.(rig.questions.secondHostClient));
    },
  };
}

function authorityOf(session: ArtifactIndexSession): EpicIndexSummaryAuthority {
  const confirmation = epicIndexConfirmationOf(session);
  if (confirmation === null) throw new Error("the index is not confirmed");
  const hostId = rig.questions.hostClient.getActiveHostId();
  if (hostId === null) throw new Error("the fake computer has no id");
  return { hostId, confirmation };
}

function target(id: string) {
  return { artifactId: id, subtreeToken: `token-${id}` };
}

/** Roots selected with their level: the dialog has no row of theirs. */
const NO_PICKS: KnownDeleteRows = new Map();

/** Confirms the selection `ids` as the summary the person saw, and sends it. */
function send(
  mounted: Mounted,
  authority: EpicIndexSummaryAuthority,
  ids: readonly string[],
) {
  return mounted.deleteSubtrees(
    authority,
    ids.map(target),
    NO_PICKS,
    () => selection.current,
  );
}

/**
 * Starts a delete without holding a render open until it settles, so the
 * caller can change the session's computer while it is out.
 */
function start(
  mounted: Mounted,
  authority: EpicIndexSummaryAuthority,
  ids: readonly string[],
): CheckedAction {
  const started: { run: CheckedAction | null } = { run: null };
  act(() => {
    started.run = send(mounted, authority, ids);
  });
  if (started.run === null) throw new Error("the confirmation had moved");
  return started.run;
}

/** Counts the requests the hook hands to the first computer's requester, before any queue. */
function observeSubmissions(): { readonly count: () => number } {
  const counted = { value: 0 };
  const host = rig.questions.hostClient;
  const requester = host.createRequesterForHostId(host.getActiveHostId());
  const observed = new Proxy(requester, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== "requestWithOptions" || typeof value !== "function")
        return value;
      return (...args: unknown[]) => {
        counted.value += 1;
        const reply: unknown = Reflect.apply(value, target, args);
        return reply;
      };
    },
  });
  vi.spyOn(host, "createRequesterForHostId").mockReturnValue(observed);
  return { count: () => counted.value };
}

function moveConfirmation(): void {
  act(() => {
    rig.lane.setIndexConfirmed(false);
    rig.lane.setIndexConfirmed(true);
  });
}

async function settled(
  mounted: Mounted,
  authority: EpicIndexSummaryAuthority,
  ids: readonly string[],
): Promise<EpicIndexCheckedDeleteResult[]> {
  let results: EpicIndexCheckedDeleteResult[] = [];
  await act(async () => {
    const run = send(mounted, authority, ids);
    if (run === null) throw new Error("the confirmation had moved");
    results = await run.results;
  });
  return results;
}

describe("useEpicIndexCheckedDelete", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-checked-delete",
    });
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockResolvedValue();
    selection.current = true;
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
  });
  afterEach(() => {
    resetNegotiatedManifests();
    cleanup();
    disposeIndexLaneRig();
    vi.restoreAllMocks();
  });

  it("sends each root's confirmed token once, and answers what the computer answered", async () => {
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NO_DESCENDANTS,
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
      "a-2",
    ]);

    expect(results.map((result) => result.outcome)).toEqual([
      "deleted",
      "deleted",
    ]);
    expect(
      deleteRequests().map((r) => [r.epicId, r.artifactId, r.subtreeToken]),
    ).toEqual([
      [EPIC_ID, "a-1", "token-a-1"],
      [EPIC_ID, "a-2", "token-a-2"],
    ]);
    expect(legacyRequests()).toHaveLength(0);
  });

  it("gives each root its own action", async () => {
    rig.questions.answer("deleteSubtree", { outcome: "notLive" });
    const mounted = await mount();

    await settled(mounted, authorityOf(mounted.session), ["a-1", "a-2"]);

    const [first, second] = deleteRequests();
    expect(first.actionId).not.toBe(second.actionId);
  });

  it("asks again with the very same action while the computer says pending, then reports its terminal answer", async () => {
    let asked = 0;
    rig.questions.answer("deleteSubtree", () => {
      asked += 1;
      return asked < 3
        ? { outcome: "pending" }
        : { outcome: "deleted", descendantsByKind: NO_DESCENDANTS };
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results.map((result) => result.outcome)).toEqual(["deleted"]);
    expect(deleteRequests()).toHaveLength(3);
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(1);
    expect(new Set(deleteRequests().map((r) => r.subtreeToken))).toEqual(
      new Set(["token-a-1"]),
    );
  });

  it.each([
    { outcome: "changed" as const },
    { outcome: "notLive" as const },
    { outcome: "withheld" as const },
  ])("hands back $outcome as the computer said it", async (reply) => {
    rig.questions.answer("deleteSubtree", reply);
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results).toEqual([reply]);
  });

  it("sends nothing for a root whose row has ended before its first send", async () => {
    rig.questions.answer("deleteSubtree", { outcome: "changed" });
    const mounted = await mount();
    const started = mounted.deleteSubtrees(
      authorityOf(mounted.session),
      [{ ...target("a-1"), identityIsCurrent: () => false }],
      NO_PICKS,
      () => true,
    );
    if (started === null) throw new Error("the confirmation had moved");

    expect(await started.results).toMatchObject([{ outcome: "refused" }]);
    expect(deleteRequests()).toHaveLength(0);
  });

  it("sends nothing once the confirmation the summary was read under has moved", async () => {
    rig.questions.answer("deleteSubtree", { outcome: "changed" });
    const mounted = await mount();
    const authority = authorityOf(mounted.session);
    moveConfirmation();

    expect(send(mounted, authority, ["a-1"])).toBeNull();
    expect(deleteRequests()).toHaveLength(0);
  });

  it("refuses a confirmed indexed Delete as soon as the index subscription drops", async () => {
    const mounted = await mount();
    const authority = authorityOf(mounted.session);
    act(() => rig.lane.sessions[0].drop());

    expect(send(mounted, authority, ["a-1"])).toBeNull();
    expect(deleteRequests()).toHaveLength(0);
  });

  it("sends nothing to the computer it was not read from", async () => {
    rig.questions.answer("deleteSubtree", { outcome: "changed" });
    const mounted = await mount();

    expect(
      send(mounted, { ...authorityOf(mounted.session), hostId: "elsewhere" }, [
        "a-1",
      ]),
    ).toBeNull();
    expect(deleteRequests()).toHaveLength(0);
  });

  it("keeps only the receipt when the confirmation moved while the delete was out", async () => {
    const held = rig.questions.holdNext("deleteSubtree");
    const mounted = await mount();
    const authority = authorityOf(mounted.session);

    let results: EpicIndexCheckedDeleteResult[] = [];
    const write = act(async () => {
      const run = send(mounted, authority, ["a-1"]);
      if (run === null) throw new Error("the confirmation had moved");
      results = await run.results;
    });
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    moveConfirmation();
    held.release({ outcome: "deleted", descendantsByKind: NO_DESCENDANTS });
    await write;

    expect(results).toEqual([{ outcome: "acknowledged" }]);
  });

  it("sends no root that was still waiting for a slot once the confirmation moved", async () => {
    const holds = ["a-1", "a-2", "a-3"].map(() =>
      rig.questions.holdNext("deleteSubtree"),
    );
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NO_DESCENDANTS,
    });
    const mounted = await mount();
    const authority = authorityOf(mounted.session);

    let results: EpicIndexCheckedDeleteResult[] = [];
    const write = act(async () => {
      const run = send(mounted, authority, ["a-1", "a-2", "a-3", "a-4"]);
      if (run === null) throw new Error("the confirmation had moved");
      results = await run.results;
    });
    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    moveConfirmation();
    for (const hold of holds) {
      hold.release({
        outcome: "deleted",
        descendantsByKind: NO_DESCENDANTS,
      });
    }
    await write;

    expect(deleteRequests().map((r) => r.artifactId)).toEqual([
      "a-1",
      "a-2",
      "a-3",
    ]);
    expect(results.map((result) => result.outcome)).toEqual([
      "acknowledged",
      "acknowledged",
      "acknowledged",
      "pending",
    ]);
  });

  it("hands back the computer's own refusal, with its error", async () => {
    rig.questions.answer("deleteSubtree", () => {
      const error = new HostRpcError({
        code: "FORBIDDEN",
        message: "not allowed",
        requestId: "refused-delete",
        method: "epic.index.deleteSubtree",
        fatalDetails: null,
      });
      markTargetAnswer(error);
      throw error;
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results).toMatchObject([
      { outcome: "refused", error: { code: "FORBIDDEN" } },
    ]);
    expect(legacyRequests()).toHaveLength(0);
  });

  it("does not call a failure that may have reached the computer a refusal", async () => {
    rig.questions.fail("deleteSubtree", "connection dropped");
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results).toEqual([{ outcome: "pending" }]);
    expect(legacyRequests()).toHaveLength(0);
  });

  it("asks for the receipt with the same action when the first reply was lost, and reports its terminal answer", async () => {
    let asked = 0;
    rig.questions.answer("deleteSubtree", () => {
      asked += 1;
      if (asked === 1) {
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "The connection dropped after the request left.",
          requestId: "lost-reply",
          method: "epic.index.deleteSubtree",
          fatalDetails: null,
        });
      }
      return { outcome: "deleted", descendantsByKind: NO_DESCENDANTS };
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results.map((result) => result.outcome)).toEqual(["deleted"]);
    expect(deleteRequests()).toHaveLength(2);
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(1);
  });

  it("keeps asking for a receipt it knows is pending through a failure that never left", async () => {
    let asked = 0;
    rig.questions.answer("deleteSubtree", () => {
      asked += 1;
      if (asked === 1) return { outcome: "pending" };
      if (asked === 2) {
        throw transportFailureBeforeSend({
          message: "No connection was open.",
          requestId: "before-dispatch",
          method: "epic.index.deleteSubtree",
        });
      }
      return { outcome: "deleted", descendantsByKind: NO_DESCENDANTS };
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results.map((result) => result.outcome)).toEqual(["deleted"]);
    expect(deleteRequests()).toHaveLength(3);
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(1);
  });

  it("keeps asking for a receipt through the computer's own unknown-outcome answer", async () => {
    let asked = 0;
    rig.questions.answer("deleteSubtree", () => {
      asked += 1;
      if (asked === 1) return { outcome: "pending" };
      if (asked === 2) {
        const error = new HostRpcError({
          code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
          message: "The outcome of that action is not known.",
          requestId: "unknown-outcome",
          method: "epic.index.deleteSubtree",
          fatalDetails: null,
        });
        markTargetAnswer(error);
        throw error;
      }
      return { outcome: "deleted", descendantsByKind: NO_DESCENDANTS };
    });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results.map((result) => result.outcome)).toEqual(["deleted"]);
    expect(deleteRequests()).toHaveLength(3);
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(1);
  });

  it("stops asking for a receipt once the retention time has passed since the first send, and reports the delete as not confirmed", async () => {
    let skew = 0;
    const wall = Date.now.bind(Date);
    const monotonic = performance.now.bind(performance);
    vi.spyOn(Date, "now").mockImplementation(() => wall() + skew);
    vi.spyOn(performance, "now").mockImplementation(() => monotonic() + skew);
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockImplementation(() => {
      skew += EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS;
      return Promise.resolve();
    });
    rig.questions.answer("deleteSubtree", { outcome: "pending" });
    const mounted = await mount();

    const results = await settled(mounted, authorityOf(mounted.session), [
      "a-1",
    ]);

    expect(results).toEqual([{ outcome: "pending" }]);
    expect(deleteRequests()).toHaveLength(1);
  });

  it("asks for no more receipts once the task is served by another computer between two receipt asks", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gate.release = resolve;
        }),
    );
    rig.questions.answer("deleteSubtree", { outcome: "pending" });
    const mounted = await mount();

    const run = start(mounted, authorityOf(mounted.session), ["a-1"]);
    await waitFor(() => expect(gate.release).not.toBeNull());
    expect(deleteRequests()).toHaveLength(1);
    mounted.switchToSecondComputer();
    gate.release?.();
    const results = await run.results;

    expect(results).toEqual([{ outcome: "pending" }]);
    expect(deleteRequests()).toHaveLength(1);
  });

  it("sends no root still waiting for a dispatch slot once the task is served by another computer", async () => {
    const holds = ["a-1", "a-2", "a-3"].map(() =>
      rig.questions.holdNext("deleteSubtree"),
    );
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NO_DESCENDANTS,
    });
    const mounted = await mount();

    const run = start(mounted, authorityOf(mounted.session), [
      "a-1",
      "a-2",
      "a-3",
      "a-4",
    ]);
    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    mounted.switchToSecondComputer();
    for (const hold of holds) {
      hold.release({ outcome: "deleted", descendantsByKind: NO_DESCENDANTS });
    }
    const results = await run.results;

    expect(deleteRequests().map((r) => r.artifactId)).toEqual([
      "a-1",
      "a-2",
      "a-3",
    ]);
    expect(results.map((result) => result.outcome)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("measures the retention time from the first send, so a first reply held past it is not asked about again", async () => {
    let skew = 0;
    const wall = Date.now.bind(Date);
    const monotonic = performance.now.bind(performance);
    vi.spyOn(Date, "now").mockImplementation(() => wall() + skew);
    vi.spyOn(performance, "now").mockImplementation(() => monotonic() + skew);
    const held = rig.questions.holdNext("deleteSubtree");
    const mounted = await mount();

    const run = start(mounted, authorityOf(mounted.session), ["a-1"]);
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    skew = EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS;
    held.release({ outcome: "pending" });
    const results = await run.results;

    expect(results).toEqual([{ outcome: "pending" }]);
    expect(deleteRequests()).toHaveLength(1);
  });

  it("sends nothing that waits behind an identical request in the host coordinator once the task is served by another computer", async () => {
    const FIXED_ACTION = "11111111-1111-4111-8111-111111111111";
    const blocker = rig.questions.holdNext("deleteSubtree");
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NO_DESCENDANTS,
    });
    const submissions = observeSubmissions();
    const mounted = await mount();
    const authority = authorityOf(mounted.session);
    // The very request the hook will issue holds the coordinator's slot.
    const direct = rig.questions.hostClient.request(
      "epic.index.deleteSubtree",
      {
        epicId: EPIC_ID,
        artifactId: "a-1",
        subtreeToken: "token-a-1",
        actionId: FIXED_ACTION,
      },
    );
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    vi.spyOn(crypto, "randomUUID").mockReturnValue(FIXED_ACTION);

    const run = start(mounted, authority, ["a-1"]);
    await waitFor(() => expect(submissions.count()).toBe(1));
    expect(deleteRequests()).toHaveLength(1);
    mounted.switchToSecondComputer();
    blocker.release({ outcome: "deleted", descendantsByKind: NO_DESCENDANTS });
    await direct;
    const results = await run.results;

    expect(deleteRequests()).toHaveLength(1);
    expect(results).toEqual([{ outcome: "pending" }]);
  });

  describe("on a computer that does not serve the checked delete", () => {
    beforeEach(() => {
      negotiate(LEGACY_COMPUTER);
    });

    it("deletes each summarized root with the unchecked delete, once, and never asks the checked one", async () => {
      rig.questions.answer("deleteArtifact", { deleted: true });
      const mounted = await mount();

      const results = await settled(mounted, authorityOf(mounted.session), [
        "a-1",
        "a-2",
      ]);

      expect(results).toEqual([{ outcome: "deleted" }, { outcome: "deleted" }]);
      expect(legacyRequests()).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1" },
        { epicId: EPIC_ID, artifactId: "a-2" },
      ]);
      expect(deleteRequests()).toHaveLength(0);
    });

    it("reports a root the computer says it did not delete as no longer live", async () => {
      rig.questions.answer("deleteArtifact", { deleted: false });
      const mounted = await mount();

      const results = await settled(mounted, authorityOf(mounted.session), [
        "a-1",
      ]);

      expect(results).toEqual([{ outcome: "notLive" }]);
    });

    it("sends no root that was still waiting for a slot once the computer's delete changed to the checked one", async () => {
      const holds = ["a-1", "a-2", "a-3"].map(() =>
        rig.questions.holdNext("deleteArtifact"),
      );
      rig.questions.answer("deleteArtifact", { deleted: true });
      const mounted = await mount();

      const run = start(mounted, authorityOf(mounted.session), [
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
      await waitFor(() => expect(legacyRequests()).toHaveLength(3));
      negotiate(CHECKED_COMPUTER);
      for (const hold of holds) hold.release({ deleted: true });
      const results = await run.results;

      expect(legacyRequests().map((r) => r.artifactId)).toEqual([
        "a-1",
        "a-2",
        "a-3",
      ]);
      expect(deleteRequests()).toHaveLength(0);
      expect(results.map((result) => result.outcome)).toEqual([
        "pending",
        "pending",
        "pending",
        "pending",
      ]);
    });

    it("sends no root that was still waiting for a slot once the task is served by another computer", async () => {
      const holds = ["a-1", "a-2", "a-3"].map(() =>
        rig.questions.holdNext("deleteArtifact"),
      );
      rig.questions.answer("deleteArtifact", { deleted: true });
      const mounted = await mount();

      const run = start(mounted, authorityOf(mounted.session), [
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
      await waitFor(() => expect(legacyRequests()).toHaveLength(3));
      mounted.switchToSecondComputer();
      for (const hold of holds) hold.release({ deleted: true });
      const results = await run.results;

      expect(legacyRequests().map((r) => r.artifactId)).toEqual([
        "a-1",
        "a-2",
        "a-3",
      ]);
      expect(deleteRequests()).toHaveLength(0);
      expect(results.map((result) => result.outcome)).toEqual([
        "pending",
        "pending",
        "pending",
        "pending",
      ]);
    });

    it("sends no root that was still waiting for a slot once the selection was retired", async () => {
      const holds = ["a-1", "a-2", "a-3"].map(() =>
        rig.questions.holdNext("deleteArtifact"),
      );
      rig.questions.answer("deleteArtifact", { deleted: true });
      const mounted = await mount();

      const run = start(mounted, authorityOf(mounted.session), [
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
      await waitFor(() => expect(legacyRequests()).toHaveLength(3));
      selection.current = false;
      for (const hold of holds) hold.release({ deleted: true });
      const results = await run.results;

      expect(legacyRequests().map((r) => r.artifactId)).toEqual([
        "a-1",
        "a-2",
        "a-3",
      ]);
      expect(results.map((result) => result.outcome)).toEqual([
        "acknowledged",
        "acknowledged",
        "acknowledged",
        "pending",
      ]);
    });

    it.each([
      {
        answer: "that it is gone",
        change: () => rig.lane.remove([markerOf("a-4")]),
      },
      {
        answer: "as another creation",
        change: () => {
          rig.lane.remove([markerOf("a-4")]);
          rig.lane.upsert([entryOf("a-4", { kind: "spec", createdAt: 2 })]);
        },
      },
      {
        answer: "under another parent",
        change: () =>
          rig.lane.upsert([
            entryOf("a-4", { kind: "spec", createdAt: 1, parentId: "a-1" }),
          ]),
      },
    ])(
      "does not send a root still waiting for a slot once its pin answers $answer",
      async ({ change }) => {
        const run = await startWithFourthPinned(() => undefined);

        act(change);
        run.releaseFirstThree();
        const results = await run.results;

        expect(legacyRequests().map((r) => r.artifactId)).toEqual([
          "a-1",
          "a-2",
          "a-3",
        ]);
        expect(results.at(3)).toEqual({ outcome: "changed" });
      },
    );

    it("sends a root still waiting for a slot while its pin has not answered in the present confirmation", async () => {
      const run = await startWithFourthPinned((session) => {
        act(() => {
          rig.lane.setIndexConfirmed(false);
          rig.lane.setIndexConfirmed(true);
          rig.lane.session.hold();
        });
        expect(session.pinAnswerConfirmed("a-4")).toBe(false);
      });

      run.releaseFirstThree();
      await run.results;

      expect(legacyRequests().map((r) => r.artifactId)).toEqual([
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
    });

    /** Four roots out, three of them held, the fourth with an answered pin. */
    async function startWithFourthPinned(
      beforePress: (session: ArtifactIndexSession) => void,
    ) {
      const ids = ["a-1", "a-2", "a-3", "a-4"];
      rig.lane.upsert(
        ids.map((id) => entryOf(id, { kind: "spec", createdAt: 1 })),
      );
      const holds = ids
        .slice(0, 3)
        .map(() => rig.questions.holdNext("deleteArtifact"));
      rig.questions.answer("deleteArtifact", { deleted: true });
      const mounted = await mount();
      const { session } = mounted;
      act(() => {
        session.acquirePin("a-4", "row");
      });
      await waitFor(() => expect(session.pinAnswerConfirmed("a-4")).toBe(true));
      beforePress(session);
      const run = start(mounted, authorityOf(session), ids);
      await waitFor(() => expect(legacyRequests()).toHaveLength(3));
      return {
        results: run.results,
        releaseFirstThree: () => {
          for (const hold of holds) hold.release({ deleted: true });
        },
      };
    }

    it("does not turn to the checked delete when the unchecked one fails", async () => {
      rig.questions.fail("deleteArtifact", "connection dropped");
      const mounted = await mount();

      const results = await settled(mounted, authorityOf(mounted.session), [
        "a-1",
      ]);

      expect(results).toEqual([{ outcome: "pending" }]);
      expect(deleteRequests()).toHaveLength(0);
    });
  });

  it("sends no root that was still waiting for a slot once the computer's delete changed to the unchecked one", async () => {
    const holds = ["a-1", "a-2", "a-3"].map(() =>
      rig.questions.holdNext("deleteSubtree"),
    );
    const mounted = await mount();

    const run = start(mounted, authorityOf(mounted.session), [
      "a-1",
      "a-2",
      "a-3",
      "a-4",
    ]);
    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    negotiate(LEGACY_COMPUTER);
    for (const hold of holds) {
      hold.release({ outcome: "deleted", descendantsByKind: NO_DESCENDANTS });
    }
    const results = await run.results;

    expect(deleteRequests().map((r) => r.artifactId)).toEqual([
      "a-1",
      "a-2",
      "a-3",
    ]);
    expect(legacyRequests()).toHaveLength(0);
    expect(results.map((result) => result.outcome)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("sends all four checked roots from the confirmed snapshot after the selection changes", async () => {
    const holds = ["a-1", "a-2", "a-3"].map(() =>
      rig.questions.holdNext("deleteSubtree"),
    );
    const deleted = {
      outcome: "deleted" as const,
      descendantsByKind: NO_DESCENDANTS,
    };
    rig.questions.answer("deleteSubtree", deleted);
    const mounted = await mount();

    const run = start(mounted, authorityOf(mounted.session), [
      "a-1",
      "a-2",
      "a-3",
      "a-4",
    ]);
    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    selection.current = false;
    for (const hold of holds) {
      hold.release(deleted);
    }
    const results = await run.results;

    expect(deleteRequests().map((r) => r.artifactId)).toEqual([
      "a-1",
      "a-2",
      "a-3",
      "a-4",
    ]);
    expect(legacyRequests()).toHaveLength(0);
    expect(results).toEqual([deleted, deleted, deleted, deleted]);
  });

  it("sends nothing on a legacy computer for a selection that was retired before the press", async () => {
    negotiate(LEGACY_COMPUTER);
    const mounted = await mount();
    selection.current = false;

    expect(send(mounted, authorityOf(mounted.session), ["a-1"])).toBeNull();
    expect(deleteRequests()).toHaveLength(0);
    expect(legacyRequests()).toHaveLength(0);
  });

  it("sends nothing, and offers no delete, while the computer has not said what it serves", async () => {
    resetNegotiatedManifests();
    const mounted = await mount();

    expect(mounted.canDelete()).toBe(false);
    expect(send(mounted, authorityOf(mounted.session), ["a-1"])).toBeNull();
    expect(deleteRequests()).toHaveLength(0);
    expect(legacyRequests()).toHaveLength(0);

    negotiate(LEGACY_COMPUTER);
    await waitFor(() => expect(mounted.canDelete()).toBe(true));
  });
});
