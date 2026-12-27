import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";

/**
 * The answers of a bot's PagerDuty triggers for `?settings-triggers=<scene>`:
 * `pagerduty` (none yet), `pagerduty-stored`, `pagerduty-high` (two services,
 * high urgency), `pagerduty-incident` (its answers go to a note, and an
 * incident came at 14:22), `pagerduty-worker` (the same, for the bot's
 * worker), `pagerduty-paused` (the same, switched off),
 * `pagerduty-priorities` (P1 and P2), `pagerduty-differ` (two
 * events with lists of their own), `pagerduty-unread` (a priority filter whose
 * names can't be read), `pagerduty-gone` (one of its services was deleted),
 * `pagerduty-loading`, `pagerduty-load-failed`, `pagerduty-saving` (a save
 * stays under way), `pagerduty-save-failed`, `pagerduty-full` (64 of 70
 * services chosen) and `pagerduty-longest` (all that makes the form tall: a
 * count on two lines, `pagerduty-unread`'s filter and a save that fails).
 */

const INSTALL_KEY = "99999999-9999-4999-8999-999999999999";
const STAMP = "2026-12-12T08:30:00.000Z";
const PAGE_SIZE = 20;

type Triggers = ConnectorBindingDetails["triggers"];

const DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "pagerduty",
  bindingSchema: {
    triggers: [
      event("incident.triggered", "Incident triggered"),
      event("incident.reopened", "Incident reopened"),
      event("incident.acknowledged", "Incident acknowledged"),
      event("incident.escalated", "Incident escalated"),
      event("incident.resolved", "Incident resolved"),
    ],
    scopeKinds: ["service", "all"],
  },
  installs: [{ installKey: INSTALL_KEY, accountDisplayName: "acme" }],
};

const LONG_ACCOUNT: ConnectorTriggerDescriptor = {
  ...DESCRIPTOR,
  installs: [
    { installKey: INSTALL_KEY, accountDisplayName: "acme-production-emea" },
  ],
};

function event(kind: string, label: string) {
  return {
    kind,
    label,
    sender: "system" as const,
    requiresExistingConversation: false,
    addressesBot: false,
    parameters: ["serviceIds", "urgencies", "priorityIds"].map((key) => ({
      key,
      type: "string-list" as const,
      required: false,
    })),
  };
}

function triggered(parameters: Triggers[number]["parameters"]): Triggers {
  return [{ kind: "incident.triggered", parameters }];
}

const TWO_SERVICES = triggered({
  serviceIds: ["PSVC1", "PSVC3"],
  urgencies: ["high"],
});

const STORED: Readonly<Record<string, Triggers>> = {
  "pagerduty-stored": triggered({}),
  "pagerduty-loading": triggered({}),
  "pagerduty-load-failed": triggered({}),
  "pagerduty-full": triggered({
    serviceIds: Array.from(
      { length: 64 },
      (_, index) => `PSVC${String(index + 1)}`,
    ),
  }),
  "pagerduty-high": TWO_SERVICES,
  "pagerduty-incident": TWO_SERVICES,
  "pagerduty-worker": TWO_SERVICES,
  "pagerduty-paused": TWO_SERVICES,
  "pagerduty-saving": TWO_SERVICES,
  "pagerduty-save-failed": TWO_SERVICES,
  "pagerduty-priorities": triggered({ priorityIds: ["PRIO1", "PRIO2"] }),
  "pagerduty-unread": triggered({ priorityIds: ["PRIO1", "PRIO2"] }),
  "pagerduty-longest": triggered({ priorityIds: ["PRIO1", "PRIO2"] }),
  "pagerduty-gone": triggered({ serviceIds: ["PSVC1", "PGONE"] }),
  "pagerduty-differ": [
    { kind: "incident.triggered", parameters: { urgencies: ["high"] } },
    {
      kind: "incident.resolved",
      parameters: { urgencies: ["low"], priorityIds: ["PRIO1"] },
    },
  ],
};

const SERVICE_NAMES = ["checkout-api", "mobile-gateway", "payments", "search"];

const PRIORITIES = ["P1", "P2", "P3", "P4", "P5"].map((label, index) => ({
  key: `PRIO${String(index + 1)}`,
  label,
}));

const PENDING = new Promise<BotConnectorSettingsResult>(() => undefined);

export function pagerDutyTriggerAnswers(input: {
  readonly scene: string;
  readonly botKey: {
    readonly taskId: string;
    readonly botOwnerKey: string;
    readonly botChatId: string;
  };
  readonly viewerId: string;
  /** The worker of the bot that gets the events of `pagerduty-worker`. */
  readonly workerId: string;
}) {
  const { scene } = input;
  const longest = scene === "pagerduty-longest";
  const used = [
    "pagerduty-incident",
    "pagerduty-worker",
    "pagerduty-paused",
  ].includes(scene);
  const details = {
    ...(used && { answers: "a note on the incident" }),
    receiverChatId: scene === "pagerduty-worker" ? input.workerId : null,
    paused: scene === "pagerduty-paused",
    origin: "manual" as const,
    createdByUserId: input.viewerId,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
  let bindings: readonly ConnectorBindingDetails[] = Object.hasOwn(
    STORED,
    scene,
  )
    ? [
        {
          ...input.botKey,
          ...details,
          id: "66666666-6666-4666-8666-666666666666",
          provider: "pagerduty",
          installKey: INSTALL_KEY,
          scopeKey: "all",
          triggers: STORED[scene],
        },
      ]
    : [];
  const named = (
    scene === "pagerduty-full"
      ? Array.from(
          { length: 70 },
          (_, index) => `service-${String(index + 1).padStart(2, "0")}`,
        )
      : SERVICE_NAMES
  ).map((label, index) => ({
    key: `service:PSVC${String(index + 1)}`,
    label,
  }));
  const services = [{ key: "all", label: "All services" }, ...named];

  const options = (
    scopeKind: string,
    cursor: string | undefined,
  ): Promise<BotConnectorSettingsResult> => {
    if (scene === "pagerduty-loading" && scopeKind === "service")
      return PENDING;
    if (scene === "pagerduty-load-failed" && scopeKind === "service")
      return Promise.resolve({ kind: "unavailable" });
    if ((scene === "pagerduty-unread" || longest) && scopeKind === "priority")
      return Promise.resolve({ kind: "not_found" });
    const all = scopeKind === "priority" ? PRIORITIES : services;
    const start = cursor === undefined ? 0 : Number(cursor);
    const end = start + PAGE_SIZE;
    return Promise.resolve({
      kind: "ok",
      answer: {
        op: "options.list",
        page: {
          options: all.slice(start, end),
          nextCursor: end < all.length ? String(end) : null,
        },
      },
    });
  };

  /** Null for a request PagerDuty's world has no say in. */
  return (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> | null => {
    switch (request.op) {
      case "descriptors.list":
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            descriptors: { providers: [longest ? LONG_ACCOUNT : DESCRIPTOR] },
          },
        });
      case "bindings.list":
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            bindings: [...bindings],
            supportsPause: true,
          },
        });
      case "usage.list":
        if (request.part === "github")
          return emptyConnectorUsage(request.environmentId);
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            usage: {
              environmentId: request.environmentId,
              installs: [
                {
                  provider: "pagerduty",
                  installKey: INSTALL_KEY,
                  ownershipGeneration: "88888888-8888-4888-8888-888888888888",
                  complete: true,
                  total: 1,
                  bots: [
                    {
                      ...input.botKey,
                      title: "Incident triage",
                      lastEvent: used
                        ? {
                            at: new Date(
                              new Date().setHours(14, 22, 0, 0),
                            ).toISOString(),
                            deliveryId: "delivery-1",
                          }
                        : null,
                    },
                  ],
                },
              ],
            },
          },
        });
      case "options.list":
        return options(request.query.scopeKind, request.query.cursor);
      case "counts.list": {
        const { scopeKeys, serviceIds } = request.query;
        const some =
          serviceIds === undefined ? { high: 4, low: 27 } : { high: 3, low: 6 };
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            counts: scopeKeys.map((scopeKey) => ({
              scopeKey,
              week: null,
              byLevel: longest ? { high: 1_000, low: 1_000 } : some,
              open: null,
              ...(longest && { orMore: ["byLevel" as const] }),
            })),
          },
        });
      }
      case "bindings.create":
      case "bindings.update": {
        if (scene === "pagerduty-saving" || scene === "pagerduty-adding")
          return PENDING;
        if (scene === "pagerduty-save-failed" || longest)
          return Promise.resolve({ kind: "unavailable" });
        const binding = { ...request.binding, ...details };
        bindings = [...bindings.filter(({ id }) => id !== binding.id), binding];
        return Promise.resolve({
          kind: "ok",
          answer: { op: request.op, binding },
        });
      }
      default:
        return null;
    }
  };
}
