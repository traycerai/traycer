import { offeredStreamVersion } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { CLIENT_SERVED_STREAM_MAJORS } from "./served-stream-majors";

/**
 * Whether this client offers the major of the task state stream that carries
 * no artifact rows. Apart from the majors themselves, which the desktop's
 * main process reads at launch: this answer needs the list of every method.
 */
export const TASK_STATE_SELECTION_SUPPORTED =
  offeredStreamVersion(
    buildStreamManifest(hostStreamRpcRegistry, CLIENT_SERVED_STREAM_MAJORS)[
      "epic.state.subscribe"
    ],
    2,
  ) !== null;
