import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";

/** PagerDuty as the tests of a bot's proposed trigger read it. */
export const PAGERDUTY_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "pagerduty",
  bindingSchema: {
    scopeKinds: ["service", "all"],
    triggers: [
      { kind: "incident.triggered", label: "Incident triggered" },
      { kind: "incident.escalated", label: "Incident escalated" },
      { kind: "incident.resolved", label: "Incident resolved" },
    ].map((event) => ({
      ...event,
      sender: "system",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: ["serviceIds", "urgencies", "priorityIds"].map((key) => ({
        key,
        type: "string-list",
        required: false,
      })),
    })),
  },
  installs: [{ installKey: "PD1", accountDisplayName: "Acme" }],
};
