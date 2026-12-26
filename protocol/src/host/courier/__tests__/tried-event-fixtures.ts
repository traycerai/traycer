import type { TriedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";

export const TRIED_INCIDENT: TriedEvent = {
  id: "Q1RETRY",
  title: "Payments webhook retries",
  at: Date.UTC(2026, 11, 24, 9, 40),
  level: "High",
  place: "payments",
  url: "https://acme.pagerduty.com/incidents/Q1RETRY",
  provider: "pagerduty",
};
