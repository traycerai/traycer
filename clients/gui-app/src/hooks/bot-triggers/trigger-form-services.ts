import {
  readSentryRule,
  sentryRuleById,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import {
  ALL_SCOPE,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";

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
};

const PLAIN_FORM: TriggerServiceForm = {
  start: [],
  choices: {},
  events: [],
  counted: null,
};

const SERVICE_FORMS: Partial<Record<ConnectorProviderId, TriggerServiceForm>> =
  {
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
    },
    jira: {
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
      counted: null,
    },
  };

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
  const { choices } = triggerServiceForm(provider);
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
          ? [key, [...new Set(stored.map((value) => knownValue(known, value)))]]
          : [key, stored];
      }),
    ),
  }));
}

type TriggerScalar = string | number | boolean | null;

function knownValue(
  choices: FixedChoices,
  value: TriggerScalar,
): TriggerScalar {
  return typeof value === "string" ? knownChoice(choices, value) : value;
}

/** The value of the choice a typed entry means, or the entry as it is. */
export function knownChoice({ items }: FixedChoices, entry: string): string {
  const typed = entry.trim().toLowerCase();
  return items.find((item) => item.value === typed)?.value ?? entry;
}
