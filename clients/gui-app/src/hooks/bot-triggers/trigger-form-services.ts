import {
  readSentryRule,
  sentryRuleById,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import { GITHUB_BOT_COPY } from "@traycer/protocol/environment/connector-github-bot";
import {
  TRAYCER_TRIGGER_KIND,
  TRAYCER_WORK_CHANGES,
  TRAYCER_WORK_TRIGGER_KIND,
  type TraycerWorkChange,
} from "@traycer/protocol/environment/traycer-trigger";
import { HOST_NOTIFICATION_CATEGORIES } from "@traycer/protocol/host/notifications/notification-category";
import {
  ALL_SCOPE,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { NOTIFICATION_CATEGORY_LABELS } from "@/lib/notifications/notification-category";
import {
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITY_LABELS,
} from "@/lib/notifications/notification-severity";

/** One choice of a filter: what a trigger stores, and what a person reads. */
export type TriggerChoice = { readonly value: string; readonly label: string };

/** A filter whose choices never change. All of them ticked is no filter. */
export type FixedChoices = {
  readonly source: "fixed";
  /** The events it filters. */
  readonly events: readonly string[];
  readonly all: string;
  readonly items: readonly TriggerChoice[];
};

/** A filter whose choices the service lists, read under `scopeKind`. */
export type ListedChoices = {
  readonly source: "listed";
  /** The events it filters. */
  readonly events: readonly string[];
  readonly scopeKind: string;
  /** The row that is no filter. */
  readonly any: string;
  /**
   * What the control says once every entry is unticked, while Save waits for
   * a pick. Null where that leaves no filter.
   */
  readonly choose: string | null;
  readonly plural: string;
  /** Whether the list is long enough to be searched. */
  readonly searchable: boolean;
  /** A stored entry that the service no longer lists. */
  readonly gone: string;
  /** A choice that can't start the bot until a person changes the service. */
  readonly unsent: {
    readonly note: string;
    readonly fix: string;
    /** Said in place of `any` when no choice can. */
    readonly none: string;
  } | null;
  readonly store: (option: {
    readonly key: string;
    readonly label: string;
  }) => string;
  /** A stored entry: the option's key, or its label where only that was stored. */
  readonly read: (entry: string) => {
    readonly key: string | null;
    readonly label: string | null;
  };
  /** What to call an option whose name isn't known, by its key. */
  readonly unnamed: (key: string) => string;
  /**
   * The parameter in which the server keeps the ids behind the stored names.
   * They find a choice the service has renamed.
   */
  readonly idsIn?: string;
  /** Whether an entry stored by name matches a choice whatever its case. */
  readonly ignoresCase: boolean;
  /**
   * Set where the event's name leads straight into its choices, "Issues moved
   * to Done": the form says nothing more beside the control, and a row counts
   * the ones it can't name, "1 status".
   */
  readonly afterEvent: { readonly one: string } | null;
};

export type TriggerParameterChoices = FixedChoices | ListedChoices;

/** What each shared filter keeps, by its parameter; null leaves nothing out. */
export type SharedFilterValues = Readonly<
  Record<string, readonly string[] | null>
>;

export type SharedFilterGroup = {
  readonly parameter: string;
} & (
  | { readonly items: readonly TriggerChoice[] }
  /**
   * Only the service can name the choices. Where it doesn't, `on` is said of a
   * stored filter.
   */
  | { readonly items: null; readonly on: string }
);

/**
 * Filters the form shows once, for all of a trigger's events. Every ticked
 * event stores the same.
 */
export type SharedTriggerFilters = {
  /** Several places at once, each stored by its ID, where the trigger has all. */
  readonly places: { readonly parameter: string; readonly most: number };
  readonly groups: readonly SharedFilterGroup[];
  /** Said of a trigger whose events had different places, groups or both. */
  readonly evened: {
    readonly places: string;
    readonly groups: string;
    readonly both: string;
  };
  /**
   * The groups in one line of the trigger's row. `named` are the choices only
   * the service can name; null while they aren't known.
   */
  readonly summary: (
    values: SharedFilterValues,
    named: readonly TriggerChoice[] | null,
  ) => string;
};

export type TriggerServiceForm = {
  /** What a new trigger starts with, on all places. */
  readonly start: readonly TriggerDraft[];
  /** By parameter key. Any other parameter is typed. */
  readonly choices: Readonly<Record<string, TriggerParameterChoices>>;
  /**
   * The app's own names for events, in the order they are listed. Any other
   * event keeps the service's name, after these.
   */
  readonly events: readonly {
    readonly kind: string;
    readonly label: string;
  }[];
  /** The event the service counts, and the parameter it splits the count by. */
  readonly counted: {
    readonly kind: string;
    readonly parameter: string;
  } | null;
  /** Events only a trigger that has them already is offered. */
  readonly retired: readonly string[];
  /** Said of a place the service no longer lists. Null says nothing. */
  readonly placeGone: ((place: string) => string) | null;
  readonly shared?: SharedTriggerFilters;
};

const URGENCIES: readonly TriggerChoice[] = [
  { value: "high", label: "High" },
  { value: "low", label: "Low" },
];

/** What a priority filter stores for incidents without one. */
export const NO_PRIORITY: TriggerChoice = {
  value: "none",
  label: "No priority",
};

/** As in "High and low urgency · P1, P2 and no priority". */
function pagerDutySummary(
  values: SharedFilterValues,
  priorities: readonly TriggerChoice[] | null,
): string {
  const urgencies = (
    values.urgencies ?? URGENCIES.map(({ value }) => value)
  ).map(
    (value) => URGENCIES.find((item) => item.value === value)?.label ?? value,
  );
  const urgency = inWords(
    urgencies.map((label, index) =>
      index === 0 ? label : label.toLowerCase(),
    ),
  );
  return [
    `${urgency} urgency`,
    ...(values.priorityIds === null
      ? []
      : [priorityWords(values.priorityIds, priorities) ?? "Priority filter"]),
  ].join(" · ");
}

function priorityWords(
  kept: readonly string[],
  priorities: readonly TriggerChoice[] | null,
): string | null {
  const named = (priorities ?? []).filter(({ value }) => kept.includes(value));
  if (named.length < kept.length) return null;
  return inWords(
    named.map(({ value, label }, index) =>
      value === NO_PRIORITY.value && index > 0 ? label.toLowerCase() : label,
    ),
  );
}

/** "P1", "P1 and P2", "P1, P2 and P3". */
function inWords(items: readonly string[]): string {
  const last = items.slice(-1);
  const rest = items.slice(0, -1);
  return rest.length === 0
    ? last.join("")
    : `${rest.join(", ")} and ${last.join("")}`;
}

const WORK_CHANGE_LABELS: Readonly<Record<TraycerWorkChange, string>> = {
  delivered: "Delivered",
  revised: "Revised",
  reported: "Reported",
};

const PLAIN_FORM: TriggerServiceForm = {
  start: [],
  choices: {},
  events: [],
  counted: null,
  retired: [],
  placeGone: null,
};

const SERVICE_FORMS: Partial<Record<ConnectorProviderId, TriggerServiceForm>> =
  {
    linear: {
      ...PLAIN_FORM,
      choices: {
        statusNames: {
          source: "listed",
          events: ["issue.status_changed"],
          scopeKind: "status",
          any: "Any status",
          plural: "statuses",
          gone: "Status no longer in Linear",
          unsent: null,
          store: ({ label }) => label,
          // The server lists a status under its name in lower case.
          read: (entry) => ({ key: entry.trim().toLowerCase(), label: entry }),
          unnamed: (key) => key,
          idsIn: "stateIds",
          choose: "Choose statuses",
          searchable: false,
          ignoresCase: false,
          afterEvent: null,
        },
      },
    },
    sentry: {
      start: [{ kind: "issue.created", parameters: {} }],
      choices: {
        levels: {
          source: "fixed",
          events: ["issue.created", "issue.regressed"],
          all: "All levels",
          items: [
            { value: "fatal", label: "Fatal" },
            { value: "error", label: "Error" },
            { value: "warning", label: "Warning" },
            { value: "info", label: "Info" },
            { value: "debug", label: "Debug" },
          ],
        },
        rules: {
          source: "listed",
          events: ["alert.triggered"],
          scopeKind: "alert",
          any: "Any rule",
          choose: null,
          plural: "rules",
          searchable: false,
          gone: "Rule no longer in Sentry",
          unsent: {
            note: "Not sent to Traycer",
            fix: "Add Traycer in Sentry",
            none: "No rule sends to Traycer",
          },
          // The server lists a rule under `id:<id>`, a saved entry without its name.
          store: ({ key, label }) => {
            const { id } = readSentryRule(key);
            return id === null ? label : sentryRuleById(id, label);
          },
          read: (entry) => {
            const { id, name } = readSentryRule(entry);
            return { key: id === null ? null : `id:${id}`, label: name };
          },
          unnamed: (key) => `Rule ${readSentryRule(key).id ?? key}`,
          ignoresCase: false,
          afterEvent: null,
        },
      },
      events: [],
      counted: { kind: "issue.created", parameter: "levels" },
      retired: [],
      placeGone: null,
    },
    github: {
      ...PLAIN_FORM,
      // GitHub sends it beside the failed check that caused it.
      retired: ["check_suite_failed"],
      placeGone: GITHUB_BOT_COPY.notConnected,
    },
    jira: {
      ...PLAIN_FORM,
      start: [{ kind: "issue.created", parameters: {} }],
      choices: {
        assigneeAccountIds: {
          source: "listed",
          events: ["issue.assigned"],
          scopeKind: "assigneeAccountIds",
          any: "Anyone",
          choose: "Choose people",
          plural: "people",
          searchable: true,
          gone: "Person no longer in Jira",
          unsent: null,
          // Stored by account id, which no person is ever shown.
          store: ({ key }) => key,
          read: (entry) => ({ key: entry, label: null }),
          unnamed: () => "Someone in Jira",
          ignoresCase: false,
          afterEvent: { one: "person" },
        },
        toStatuses: {
          source: "listed",
          events: ["issue.transitioned"],
          scopeKind: "toStatuses",
          any: "Any status",
          choose: "Choose statuses",
          plural: "statuses",
          searchable: true,
          gone: "Status no longer in Jira",
          unsent: null,
          // Jira matches a status by its name, whatever its case.
          store: ({ label }) => label,
          read: (entry) => ({ key: null, label: entry }),
          unnamed: (key) => key,
          ignoresCase: true,
          afterEvent: { one: "status" },
        },
      },
      events: [
        { kind: "issue.created", label: "New issues" },
        { kind: "issue.assigned", label: "Issues assigned to" },
        { kind: "issue.transitioned", label: "Issues moved to" },
      ],
    },
    pagerduty: {
      ...PLAIN_FORM,
      start: pagerDutyTriggers(null),
      shared: {
        places: { parameter: "serviceIds", most: 64 },
        groups: [
          { parameter: "urgencies", items: URGENCIES },
          {
            parameter: "priorityIds",
            items: null,
            on: "A priority filter is on",
          },
        ],
        evened: {
          places: "Services now apply to every event",
          groups: "Urgency and priority now apply to every event",
          both: "Services, urgency and priority now apply to every event",
        },
        summary: pagerDutySummary,
      },
    },
    // Its form is never drawn. A row and a card say these filters.
    traycer: {
      ...PLAIN_FORM,
      choices: {
        kinds: {
          source: "fixed",
          events: [TRAYCER_TRIGGER_KIND],
          all: "All kinds",
          items: NOTIFICATION_SEVERITIES.map((value) => ({
            value,
            label: NOTIFICATION_SEVERITY_LABELS[value],
          })),
        },
        categories: {
          source: "fixed",
          events: [TRAYCER_TRIGGER_KIND],
          all: "All categories",
          items: HOST_NOTIFICATION_CATEGORIES.map((value) => ({
            value,
            label: NOTIFICATION_CATEGORY_LABELS[value],
          })),
        },
        changes: {
          source: "fixed",
          events: [TRAYCER_WORK_TRIGGER_KIND],
          all: "All changes",
          items: TRAYCER_WORK_CHANGES.map((value) => ({
            value,
            label: WORK_CHANGE_LABELS[value],
          })),
        },
      },
    },
  };

/** New incidents, at either urgency, on the service that was pressed. */
export function pagerDutyTriggers(
  serviceId: string | null,
): readonly TriggerDraft[] {
  return [
    {
      kind: "incident.triggered",
      parameters: serviceId === null ? {} : { serviceIds: [serviceId] },
    },
  ];
}

/** The kind a service's places are listed by. */
export function placeKind(descriptor: ConnectorBindingSchema): string {
  const kinds = descriptor.scopeKinds;
  return kinds.find((kind) => kind !== ALL_SCOPE) ?? kinds.at(0) ?? "";
}

/** What a service calls the places a trigger can listen to. */
export function scopeLabels(kind: string) {
  switch (kind) {
    case "project":
      return {
        name: "Project",
        prompt: "Choose a project",
        plural: "projects",
      };
    case "repo":
      return {
        name: "Repository",
        prompt: "Choose a repository",
        plural: "repositories",
      };
    case "team":
      return { name: "Team", prompt: "Choose a team", plural: "teams" };
    case "service":
      return {
        name: "Service",
        prompt: "Choose a service",
        plural: "services",
      };
    default:
      return { name: "Scope", prompt: "Choose a scope", plural: "scopes" };
  }
}

/** What a trigger on every place of a service says. */
export function allPlacesLabel(descriptor: ConnectorBindingSchema): string {
  return (
    descriptor.mentionScope?.label ??
    `All ${scopeLabels(placeKind(descriptor)).plural}`
  );
}

export function triggerServiceForm(
  provider: ConnectorProviderId | null,
): TriggerServiceForm {
  return (
    (provider === null ? undefined : SERVICE_FORMS[provider]) ?? PLAIN_FORM
  );
}

/** A service's events as this app lists and names them. */
export function formEvents(
  provider: ConnectorProviderId,
  definitions: ConnectorBindingSchema["triggers"],
): ConnectorBindingSchema["triggers"] {
  const { events } = triggerServiceForm(provider);
  const at = (kind: string): number => {
    const index = events.findIndex((event) => event.kind === kind);
    return index === -1 ? events.length : index;
  };
  return definitions
    .map((definition) => ({
      ...definition,
      label: events.at(at(definition.kind))?.label ?? definition.label,
    }))
    .sort((left, right) => at(left.kind) - at(right.kind));
}

/**
 * False while a list the person emptied waits for a pick: the service reads
 * an empty list as no filter at all.
 */
export function everyListPicked(
  provider: ConnectorProviderId,
  triggers: readonly TriggerDraft[],
): boolean {
  const { choices, shared } = triggerServiceForm(provider);
  if (shared !== undefined && placesEmptied(shared, triggers)) return false;
  return triggers.every(({ parameters }) =>
    Object.entries(parameters).every(([key, value]) => {
      const choice = Object.hasOwn(choices, key) ? choices[key] : null;
      return !(
        choice?.source === "listed" &&
        choice.choose !== null &&
        Array.isArray(value) &&
        value.length === 0
      );
    }),
  );
}

/**
 * Stored triggers with each fixed choice in the case the service compares it
 * by: a value typed as "Error" is the choice "error".
 */
export function withKnownChoices(
  provider: ConnectorProviderId,
  triggers: readonly TriggerDraft[],
): readonly TriggerDraft[] {
  const { choices } = triggerServiceForm(provider);
  return triggers.map((trigger) => ({
    ...trigger,
    parameters: Object.fromEntries(
      Object.entries(trigger.parameters).map(([key, stored]) => {
        const known = Object.hasOwn(choices, key) ? choices[key] : null;
        return known?.source === "fixed" && Array.isArray(stored)
          ? [
              key,
              [
                ...new Set(
                  stored.map((value) =>
                    typeof value === "string"
                      ? knownChoice(known, value)
                      : value,
                  ),
                ),
              ],
            ]
          : [key, stored];
      }),
    ),
  }));
}

/** The value of the choice a typed entry means, or the entry as it is. */
export function knownChoice(
  { items }: Pick<FixedChoices, "items">,
  entry: string,
): string {
  const typed = entry.trim().toLowerCase();
  return items.find((item) => item.value === typed)?.value ?? entry;
}

/** What a filter keeps; null when it leaves nothing out, as an empty list does. */
export function storedList(
  value: TriggerDraft["parameters"][string] | undefined,
): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const stored = value.filter((item) => typeof item === "string");
  return stored.length === 0 ? null : stored;
}

/** Whether a draft holds a list of places the person emptied. */
export function placesEmptied(
  { places }: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
): boolean {
  return triggers.some(({ parameters }) => {
    const chosen = parameters[places.parameter];
    return Array.isArray(chosen) && chosen.length === 0;
  });
}

/** The parameters the form writes the same on every event. */
export function sharedParameters(
  shared: SharedTriggerFilters,
): readonly string[] {
  return [
    shared.places.parameter,
    ...shared.groups.map(({ parameter }) => parameter),
  ];
}
