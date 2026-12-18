/**
 * An open task whose artifacts are read through an index lane: the real open
 * epic store over the real record port, on a fake lane a test answers or
 * holds back, with the lane decision and the bound index session a test moves.
 */
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { noopStreamClientFactory } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ArtifactRecordPort } from "@/stores/epics/open-epic/artifact-record";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTestOnLane } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

export interface LaneListing {
  readonly handle: OpenEpicStoreHandle;
  /** The index session the handle reads through now, `null` before it opens. */
  readonly session: () => ArtifactIndexSession | null;
  /** The handle's transport decides whether it reads through the lane. */
  readonly decide: (readsThroughLane: boolean | null) => void;
  /** Opens (or replaces with) an index session on `lane`. */
  readonly bind: (lane: FakeEpicIndexLane) => ArtifactIndexSession;
  /** Whether the session holds a pin for the artifact. */
  readonly isPinned: (
    session: ArtifactIndexSession,
    artifactId: string,
  ) => boolean;
  /** Takes the task out of the registry: the handle is no longer the one serving it. */
  readonly leaveRegistry: () => void;
  readonly dispose: () => void;
}

export function laneOf(
  entries: readonly FakeIndexEntry[],
  mode: "sync" | "queued",
): FakeEpicIndexLane {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode });
  lane.upsert(entries);
  return lane;
}

/** A record port on index sessions of `epicId` that a test binds and replaces. */
export interface LaneRecordPort {
  readonly port: ArtifactRecordPort;
  readonly session: () => ArtifactIndexSession | null;
  readonly decide: (readsThroughLane: boolean | null) => void;
  readonly bind: (lane: FakeEpicIndexLane) => ArtifactIndexSession;
  readonly isPinned: (
    session: ArtifactIndexSession,
    artifactId: string,
  ) => boolean;
  readonly dispose: () => void;
}

export function laneRecordPort(input: {
  readonly epicId: string;
  readonly readsThroughLane: boolean | null;
  /** The first session opens at once on this lane; `null` opens none. */
  readonly lane: FakeEpicIndexLane | null;
}): LaneRecordPort {
  const state: {
    readsThroughLane: boolean | null;
    session: ArtifactIndexSession | null;
  } = { readsThroughLane: input.readsThroughLane, session: null };
  const sessions: ArtifactIndexSession[] = [];
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const port = createArtifactRecordPort({
    readsThroughLane: () => state.readsThroughLane,
    session: () => state.session,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const bind = (lane: FakeEpicIndexLane): ArtifactIndexSession => {
    const session = indexSessionOnLane(input.epicId, lane);
    sessions.push(session);
    state.session = session;
    changed();
    return session;
  };
  if (input.lane !== null) bind(input.lane);
  return {
    port,
    session: () => state.session,
    decide: (readsThroughLane) => {
      state.readsThroughLane = readsThroughLane;
      changed();
    },
    bind,
    isPinned: (session, artifactId) =>
      indexPinOf(session.store.getState(), artifactId) !== null,
    dispose: () => {
      for (const session of sessions.splice(0)) session.dispose();
    },
  };
}

export interface LaneListingInput {
  readonly epicId: string;
  readonly hostId: string;
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly readsThroughLane: boolean | null;
  readonly lane: FakeEpicIndexLane | null;
  readonly register: boolean;
  /** The arm the worker has installed: `null` before installation. */
  readonly arm: "lanes" | "legacy" | null;
}

export function openLaneListing(input: LaneListingInput): LaneListing {
  const sources = laneRecordPort(input);
  const handle = openStoreForTestOnLane(
    {
      epicId: input.epicId,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    },
    sources.port,
  );
  handleHostIds.set(handle, input.hostId);
  handle.store.setState({
    hostTransportStatus: "open",
    installedArm: input.arm,
    chats: {
      allIds: input.chats.map((chat) => chat.id),
      byId: Object.fromEntries(input.chats.map((c) => [c.id, c])),
    },
  });
  if (input.register) {
    getOpenEpicRegistry().acquire(input.epicId, () => handle);
  }
  return {
    handle,
    session: sources.session,
    decide: sources.decide,
    bind: sources.bind,
    isPinned: sources.isPinned,
    leaveRegistry: () => {
      getOpenEpicRegistry().release(input.epicId, "discard", null);
    },
    dispose: () => {
      if (getOpenEpicRegistry().peek(input.epicId) === handle) {
        getOpenEpicRegistry().release(input.epicId, "discard", null);
      } else {
        handle.dispose();
      }
      sources.dispose();
    },
  };
}
