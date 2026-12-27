import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";

/** Traycer's triggers as the server describes them. */
export const TRAYCER_EVENTS: ConnectorBindingSchema = {
  scopeKinds: ["all"],
  triggers: [
    {
      kind: "notification",
      label: "Notification",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [
        { key: "startedByMe", type: "boolean", required: false },
        { key: "taskIds", type: "string-list", required: false },
        { key: "kinds", type: "string-list", required: false },
        { key: "categories", type: "string-list", required: false },
        { key: "debounceMs", type: "number", required: false },
        { key: "maxWaitMs", type: "number", required: false },
        { key: "throttleMs", type: "number", required: false },
      ],
    },
  ],
};
