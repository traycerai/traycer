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

  const releases = new Map<string, () => void>();
  const ownsSuccessor = () => registry.peek(epicId) === successor;
  const ownsSource = (source: OpenEpicStoreHandle) =>
    ownsSuccessor() && registry.bodyCarrySources(epicId).includes(source);
  const placements = Promise.all(
    sources
      .filter((source) => source.userId === userId)
      .map((source) => readSource(source, source.pinBodyCarry?.())),
  ).then((bySource) => bySource.flat());
  successor.reserveBodyCarry(placements);

  async function readSource(
    source: OpenEpicStoreHandle,
    initialPin: OpenEpicBodyCarryPin | undefined,
  ): Promise<readonly OpenEpicBodyCarryPlacement[]> {
    try {
      let pin = initialPin;
      while (pin !== undefined) {
        const manifest = await pin.manifest;
        if (!ownsSource(source)) return [];
        if (!pin.isCurrent()) {
          pin = source.pinBodyCarry?.();
          continue;
        }
        const cut = pin;
        let remaining = manifest.bodies.length;
        return manifest.bodies.map(({ artifactId, source: body }) => ({
          artifactId,
          source: body,
          covered: () => {
            releases.get(artifactId)?.();
            remaining -= 1;
            if (
              remaining === 0 &&
              manifest.complete &&
              cut.isCurrent() &&
              ownsSource(source)
            ) {
              registry.retireCoveredBodyCarrySource(source, successor);
            }
          },
        }));
      }
    } catch (cause: unknown) {
      appLogger.error("[open-epic] could not capture carried edits", { epicId }, cause);
    }
    return [];
  }

  const start = (): void => {
    const stop = registry.subscribe(() => {
      if (ownsSuccessor() && registry.bodyCarrySources(epicId).length > 0) return;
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
        const lease = successor.store.getState().acquireResidentArtifactBodyLease(
          artifactId,
          "immediate",
        );
        const release = () => {
          releases.delete(artifactId);
          lease.release();
        };
        releases.set(artifactId, release);
        void lease.resident.catch(release);
      }
    });
  };

  return { keepsOutgoing, start };
}
