import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { appLogger } from "@/lib/logger";
import {
  liveHandleHasUnsyncedEdits,
  type OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicBodyCarryPin,
  OpenEpicBodyCarryPlacement,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

interface BodyCarryReservation {
  readonly keepsOutgoing: boolean;
  readonly start: () => void;
  readonly cancel: () => void;
}

const settledBodyCuts = new WeakMap<OpenEpicStoreHandle, Map<string, number>>();

function bodyCutKey(artifactId: string, docGuid: string): string {
  return JSON.stringify([artifactId, docGuid]);
}

export function reserveEpicSessionBodyCarry(
  registry: OpenEpicSessionRegistry,
  outgoing: OpenEpicStoreHandle | null,
  successor: OpenEpicStoreHandle,
): BodyCarryReservation | null {
  const { epicId, userId } = successor;
  if (userId === null || successor.reserveBodyCarry === undefined) return null;
  const inherited = registry.bodyCarrySources(epicId);
  const keepsOutgoing =
    outgoing !== null &&
    outgoing.userId === userId &&
    (outgoing.hostId === POOL_HOST_ID || successor.hostId === POOL_HOST_ID) &&
    liveHandleHasUnsyncedEdits(outgoing.store.getState());
  const sources = keepsOutgoing ? [...inherited, outgoing] : inherited;
  if (sources.length === 0) return null;

  const abort = new AbortController();
  const releases = new Map<string, () => void>();
  const pendingByArtifact = new Map<string, number>();
  const ownsSuccessor = () => registry.peek(epicId) === successor;
  const ownsSource = (source: OpenEpicStoreHandle) =>
    ownsSuccessor() && registry.bodyCarrySources(epicId).includes(source);
  const placements = Promise.all(
    sources
      .filter((source) => source.userId === userId)
      .map((source) => readSource(source, source.pinBodyCarry?.(abort.signal))),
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

  async function readSource(
    source: OpenEpicStoreHandle,
    initialPin: OpenEpicBodyCarryPin | undefined,
  ): Promise<readonly OpenEpicBodyCarryPlacement[]> {
    try {
      let pin = initialPin;
      while (pin !== undefined) {
        const manifest = await pin.manifest;
        if (abort.signal.aborted || !ownsSource(source)) return [];
        if (!pin.isCurrent()) {
          pin = source.pinBodyCarry?.(abort.signal);
          continue;
        }
        const cut = pin;
        const settled =
          settledBodyCuts.get(source) ?? new Map<string, number>();
        settledBodyCuts.set(source, settled);
        const pending = manifest.bodies.filter(
          ({ artifactId, source: body }) => {
            const previous = settled.get(
              bodyCutKey(artifactId, body.sourceDocGuid),
            );
            return (
              previous === undefined || previous < body.includedLocalSequence
            );
          },
        );
        let remaining = pending.length;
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
        return pending.map(({ artifactId, source: body }) => ({
          artifactId,
          source: body,
          covered: () => {
            if (!ownsSource(source)) return;
            settled.set(
              bodyCutKey(artifactId, body.sourceDocGuid),
              body.includedLocalSequence,
            );
            markArtifactPlacementCovered(artifactId);
            remaining -= 1;
            retireWhenCovered();
          },
        }));
      }
    } catch (cause: unknown) {
      appLogger.error(
        "[open-epic] could not capture carried edits",
        { epicId },
        cause,
      );
    }
    return [];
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
      if (!ownsSuccessor() || pending.length === 0) {
        stop();
        return;
      }
      for (const { artifactId } of pending) {
        if (releases.has(artifactId)) continue;
        const lease = successor.store
          .getState()
          .acquireResidentArtifactBodyLease(artifactId, "immediate");
        const release = () => {
          releases.delete(artifactId);
          lease.release();
        };
        releases.set(artifactId, release);
        void lease.resident.catch(release);
      }
    });
  };

  return { keepsOutgoing, start, cancel: () => abort.abort() };
}
