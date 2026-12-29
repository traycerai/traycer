import type { EpicIndexPinAnswer } from "@traycer/protocol/host/epic/index-subscribe";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
  type EpicIndexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import type {
  ArtifactPresence,
  ReturnArtifactPresence,
} from "./return-wait-artifact-presence";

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
