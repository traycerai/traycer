import {
  buildConnectionManifest,
  offeredStreamVersion,
} from "@traycer/protocol/framework/capability-manifest";
import { EPIC_STATE_SUBSCRIBE_STREAM_DEFINITION } from "@traycer/protocol/host/epic/state-subscribe";
import { CLIENT_SERVED_STREAM_MAJORS } from "./served-stream-majors";

/**
 * Whether this client offers the major of the task state stream that carries
 * no artifact rows. Uses only `epic.state.subscribe`'s own definition so the
 * task runtime worker does not load the entire host stream registry into every
 * worker isolate.
 */
export const TASK_STATE_SELECTION_SUPPORTED =
  offeredStreamVersion(
    buildConnectionManifest(
      EPIC_STATE_SUBSCRIBE_STREAM_DEFINITION,
      CLIENT_SERVED_STREAM_MAJORS,
    )["epic.state.subscribe"],
    2,
  ) !== null;
