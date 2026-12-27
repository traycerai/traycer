import type { EpicIndexPinAnswer } from "@traycer/protocol/host/epic/index-subscribe";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
  type EpicIndexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * What a session says of an artifact: it holds it (`live`), holds its
 * deletion (`deleted`), holds neither (`unknown`), or cannot say yet
 * (`pending`), which is never taken for either.
 */
export type ArtifactPresence = "live" | "deleted" | "unknown" | "pending";

/**
 * One session's answers about the artifacts a return wait holds, however that
 * session reads its artifacts: its projection, or row pins on an index lane.
 * An answer that `ask` waits for is announced through the `onChange` the
 * presence was made with.
 */
export interface ReturnArtifactPresence {
  /** What the session says now, asking it nothing. */
  readonly peek: (artifactId: string) => ArtifactPresence;
  /**
   * What the session says, asking about the artifact until `forget` or
   * `close`.
   */
  readonly ask: (artifactId: string) => ArtifactPresence;
  /** Stops asking about the artifact. */
  readonly forget: (artifactId: string) => void;
  /** Stops asking and announcing, and closes whatever asking opened. */
  readonly close: () => void;
}

/** The presence of `handle`'s session, announcing answers on `onChange`. */
export type ReturnPresenceSource = (
  handle: OpenEpicStoreHandle,
  onChange: () => void,
) => ReturnArtifactPresence;

/**
 * A session read through its projection, which holds every artifact and its
 * deletion: nothing to ask, so nothing to wait for or close. The projection's
 * changes reach the wait through the session's own store.
 */
export function projectedPresence(
  handle: OpenEpicStoreHandle,
): ReturnArtifactPresence {
  const read = (artifactId: string): ArtifactPresence => {
    const state = handle.store.getState();
    if (Object.hasOwn(state.artifacts.byId, artifactId)) return "live";
    if (Object.hasOwn(state.deletedArtifacts.byId, artifactId)) {
      return "deleted";
    }
    return "unknown";
  };
  return {
    peek: read,
    ask: read,
    forget: () => undefined,
    close: () => undefined,
  };
}

/**
 * A session read through its own index session's row pins. `ask` holds a pin
 * on the artifact until `close`; `peek` reads only what some holder already
 * pinned.
 */
export function pinnedPresence(
  session: ArtifactIndexSession,
  onChange: () => void,
): ReturnArtifactPresence {
  const held = new Map<string, () => void>();
  let unsubscribe: (() => void) | null = null;
  const read = (artifactId: string): ArtifactPresence => {
    const view = readArtifactPin(session, artifactId, "row");
    return view.state === "unknownId" ? "unknown" : view.state;
  };
  return {
    peek: read,
    ask: (artifactId) => {
      unsubscribe ??= session.store.subscribe(onChange);
      if (!held.has(artifactId)) {
        held.set(artifactId, session.acquirePin(artifactId, "row"));
      }
      return read(artifactId);
    },
    forget: (artifactId) => {
      held.get(artifactId)?.();
      held.delete(artifactId);
    },
    close: () => {
      unsubscribe?.();
      unsubscribe = null;
      for (const release of held.values()) release();
      held.clear();
    },
  };
}

function presenceOf(
  answer: Exclude<EpicIndexPinAnswer, { state: "held" }>,
): ArtifactPresence {
  return answer.state === "unknownId" ? "unknown" : answer.state;
}

/**
 * A session read through row pins on an index lane of the presence's own,
 * opened at the first `ask` and closed by `close`. It sends no read marks and
 * keeps none: it only asks whether the session holds an artifact. Every
 * answer is dropped when the subscription that gave it ends or the serving
 * authority changes, and waits for the next one.
 */
export function lanePresence(
  epicId: string,
  lane: EpicIndexStreamClientFactory,
  onChange: () => void,
  readExpectedEpoch: (() => string | null) | undefined,
): ReturnArtifactPresence {
  const answers = new Map<string, ArtifactPresence>();
  let adapter: EpicIndexLaneAdapter | null = null;
  let authorityEpoch: string | null = null;
  let confirmed = false;
  let closed = false;

  function hasStanding(): boolean {
    if (readExpectedEpoch === undefined) return true;
    const expected = readExpectedEpoch();
    return expected !== null && authorityEpoch === expected && confirmed;
  }

  function onEvent(event: EpicIndexLaneEvent): void {
    switch (event.kind) {
      case "pin-answer":
        if (!hasStanding() || event.answer.state === "held") return;
        answers.set(event.artifactId, presenceOf(event.answer));
        break;
      case "pin-uncovered":
        answers.delete(event.artifactId);
        break;
      case "standing":
        if (
          event.authorityEpoch === authorityEpoch &&
          event.indexConfirmed === confirmed
        )
          return;
        authorityEpoch = event.authorityEpoch;
        confirmed = event.indexConfirmed;
        answers.clear();
        break;
      case "subscription-ended":
        confirmed = false;
        answers.clear();
        break;
      default:
        return;
    }
    onChange();
  }

  function opened(): EpicIndexLaneAdapter {
    if (adapter !== null) return adapter;
    const created = createEpicIndexLaneAdapter({
      epicId,
      streamClientFactory: lane,
      heldRevision: () => null,
    });
    adapter = created;
    created.attach({ emit: onEvent });
    return created;
  }

  const peek = (artifactId: string): ArtifactPresence =>
    hasStanding() ? (answers.get(artifactId) ?? "pending") : "pending";
  return {
    peek,
    ask: (artifactId) => {
      if (closed) return peek(artifactId);
      const pins = opened();
      // A pin the lane refused is asked for again; until it is answered, the
      // artifact is `pending`.
      if (!pins.isPinned(artifactId)) {
        pins.pin([{ artifactId, grade: "row" }]);
      }
      return peek(artifactId);
    },
    forget: (artifactId) => {
      adapter?.unpin([artifactId]);
      answers.delete(artifactId);
    },
    close: () => {
      closed = true;
      adapter?.detach();
      adapter = null;
      answers.clear();
    },
  };
}

/**
 * A session whose way of reading its artifacts is decided once its transport
 * can say (`decide` returns `null` until then): `pending` for every artifact
 * before that, and `onChange` once the transport may have decided.
 */
export function decidedPresence(
  decide: () => ReturnArtifactPresence | null,
  watchDecision: (listener: () => void) => () => void,
  onChange: () => void,
  readSourceIdentity: (() => unknown) | undefined,
): ReturnArtifactPresence {
  let decided: ReturnArtifactPresence | null = null;
  let unwatch: (() => void) | null = null;
  let closed = false;
  let identity: unknown;

  function current(): ReturnArtifactPresence | null {
    if (readSourceIdentity !== undefined && !closed) {
      const next = readSourceIdentity();
      if (next !== identity) {
        identity = next;
        const previous = decided;
        decided = null;
        previous?.close();
      }
      unwatch ??= watchDecision(onChange);
    }
    if (decided !== null || closed) return decided;
    decided = decide();
    if (decided === null) unwatch ??= watchDecision(onChange);
    else if (readSourceIdentity === undefined) {
      unwatch?.();
      unwatch = null;
    }
    return decided;
  }

  return {
    peek: (artifactId) => current()?.peek(artifactId) ?? "pending",
    ask: (artifactId) => current()?.ask(artifactId) ?? "pending",
    forget: (artifactId) => decided?.forget(artifactId),
    close: () => {
      closed = true;
      unwatch?.();
      unwatch = null;
      decided?.close();
    },
  };
}
