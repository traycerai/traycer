/**
 * Keep defaults together as MainCallMap grows. Fail closed in both cases.
 * Queue writes for retry without inventing success or an authority verdict.
 * No replay key needs retaining, so boundedRetry is false.
 * Refuse lane reads so snapshotMeta cannot treat fabricated workspace data
 * as authoritative. The policy can retry on its next trigger.
 */
import type { MainCallHandlers } from "../bridge-endpoint";

export function stubMainCallHandlers(
  overrides: Partial<MainCallHandlers>,
): MainCallHandlers {
  const base: MainCallHandlers = {
    "main/write-command": () =>
      Promise.resolve({
        ok: false,
        failure: {
          kind: "queued",
          reason: "no write transport in this fixture",
          boundedRetry: false,
          retryAfterMs: null,
        },
      }),
    "main/lane-unary": () =>
      Promise.resolve({
        ok: false,
        reason: "no lane unary transport in this fixture",
      }),
  };
  return { ...base, ...overrides };
}
