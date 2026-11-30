import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyTakeoverSeed,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { appLogger } from "@/lib/logger";
import { seedCoversOutgoingBody } from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";
import {
  liveHandleHasUnsyncedEdits,
  type HeldArtifactBody,
  type OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicBodyCarryPin,
  OpenEpicBodyCarryPlacement,
  OpenEpicBodyCarryScope,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/** A new tile mount asks a terminally refused successor to serve the body again. */
export function observeArtifactBodyEditorMount(
  artifactId: string,
  active: OpenEpicStoreHandle,
  heldSource: OpenEpicStoreHandle | undefined,
): (() => void) | undefined {
  if (heldSource === undefined) return active.observeMountedBody?.(artifactId);
  const stop = heldSource.observeMountedBody?.(artifactId);
  const state = active.store.getState();
  if (state.artifactRooms.stateByArtifactId[artifactId] === "unavailable") {
    state.retryArtifactBody(artifactId);
  }
  return stop;
}

interface BodyCarryReservation {
  readonly keepsOutgoing: boolean;
  readonly heldBodies: readonly HeldArtifactBody[];
  readonly start: () => void;
  readonly cancel: () => void;
}

type BodyCapture = ArtifactBodyCarryManifest["bodies"][number];

const settledBodyCuts = new WeakMap<OpenEpicStoreHandle, Map<string, number>>();

function bodyCutKey(binding: WriteBinding, capture: BodyCapture): string {
  return JSON.stringify(
    capture.cutId === undefined
      ? [binding, capture.artifactId, capture.source.sourceDocGuid]
      : [binding, capture.artifactId, "cut", capture.cutId],
  );
}

function isUncovered(
  source: OpenEpicStoreHandle,
  binding: WriteBinding,
  capture: BodyCapture,
): boolean {
  const last = settledBodyCuts.get(source)?.get(bodyCutKey(binding, capture));
  return last === undefined || last < capture.source.includedLocalSequence;
}

function markCovered(
  source: OpenEpicStoreHandle,
  binding: WriteBinding,
  capture: BodyCapture,
): void {
  const previous = settledBodyCuts.get(source) ?? new Map<string, number>();
  const key = bodyCutKey(binding, capture);
  previous.set(
    key,
    Math.max(previous.get(key) ?? 0, capture.source.includedLocalSequence),
  );
  settledBodyCuts.set(source, previous);
}

function holdMountedBodies(
  outgoing: OpenEpicStoreHandle,
  alreadyHeld: ReadonlySet<string>,
): HeldArtifactBody[] {
  const readRequirements = outgoing.readBodySeedRequirements;
  const binding = outgoing.getBodyWriteBinding?.();
  const ownsBinding = () => outgoing.getBodyWriteBinding?.() === binding;
  const mounted = (outgoing.mountedBodyIds?.() ?? []).filter(
    (id) => !alreadyHeld.has(id),
  );
  if (readRequirements === undefined || mounted.length === 0) return [];

  // The worker read is posted after replacement detaches the old transport.
  const requirements = Promise.resolve()
    .then(() => readRequirements())
    .catch((cause: unknown) => {
      appLogger.error(
        "[open-epic] could not capture outgoing body coverage",
        { epicId: outgoing.epicId },
        cause,
      );
      return undefined;
    });
  const held: HeldArtifactBody[] = [];
  const state = outgoing.store.getState();
  for (const artifactId of mounted) {
    if (state.getArtifactFragment(artifactId) === null) continue;
    const source = outgoing.mountedBodyTarget?.(artifactId) ?? null;
    if (source === null) continue;
    const lease = state.acquireResidentArtifactBodyLease(
      artifactId,
      "immediate",
    );
    void lease.resident.catch(() => undefined);
    held.push({
      artifactId,
      source: outgoing,
      ownsBinding,
      requirement: requirements.then((captured) => {
        if (!ownsBinding()) return null;
        return (
          captured?.find(
            (cut) =>
              cut.artifactId === artifactId &&
              cut.sourceDocGuid === source.docGuid &&
              cut.sourceAttachment === source.attachment,
          ) ?? null
        );
      }),
      release: lease.release,
    });
  }
  return held;
}

export function reserveEpicSessionBodyCarry(
  registry: OpenEpicSessionRegistry,
  outgoing: OpenEpicStoreHandle | null,
  successor: OpenEpicStoreHandle,
): BodyCarryReservation | null {
  const { epicId, userId } = successor;
  if (userId === null || successor.reserveBodyCarry === undefined) return null;
  const inherited = registry
    .bodyCarrySources(epicId)
    .filter((source) => source.userId === userId);
  const previousHolds = registry.heldArtifactBodies(epicId);
  const ownsOutgoing = outgoing !== null && outgoing.userId === userId;
  const crossesPool =
    ownsOutgoing &&
    (outgoing.hostId === POOL_HOST_ID || successor.hostId === POOL_HOST_ID);

  const heldBodies = crossesPool
    ? holdMountedBodies(
        outgoing,
        new Set(previousHolds.map((body) => body.artifactId)),
      )
    : [];
  // An intermediate successor can hold edits made against a placed carry
  // while its predecessor still awaits coverage. Keep that tail on the next
  // replacement, including one between computers.
  const continuesCarry = crossesPool || inherited.length > 0;
  const keepsOutgoing =
    ownsOutgoing &&
    (heldBodies.length > 0 ||
      (continuesCarry &&
        liveHandleHasUnsyncedEdits(outgoing.store.getState())));
  const sources = keepsOutgoing ? [...inherited, outgoing] : inherited;
  const allHolds = [...previousHolds, ...heldBodies];
  if (sources.length === 0 && allHolds.length === 0) return null;
  const heldArtifactIds = new Set(allHolds.map((body) => body.artifactId));

  const abort = new AbortController();
  const releases = new Map<string, () => void>();
  const pendingByArtifact = new Map<string, number>();
  const ownsSuccessor = () =>
    !abort.signal.aborted && registry.peek(epicId) === successor;
  const ownsSource = (source: OpenEpicStoreHandle) =>
    ownsSuccessor() && registry.bodyCarrySources(epicId).includes(source);
  const scope =
    heldArtifactIds.size === 0 ? undefined : { exclude: heldArtifactIds };
  const placements = Promise.all(
    sources.map((source) => readSource(source, scope)),
  ).then((bySource) => {
    const pending = bySource.flat();
    for (const { artifactId } of pending) {
      pendingByArtifact.set(
        artifactId,
        (pendingByArtifact.get(artifactId) ?? 0) + 1,
      );
    }
    return pending;
  });
  successor.reserveBodyCarry(placements);

  function leasePendingPlacement(
    artifactId: string,
    retention: "immediate" | "linger",
  ): void {
    if (releases.has(artifactId)) return;
    const lease = successor.store
      .getState()
      .acquireResidentArtifactBodyLease(artifactId, retention);
    const release = () => {
      releases.delete(artifactId);
      lease.release();
    };
    releases.set(artifactId, release);
    void lease.resident.catch(release);
  }

  function markArtifactPlacementCovered(artifactId: string): void {
    const count = pendingByArtifact.get(artifactId);
    if (count === undefined) return;
    if (count > 1) {
      pendingByArtifact.set(artifactId, count - 1);
      return;
    }
    pendingByArtifact.delete(artifactId);
    releases.get(artifactId)?.();
  }

  async function captureSource(
    source: OpenEpicStoreHandle,
    scope: OpenEpicBodyCarryScope | undefined,
  ): Promise<{
    readonly manifest: ArtifactBodyCarryManifest;
    readonly cut: OpenEpicBodyCarryPin;
  } | null> {
    let binding: WriteBinding | undefined;
    for (;;) {
      const cut = source.pinBodyCarry?.(abort.signal, scope);
      if (
        cut === undefined ||
        (binding !== undefined && cut.binding !== binding)
      )
        return null;
      binding = cut.binding;
      const manifest = await cut.manifest;
      if (!ownsSource(source) || !cut.isBindingCurrent()) return null;
      if (cut.isCurrent()) return { manifest, cut };
    }
  }

  async function readSource(
    source: OpenEpicStoreHandle,
    scope: OpenEpicBodyCarryScope | undefined,
  ): Promise<readonly OpenEpicBodyCarryPlacement[]> {
    try {
      const captured = await captureSource(source, scope);
      if (captured === null) return [];
      const { manifest, cut } = captured;
      const outstanding = manifest.bodies.filter((body) =>
        isUncovered(source, cut.binding, body),
      );
      const pending = outstanding.filter(
        ({ artifactId }) => scope?.exclude?.has(artifactId) !== true,
      );
      let remaining = outstanding.length;
      const retireWhenCovered = () => {
        if (
          remaining === 0 &&
          manifest.complete &&
          cut.isCurrent() &&
          ownsSource(source)
        ) {
          registry.retireCoveredBodyCarrySource(source, successor);
        }
      };
      retireWhenCovered();
      return pending.map((capture) => ({
        artifactId: capture.artifactId,
        source: capture.source,
        covered: () => {
          if (!ownsSource(source) || !cut.isBindingCurrent()) return;
          markCovered(source, cut.binding, capture);
          markArtifactPlacementCovered(capture.artifactId);
          remaining -= 1;
          retireWhenCovered();
        },
      }));
    } catch (cause: unknown) {
      appLogger.error(
        "[open-epic] could not capture carried edits",
        { epicId },
        cause,
      );
      return [];
    }
  }

  async function retireCoveredSource(
    source: OpenEpicStoreHandle,
  ): Promise<void> {
    const captured = await captureSource(source, undefined);
    if (
      captured !== null &&
      captured.manifest.complete &&
      !captured.manifest.bodies.some((body) =>
        isUncovered(source, captured.cut.binding, body),
      ) &&
      captured.cut.isCurrent() &&
      ownsSource(source)
    ) {
      registry.retireCoveredBodyCarrySource(source, successor);
    }
  }

  async function joinHeldBody(
    body: HeldArtifactBody,
    seed: ArtifactBodyTakeoverSeed,
    place: NonNullable<OpenEpicStoreHandle["placeHeldBodyCarry"]>,
    seal: NonNullable<OpenEpicStoreHandle["sealBodyWriter"]>,
  ): Promise<"joined" | "retry" | "stop"> {
    const { artifactId } = body;
    const unseal = seal(artifactId);
    const installation = { done: false };
    try {
      const relevant = registry
        .bodyCarrySources(epicId)
        .filter((source) => source.userId === userId);
      const cuts = await Promise.all(
        relevant.map(async (source) => ({
          source,
          captured: await captureSource(source, { artifactId }),
        })),
      );
      if (
        !ownsSuccessor() ||
        cuts.some(({ captured }) => captured?.manifest.bodyComplete !== true)
      ) {
        return "stop";
      }
      const ownsCut = () =>
        ownsSuccessor() &&
        body.ownsBinding() &&
        registry.heldArtifactBody(epicId, artifactId) === body &&
        cuts.every(({ captured }) => captured?.cut.isCurrent() === true);
      const retireSources = () => {
        for (const { source } of cuts) {
          void retireCoveredSource(source).catch((cause: unknown) => {
            appLogger.error(
              "[open-epic] could not retire the covered body",
              { epicId, artifactId },
              cause,
            );
          });
        }
      };
      let remaining = 0;
      const captures = cuts.flatMap(({ source, captured }) => {
        if (captured === null) return [];
        const { cut, manifest } = captured;
        return manifest.bodies
          .filter((capture) => isUncovered(source, cut.binding, capture))
          .map((capture) => ({
            artifactId,
            source: capture.source,
            covered: () => {
              if (!ownsSource(source) || !cut.isBindingCurrent()) return;
              markCovered(source, cut.binding, capture);
              remaining -= 1;
              if (installation.done) {
                markArtifactPlacementCovered(artifactId);
                if (remaining === 0) retireSources();
              }
            },
          }));
      });
      remaining = captures.length;
      const adopted = await place(artifactId, seed, captures, {
        ownsCut,
        adopt(publish) {
          if (!ownsCut()) return false;
          return registry.releaseHeldArtifactBody(body, successor, () => {
            installation.done = true;
            publish();
            if (!ownsSuccessor()) return;
            if (remaining === 0) {
              retireSources();
            } else {
              const pending = pendingByArtifact.get(artifactId) ?? 0;
              pendingByArtifact.set(artifactId, pending + remaining);
              // Keep the successor resident while its editor rebinds.
              leasePendingPlacement(artifactId, "linger");
            }
          });
        },
      });
      return adopted ? "joined" : "retry";
    } finally {
      if (!installation.done) unseal();
    }
  }

  async function followHeldBody(body: HeldArtifactBody): Promise<void> {
    const { artifactId } = body;
    const readSeed = successor.readTakeoverSeed;
    const place = successor.placeHeldBodyCarry;
    const seal = body.source.sealBodyWriter;
    if (readSeed === undefined || place === undefined || seal === undefined)
      return;

    const readNext = (generation: number | null) =>
      readSeed(artifactId, generation).catch((cause: unknown) => {
        if (ownsSuccessor()) {
          appLogger.error(
            "[open-epic] could not read a held body's seed",
            { epicId, artifactId },
            cause,
          );
        }
        return null;
      });
    let nextSeed = readNext(null);
    const lease = successor.store
      .getState()
      .acquireResidentArtifactBodyLease(artifactId, "linger");
    // A reset may leave the original hold editable while the target waits
    // for another seed. Only this body and this successor own this probe.
    let stopped = false;
    const stopProbe = () => {
      if (stopped) return;
      stopped = true;
      lease.release();
      void readSeed(artifactId, "release").catch(() => undefined);
    };
    abort.signal.addEventListener("abort", stopProbe, { once: true });
    try {
      const requirement = await body.requirement;
      if (requirement === null) return;
      await lease.resident;
      while (
        ownsSuccessor() &&
        registry.heldArtifactBody(epicId, artifactId) === body
      ) {
        const seed = await nextSeed;
        if (seed === null || !ownsSuccessor() || !body.ownsBinding()) return;
        if (seedCoversOutgoingBody(requirement, seed.receipt, seed.update)) {
          if ((await joinHeldBody(body, seed, place, seal)) !== "retry") return;
        }
        nextSeed = readNext(seed.generation);
      }
    } catch (cause: unknown) {
      if (ownsSuccessor()) {
        appLogger.error(
          "[open-epic] held body could not join its successor",
          { epicId, artifactId },
          cause,
        );
      }
    } finally {
      abort.signal.removeEventListener("abort", stopProbe);
      stopProbe();
    }
  }

  const start = (): void => {
    const stop = registry.subscribe(() => {
      if (ownsSuccessor() && registry.bodyCarrySources(epicId).length > 0)
        return;
      abort.abort();
      for (const release of releases.values()) release();
      releases.clear();
      stop();
    });
    void placements.then((pending) => {
      if (!ownsSuccessor()) return;
      for (const { artifactId } of pending) {
        leasePendingPlacement(artifactId, "immediate");
      }
      if (pending.length === 0 && allHolds.length === 0) stop();
    });
    for (const body of allHolds) void followHeldBody(body);
  };

  return {
    keepsOutgoing,
    heldBodies,
    start,
    cancel: () => {
      abort.abort();
      for (const body of heldBodies) body.release();
    },
  };
}
