/**
 * A worker entry that boots the runtime host, for the one suite that runs
 * inside a real worker realm.
 *
 * This is NOT a copy of `epic-runtime-worker-entry.ts` kept for convenience.
 * It exists because of one decision the shim cannot satisfy.
 * `@vitest/web-worker` runs worker code against a `self` that is a plain
 * object whose prototype is the jsdom global: it carries `document` and lacks
 * `importScripts`, so `resolveWorkerScopeTransport` correctly refuses it, and
 * no suite can boot the shipped entry. The guard is right and the shim is not
 * a worker; both halves are pinned, just not by the same test:
 *
 * - the guard's two directions - `bridge-transports-scope-guard.test.ts`
 *   (`clients/shared`) and `worker-entry-main-thread-guard.test.ts`, the
 *   latter against a real jsdom window and the real entry module;
 * - everything the entry does AFTER the guard - this module, below.
 *
 * What is left uncovered by construction is the shipped entry's composition of
 * the two, which is one line. Do not "fix" that by loosening the guard.
 *
 * **This module must track the shipped entry.** The delta is the worker-scope
 * decision and nothing else. The shipped entry resolves the scope transport
 * first, then calls `listenForErrorReportOptIn(self)`, then boots. This file
 * does the same: the message-target check below stands in for
 * `resolveWorkerScopeTransport`, which the shim's `self` fails, and only then
 * comes the opt-in and the boot. A real worker realm imports `@sentry/browser`
 * and waits for the page's opt-in. The boot pin never opts in, so the listener
 * stays and posts nothing, and `ready` still has to arrive. If the shipped
 * entry ever grows another line beyond resolve-then-listen-then-boot, that
 * line belongs here too - otherwise the boot pin keeps passing against a
 * composition that no longer ships, which is the failure this whole
 * arrangement is trying not to have. The shipped entry's IMPORTS are held by
 * the worker-entry arm of the graph ratchet (empty allowlist); its BODY is
 * held by nothing but this sentence.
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

/**
 * The narrowing the shipped entry gets from `resolveWorkerScopeTransport`,
 * minus the worker-scope decision that the shim cannot satisfy. A predicate
 * rather than an assertion, for the same reason the real guard is one.
 * It runs first, as that resolution does, so a scope that is not a worker
 * throws before the opt-in listener is added.
 */
function isMessageTargetLike(value: unknown): value is BridgeMessageTargetLike {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "postMessage") === "function" &&
    typeof Reflect.get(value, "addEventListener") === "function" &&
    typeof Reflect.get(value, "removeEventListener") === "function"
  );
}

// `self`, exactly as the shipped entry now reads it. Reverting this to
// `globalThis` is the ablation for `worker-boot-probe.test.ts`: under the shim
// the two are different objects, and `globalThis` is the page.
const scope: unknown = self;

if (!isMessageTargetLike(scope)) {
  throw new Error("boot-probe worker entry: scope is not a message target");
}

listenForErrorReportOptIn(self);

// Tracks the shipped entry per the rule above: it composes the core, so this
// does too. Without it the boot pin would prove a bare bridge boots, which
// stopped being what ships the moment the entry grew this line.
installEpicRuntimeCore(
  startEpicRuntimeWorkerHost(createMessageTargetTransport(scope)),
  buildProxiedRuntimeFactories,
);
