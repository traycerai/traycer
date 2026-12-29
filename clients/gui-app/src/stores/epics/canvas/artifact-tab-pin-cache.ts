import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactPinView } from "@/stores/epics/artifact-index/use-artifact-pin";

export type AnsweredPinState = Exclude<ArtifactPinView["state"], "pending">;

interface Answer {
  readonly epoch: string | null;
  readonly id: string;
  readonly state: AnsweredPinState;
}

// A tile body can unmount or be reused while its tab stays open.
const pinsByInstanceId = new Map<
  string,
  Answer & { readonly session: WeakRef<ArtifactIndexSession> }
>();

export function readDrawnTabPin(
  instanceId: string,
  session: ArtifactIndexSession,
  epoch: string | null,
  id: string,
): AnsweredPinState | null {
  const pin = pinsByInstanceId.get(instanceId);
  return pin?.session.deref() === session &&
    pin.epoch === epoch &&
    pin.id === id
    ? pin.state
    : null;
}

export function rememberDrawnTabPin(
  instanceId: string,
  session: ArtifactIndexSession,
  answer: Answer,
): void {
  pinsByInstanceId.set(instanceId, {
    ...answer,
    session: new WeakRef(session),
  });
}

export function evictDrawnTabPins(instanceIds: readonly string[]): void {
  for (const instanceId of instanceIds) pinsByInstanceId.delete(instanceId);
}
