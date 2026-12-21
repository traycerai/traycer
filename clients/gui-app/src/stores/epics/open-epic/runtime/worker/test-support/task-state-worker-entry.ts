/**
 * The boot-probe entry with ONE override: its lane selection is task-selected.
 *
 * A pin-lifted app cannot be had by mocking the pin, because a `vi.mock` does
 * not reach a worker realm. The production core takes its factories as a
 * parameter, so this entry derives them from `buildProxiedRuntimeFactories` and
 * changes only `laneSelection.taskSelectedState`. Everything else, and the
 * original `boot-probe-worker-entry.ts` with its pin-off semantics, is as
 * shipped. Keep the composition below in step with that entry.
 */
import {
  type BridgeMessageTargetLike,
  createMessageTargetTransport,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

import { startEpicRuntimeWorkerHost } from "../epic-runtime-worker-host";
import {
  buildProxiedRuntimeFactories,
  installEpicRuntimeCore,
} from "../install-epic-runtime-core";
import { listenForErrorReportOptIn } from "../worker-error-reports";

function isMessageTargetLike(value: unknown): value is BridgeMessageTargetLike {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "postMessage") === "function" &&
    typeof Reflect.get(value, "addEventListener") === "function" &&
    typeof Reflect.get(value, "removeEventListener") === "function"
  );
}

const scope: unknown = self;

if (!isMessageTargetLike(scope)) {
  throw new Error("task-state worker entry: scope is not a message target");
}

listenForErrorReportOptIn(self);

installEpicRuntimeCore(
  startEpicRuntimeWorkerHost(createMessageTargetTransport(scope)),
  (host) => {
    const factories = buildProxiedRuntimeFactories(host);
    const { laneSelection } = factories;
    return {
      ...factories,
      laneSelection:
        laneSelection === null
          ? null
          : {
              ...laneSelection,
              taskSelectedState: () => host.streams.hasStatusSelectionProof(),
            },
    };
  },
);
