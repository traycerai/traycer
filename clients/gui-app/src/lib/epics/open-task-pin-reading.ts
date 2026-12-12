import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";

// The list needs the raw latest answer. Pin controls can retain their prior
// reading across a transient failure. The projection follows the lifetime of
// the shared query data.
const pinReadings = new WeakMap<
  GetTaskContextsResponse,
  GetTaskContextsResponse
>();

export function pinContextReading(data: GetTaskContextsResponse | undefined) {
  return data === undefined ? undefined : (pinReadings.get(data) ?? data);
}

export function retainPinReading(
  data: GetTaskContextsResponse,
  reading: GetTaskContextsResponse,
): void {
  pinReadings.set(data, reading);
}

/** Give a retained pin write a new query value, leaving the list's raw answer intact. */
export function patchPinReading(
  data: GetTaskContextsResponse,
  patch: (value: GetTaskContextsResponse) => GetTaskContextsResponse,
): GetTaskContextsResponse {
  const retained = pinReadings.get(data);
  if (retained === undefined) return patch(data);
  const next = patch(retained);
  if (next === retained) return data;
  const updated = { ...data };
  retainPinReading(updated, next);
  return updated;
}
