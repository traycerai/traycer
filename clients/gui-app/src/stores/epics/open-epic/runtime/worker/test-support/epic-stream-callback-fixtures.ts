/** Inert callbacks for tests opening the proxied task lanes directly. */
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";

/** 5 members. */
export const INERT_STATE_CALLBACKS: EpicStateStreamCallbacks = {
  onSnapshot: () => {},
  onDelta: () => {},
  onResumed: () => {},
  onTrustChanged: () => {},
  onConnectionStatus: () => {},
};

/** 3 members. */
export const INERT_STATUS_CALLBACKS: EpicStatusStreamCallbacks = {
  onSnapshot: () => {},
  onTransition: () => {},
  onConnectionStatus: () => {},
};

/** 6 members. */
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
