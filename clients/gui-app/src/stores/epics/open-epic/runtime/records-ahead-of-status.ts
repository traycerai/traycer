import type {
  EpicStateAheadStreamClientFactory,
  EpicStateLaneStreamClient,
  EpicStateStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import { EPIC_STATE_PAIR_AHEAD_OF_STATUS } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { RuntimeEnvironment } from "@traycer-clients/shared/replica-runtime";

type StreamEvent = (to: EpicStateStreamCallbacks) => void;

interface HeldStream {
  readonly heard: StreamEvent[];
  client: EpicStateLaneStreamClient | null;
  to: EpicStateStreamCallbacks | null;
}

export interface RecordsAheadOfStatus {
  open(): void;
  /** Hands over the stream opened ahead when it fits, or opens one. */
  readonly streamClientFactory: EpicStateStreamClientFactory;
  drop(): void;
}

/**
 * Asks for a task's records together with its status, a round trip before the
 * status can name the pair that serves them ("Opening before the answer" in
 * `@traycer/protocol/host/epic/artifact-pair`).
 *
 * Nothing it hears counts until the status has answered: the stream is kept
 * aside, and given to the records lane only when the lane opens the same pair
 * itself. The lane then checks every frame as on a stream of its own. A stream
 * that was refused or lost meanwhile is let go, and the lane opens its own.
 */
export function createRecordsAheadOfStatus(sources: {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  readonly openAhead: EpicStateAheadStreamClientFactory | undefined;
  readonly open: EpicStateStreamClientFactory;
}): RecordsAheadOfStatus {
  const { epicId, environment, openAhead, open } = sources;
  let held: HeldStream | null = null;

  function drop(): void {
    const stream = held;
    held = null;
    stream?.client?.close();
  }

  function callbacksOf(stream: HeldStream): EpicStateStreamCallbacks {
    const hear = (event: StreamEvent): void => {
      if (stream.to === null) stream.heard.push(event);
      else event(stream.to);
    };
    return {
      onSnapshot: (frame) => hear((to) => to.onSnapshot(frame)),
      onResumed: (frame) => hear((to) => to.onResumed(frame)),
      onDelta: (frame) => hear((to) => to.onDelta(frame)),
      onTrustChanged: (frame) => hear((to) => to.onTrustChanged(frame)),
      onV2Frame: (frame) => hear((to) => to.onV2Frame?.(frame)),
      onNegotiatedMajor: (major) => hear((to) => to.onNegotiatedMajor?.(major)),
      onRedeclare: () => hear((to) => to.onRedeclare?.()),
      onConnectionStatus: (status, reason, retryCause, continuity) => {
        if (
          held === stream &&
          (status === "reconnecting" || status === "closed")
        ) {
          drop();
          return;
        }
        hear((to) =>
          to.onConnectionStatus(status, reason, retryCause, continuity),
        );
      },
    };
  }

  return {
    open(): void {
      if (openAhead === undefined || held !== null) return;
      const stream: HeldStream = { heard: [], client: null, to: null };
      held = stream;
      const client = openAhead(epicId, callbacksOf(stream));
      if (held === stream) stream.client = client;
      else client.close();
    },

    streamClientFactory: (id, callbacks, resumeProvider, selection) => {
      const stream = held;
      if (
        stream === null ||
        stream.client === null ||
        selection?.pair !== EPIC_STATE_PAIR_AHEAD_OF_STATUS ||
        resumeProvider() !== null
      ) {
        drop();
        return open(id, callbacks, resumeProvider, selection);
      }
      held = null;
      const { client, heard } = stream;
      let closed = false;
      // After this returns: the lane takes no event from a stream it does not
      // hold yet.
      environment.scheduler.scheduleMicrotask(() => {
        for (const event of heard.splice(0)) if (!closed) event(callbacks);
        stream.to = callbacks;
      });
      return {
        close: () => {
          closed = true;
          client.close();
        },
      };
    },

    drop,
  };
}
