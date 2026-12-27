/**
 * PagerDuty's trigger form as the server describes it, over a server that
 * refuses what the real one refuses.
 */
import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBindingWrite,
  ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  createServer,
  only,
  placeControl,
  single,
  stored,
  type Server,
  type ServerState,
} from "./bot-triggers-test-support";

type Triggers = ConnectorBindingWrite["triggers"];

const FILTERS = ["serviceIds", "urgencies", "priorityIds"];

function incidentEvent(
  kind: string,
  label: string,
): ConnectorBindingSchema["triggers"][number] {
  return {
    kind,
    label,
    sender: "system",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters: FILTERS.map((key) => ({
      key,
      type: "string-list",
      required: false,
    })),
  };
}

export const PAGERDUTY: BotTriggerServiceAdvertisement = {
  provider: "pagerduty",
  installKey: "P1",
  accountName: "acme",
  connected: true,
  descriptor: {
    scopeKinds: ["service", "all"],
    triggers: [
      incidentEvent("incident.triggered", "Incident triggered"),
      incidentEvent("incident.reopened", "Incident reopened"),
      incidentEvent("incident.acknowledged", "Incident acknowledged"),
      incidentEvent("incident.escalated", "Incident escalated"),
      incidentEvent("incident.resolved", "Incident resolved"),
    ],
  },
};

export const SERVICES = [
  { key: "all", label: "All services" },
  { key: "service:PCHECK", label: "checkout-api" },
  { key: "service:PPAY", label: "payments" },
  { key: "service:PSEARCH", label: "search" },
];

export function pagerDutyRow(
  id: string,
  scopeKey: string,
  triggers: Triggers,
): ConnectorBindingDetails {
  return stored({
    id,
    provider: "pagerduty",
    installKey: "P1",
    scopeKey,
    triggers,
  });
}

export type CountsQuery = Extract<
  BotConnectorSettingsRequest,
  { op: "counts.list" }
>["query"];

/** What PagerDuty itself is asked for; null where it can't be read. */
export type PagerDutyReads = {
  readonly priorities:
    | readonly { readonly key: string; label: string }[]
    | null;
  readonly week:
    | ((query: CountsQuery) => Omit<ConnectorScopeCounts, "scopeKey">)
    | null;
};

export const PRIORITIES = [
  { key: "PRIO1", label: "P1" },
  { key: "PRIO2", label: "P2" },
  { key: "PRIO3", label: "P3" },
];

/** A server whose PagerDuty account names no priority and counts nothing. */
export function pagerDutyServer(init: Partial<ServerState>): Server {
  return readPagerDutyServer(init, { priorities: null, week: null });
}

/** Refuses a write as the server does, before anything is stored. */
export function readPagerDutyServer(
  init: Partial<ServerState>,
  reads: PagerDutyReads,
): Server {
  return createServer({
    options: SERVICES,
    intercept: (request) => {
      if (
        (request.op === "bindings.create" ||
          request.op === "bindings.update") &&
        isRefused(request.binding.triggers)
      )
        return Promise.resolve({ kind: "invalid" });
      if (
        request.op === "options.list" &&
        request.query.scopeKind === "priority"
      )
        return Promise.resolve(prioritiesAnswer(reads.priorities));
      if (request.op === "counts.list")
        return Promise.resolve(weekAnswer(reads.week, request.query));
      return null;
    },
    ...init,
  });
}

function prioritiesAnswer(
  priorities: PagerDutyReads["priorities"],
): BotConnectorSettingsResult {
  return priorities === null
    ? { kind: "unavailable" }
    : {
        kind: "ok",
        answer: {
          op: "options.list",
          page: { options: [...priorities], nextCursor: null },
        },
      };
}

function weekAnswer(
  week: PagerDutyReads["week"],
  query: CountsQuery,
): BotConnectorSettingsResult {
  return week === null
    ? { kind: "unavailable" }
    : {
        kind: "ok",
        answer: {
          op: "counts.list",
          counts: query.scopeKeys.map((scopeKey) => ({
            scopeKey,
            ...week(query),
          })),
        },
      };
}

function isRefused(triggers: Triggers): boolean {
  const filterOf = (trigger: Triggers[number], key: string): string => {
    const value = trigger.parameters[key];
    return JSON.stringify(Array.isArray(value) ? [...value].sort() : []);
  };
  const differ = ["urgencies", "priorityIds"].some(
    (key) => new Set(triggers.map((item) => filterOf(item, key))).size > 1,
  );
  const repeated =
    new Set(
      triggers.map((item) =>
        [item.kind, ...FILTERS.map((key) => filterOf(item, key))].join(),
      ),
    ).size < triggers.length;
  const tooMany = triggers.some(({ parameters }) =>
    Object.values(parameters).some(
      (value) => Array.isArray(value) && value.length > 64,
    ),
  );
  return triggers.length === 0 || differ || repeated || tooMany;
}

/** The one write of `op`, with its place. */
export async function sentWrite(
  server: Server,
  op: "bindings.create" | "bindings.update",
): Promise<Pick<ConnectorBindingWrite, "scopeKey" | "triggers">> {
  await waitFor(() => {
    expect(only(server, op)).toHaveLength(1);
  });
  const { scopeKey, triggers } = single(only(server, op)).binding;
  return { scopeKey, triggers };
}

export async function tick(user: UserEvent, name: string): Promise<void> {
  await user.click(screen.getByRole("checkbox", { name }));
}

/** Opens the list of services. */
export async function openServices(user: UserEvent): Promise<void> {
  await user.click(placeControl("pagerduty"));
  await screen.findByRole("listbox", { name: "services" });
}
