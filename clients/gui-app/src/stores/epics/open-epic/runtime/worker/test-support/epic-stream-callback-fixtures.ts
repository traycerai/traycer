/** Inert callbacks for tests opening the proxied task lanes directly. */
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";

export const INERT_STATE_CALLBACKS: EpicStateStreamCallbacks = {
  onSnapshot: () => {},
  onDelta: () => {},
  onResumed: () => {},
  onTrustChanged: () => {},
  onConnectionStatus: () => {},
};

export const INERT_STATUS_CALLBACKS: EpicStatusStreamCallbacks = {
  onSnapshot: () => {},
  onTransition: () => {},
  onConnectionStatus: () => {},
};

export const INERT_ARTIFACT_CALLBACKS: ArtifactStreamCallbacks = {
  onDoc: () => {},
  onDocUpdate: () => {},
  onDocAck: () => {},
  onAwareness: () => {},
  onUnavailable: () => {},
  onSessionRecords: () => {},
  onPlacedRefused: () => {},
  onBodySync: () => {},
  onConnectionStatus: () => {},
};
