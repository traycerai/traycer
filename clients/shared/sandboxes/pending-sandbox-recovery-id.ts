import { v5 as uuidv5 } from "uuid";

/** The saved recovery draft remains addressable after its pending record is removed. */
export function pendingSandboxRecoveryDraftId(id: string): string {
  return uuidv5(`pending-sandbox-send:${id}:recovered`, uuidv5.URL);
}

/** A handed stage is keyed by its originating pending send. */
export const PENDING_SEND_SURFACE_PREFIX = "pending-send:";
