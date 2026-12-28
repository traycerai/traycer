import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";

const TIMES: ConnectorBindingSchema["triggers"][number]["parameters"] = [
  { key: "debounceMs", type: "number", required: false },
  { key: "maxWaitMs", type: "number", required: false },
  { key: "throttleMs", type: "number", required: false },
];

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
        ...TIMES,
      ],
    },
    {
      kind: "work",
      label: "Work item",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [
        { key: "startedByMe", type: "boolean", required: false },
        { key: "taskIds", type: "string-list", required: false },
        { key: "changes", type: "string-list", required: false },
        ...TIMES,
      ],
    },
    {
      kind: "task.created",
      label: "Task created",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: TIMES,
    },
  ],
};
