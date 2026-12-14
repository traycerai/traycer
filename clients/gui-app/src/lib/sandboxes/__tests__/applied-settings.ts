import { environmentStatusResponseSchemaV11 } from "@traycer/protocol/host/environment-schemas";

export const appliedSettings = environmentStatusResponseSchemaV11.parse({
  principal: { kind: "personal" },
  reachability: "connected",
  bindingGeneration: 1,
  desiredRevision: 1,
  receivedRevision: 1,
  appliedRevision: 1,
  receiptAgeMs: 0,
  remoteAccess: "on",
  pendingUploads: [],
  setup: null,
  items: [],
  sandboxSettingsOperationId: "applied",
});
