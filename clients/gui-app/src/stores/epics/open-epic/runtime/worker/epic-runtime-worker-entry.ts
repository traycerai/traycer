/**
 * The runtime worker's entry module.
 *
 * Importing this module starts the host inside the worker. Keep the host
 * in a separate module so jsdom can test it without loading this entry.
 * `resolveWorkerScopeTransport` checks `self` regardless of its DOM type.
 *
 * The scope is resolved first, so a module loaded anywhere but a worker throws
 * before it leaves anything behind. `listenForErrorReportOptIn` follows,
 * before the runtime boots, so the page's opt-in - the first message it
 * posts, and only on a shell that reports worker failures - is heard; see
 * `worker-error-reports.ts`.
 *
 * Nothing here imports the replica-runtime barrel. A worker entry that pulls
 * `replica-runtime/index.ts` drags the accountant, the session registry and
 * every seam behind them into the worker chunk; the deep imports below are
 * what keep this bundle to what it runs.
 */
// First: before any module that builds a schema.
import "./worker-page-rules";
import { resolveWorkerScopeTransport } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { startEpicRuntimeWorkerHost } from "./epic-runtime-worker-host";
import {
  buildProxiedRuntimeFactories,
  installEpicRuntimeCore,
} from "./install-epic-runtime-core";
import { listenForErrorReportOptIn } from "./worker-error-reports";

const transport = resolveWorkerScopeTransport(self);
listenForErrorReportOptIn(self);
installEpicRuntimeCore(
  startEpicRuntimeWorkerHost(transport),
  buildProxiedRuntimeFactories,
);
