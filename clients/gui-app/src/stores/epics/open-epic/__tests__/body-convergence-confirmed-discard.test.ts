import { afterEach, describe, expect, it } from "vitest";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  BodyProgressDestination,
  BodyProgressHeldContext,
  BodyProgressProducer,
  BodyProgressResult,
} from "@/stores/epics/open-epic/artifact-body-convergence";
import type {
  RendererBodyCutEvent,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import type { BodyTarget } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-body-convergence-discard";
const USER_ID = "body-convergence-user";
const ARTIFACT_ID = "artifact-body-convergence-discard";

interface PlaceCall {
  readonly proof: BodyTarget;
  readonly cuts: readonly RendererBodyCutRef[];
  readonly origins: readonly (OpenEpicStoreHandle | undefined)[];
  readonly signal: AbortSignal;
}

class FakeDestination implements BodyProgressDestination<
  RendererBodyCutRef,
  BodyTarget,
  OpenEpicStoreHandle
> {
  readonly proof: BodyTarget = {
    attachment: "attachment-live",
    docGuid: "guid-live",
    hold: "hold-live",
  };
  readonly placeCalls: PlaceCall[] = [];
  readonly events: string[] = [];
  readonly listeners = new Set<(producer: BodyProgressProducer) => void>();
  readonly releases: string[] = [];
  private nextLease = 0;
  private readonly demand = {};

  subscribe(wake: (producer: BodyProgressProducer) => void): () => void {
    this.events.push("subscribe");
    this.listeners.add(wake);
    return () => {
      this.events.push("unsubscribe");
      this.listeners.delete(wake);
    };
  }

  read(): { readonly demand: object; readonly proof: BodyTarget } {
    this.events.push("read");
    return { demand: this.demand, proof: this.proof };
  }

  readUnreadable(): null {
    return null;
  }

  acquire(): () => void {
    const lease = `lease-${++this.nextLease}`;
    this.events.push(`acquire:${lease}`);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releases.push(lease);
      this.events.push(`release:${lease}`);
    };
  }

  readonly place: BodyProgressDestination<
    RendererBodyCutRef,
    BodyTarget,
    OpenEpicStoreHandle
  >["place"] = (...[proof, cuts, signal, , getOrigin]) => {
    this.events.push("place");
    this.placeCalls.push({
      proof,
      cuts: [...cuts],
      origins: cuts.map(getOrigin),
      signal,
    });
    // Keep the stage in flight until the registry's authorized fence aborts it.
    return new Promise<BodyProgressResult>(() => {});
  };

  emit(producer: BodyProgressProducer): void {
    for (const wake of [...this.listeners]) wake(producer);
  }
}

function makeCut(
  binding: string,
  cutId: string,
): {
  readonly cut: RendererBodyCutRef;
  retireCount(): number;
} {
  let retired = false;
  let count = 0;
  const cut: RendererBodyCutRef = {
    artifactId: ARTIFACT_ID,
    binding,
    cutId,
    attachment: `attachment-${binding}`,
    sequence: 1,
    capture: () => null,
    workerAttachment: () => null,
    isOwed: () => !retired,
    state: () => (retired ? "retired" : "recoverable"),
    retire: () => {
      count += 1;
      retired = true;
    },
  };
  return { cut, retireCount: () => count };
}

function makeHandle(
  initialCuts: readonly RendererBodyCutRef[],
  destination: FakeDestination,
): {
  readonly handle: OpenedStoreForTest & {
    readonly observeBodyCuts: (
      observer: (event: RendererBodyCutEvent) => void,
    ) => () => void;
    readonly readOwedBodyCuts: (
      artifactId: string | undefined,
    ) => readonly RendererBodyCutRef[];
    readonly bodyProgressDestination: (
      artifactId: string,
      context: BodyProgressHeldContext,
    ) => FakeDestination | null;
  };
  emit(event: RendererBodyCutEvent): void;
  setDuringDiscard(action: () => void): void;
} {
  const base = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  const observers = new Set<(event: RendererBodyCutEvent) => void>();
  let duringDiscard = (): void => {};
  const discardUnsyncedEdits = base.store.getState().discardUnsyncedEdits;
  base.store.setState({
    isDirty: true,
    unsyncedQueueSize: 1,
    discardUnsyncedEdits: () => {
      duringDiscard();
      discardUnsyncedEdits();
    },
  });
  const handle = Object.assign(base, {
    observeBodyCuts(observer: (event: RendererBodyCutEvent) => void) {
      observers.add(observer);
      return () => {
        observers.delete(observer);
      };
    },
    readOwedBodyCuts(artifactId: string | undefined) {
      return artifactId === undefined || artifactId === ARTIFACT_ID
        ? initialCuts.filter((cut) => cut.isOwed())
        : [];
    },
    bodyProgressDestination(
      artifactId: string,
      _context: BodyProgressHeldContext,
    ) {
      return artifactId === ARTIFACT_ID ? destination : null;
    },
  });
  return {
    handle,
    emit: (event) => {
      for (const observer of [...observers]) observer(event);
    },
    setDuringDiscard(action) {
      duringDiscard = action;
    },
  };
}

describe("OpenEpicSessionRegistry body convergence discard", () => {
  let registry: OpenEpicSessionRegistry | null = null;

  afterEach(() => {
    registry?.disposeAll();
    registry = null;
  });

  it("announces room ownership after acquisition and hand-back after release", () => {
    registry = new OpenEpicSessionRegistry({ maxLive: 4 });
    const destination = new FakeDestination();
    const { cut } = makeCut("binding-live", "cut-live");
    const live = makeHandle([cut], destination);
    const events: string[] = [];
    const stop = registry.observeBodyProgressOwnership(
      EPIC_ID,
      (artifactId, owned) => {
        expect(artifactId).toBe(ARTIFACT_ID);
        if (owned) {
          expect(destination.events).toContain("acquire:lease-1");
          expect(destination.releases).toEqual([]);
        } else {
          expect(destination.releases).toEqual(["lease-1"]);
          expect(destination.listeners.size).toBe(0);
        }
        events.push(owned ? "managed" : "released");
      },
    );
    registry.acquireMounted(EPIC_ID, () => live.handle);
    live.emit({ kind: "covered", cut });
    expect(events).toEqual(["managed", "released"]);
    stop();
  });

  it("fences live and retained cuts before retiring pins or releasing exact destination leases", () => {
    registry = new OpenEpicSessionRegistry({ maxLive: 4 });
    const oldDestination = new FakeDestination();
    const liveDestination = new FakeDestination();
    const retainedCut = makeCut("binding-retained", "cut-retained");
    const liveCut = makeCut("binding-live", "cut-live");
    const outgoing = makeHandle([retainedCut.cut], oldDestination);
    const live = makeHandle([liveCut.cut], liveDestination);

    registry.acquireMounted(EPIC_ID, () => outgoing.handle);
    expect(oldDestination.placeCalls).toHaveLength(1);
    expect(oldDestination.placeCalls[0]?.cuts).toEqual([retainedCut.cut]);

    expect(
      registry.replaceMounted(EPIC_ID, outgoing.handle, live.handle, {
        hostStamp: "host-stamp",
        ownerIdentityKey: "owner-key",
        editsTransferredToReplacement: false,
      }),
    ).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);
    expect(oldDestination.releases).toEqual(["lease-1"]);
    expect(oldDestination.placeCalls[0]?.signal.aborted).toBe(true);
    expect(liveDestination.placeCalls).toHaveLength(1);
    expect(liveDestination.placeCalls[0]?.cuts).toEqual([
      retainedCut.cut,
      liveCut.cut,
    ]);
    expect(liveDestination.placeCalls[0]?.origins).toEqual([
      outgoing.handle,
      live.handle,
    ]);

    const proofWhileDiscarding = liveDestination.proof;
    const stagesBeforeDiscard = liveDestination.placeCalls.length;
    const order: string[] = [];
    live.setDuringDiscard(() => {
      order.push("store-discard-start");
      expect(liveDestination.releases).toEqual(["lease-1"]);
      expect(liveDestination.proof).toBe(proofWhileDiscarding);
      expect(liveDestination.placeCalls).toHaveLength(stagesBeforeDiscard);
      expect(retainedCut.retireCount()).toBe(0);
      expect(liveCut.retireCount()).toBe(0);

      live.emit({ kind: "fenced", binding: liveCut.cut.binding });
      order.push("store-discard-after-fence");
      expect(liveDestination.proof).toBe(proofWhileDiscarding);
      expect(liveDestination.placeCalls).toHaveLength(stagesBeforeDiscard);
      expect(retainedCut.retireCount()).toBe(0);
      expect(liveCut.retireCount()).toBe(0);
    });

    registry.drainUnsyncedEdits(EPIC_ID);

    expect(order).toEqual(["store-discard-start", "store-discard-after-fence"]);
    expect(liveDestination.placeCalls).toHaveLength(stagesBeforeDiscard);
    expect(liveDestination.placeCalls[0]?.signal.aborted).toBe(true);
    expect(liveDestination.releases).toEqual(["lease-1"]);
    expect(retainedCut.retireCount()).toBe(1);
    expect(liveCut.retireCount()).toBe(1);
    expect(registry.hasBodyProgress(EPIC_ID, ARTIFACT_ID)).toBe(false);
  });
});
