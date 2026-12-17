import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";

/** The installed record, status and artifact subscriptions. */
export type EpicAdapterArm = "lanes";

/** A live read of a connection's negotiated stream support. */
export type EpicMethodSupportReader = (method: string) => StreamMethodSupport;
