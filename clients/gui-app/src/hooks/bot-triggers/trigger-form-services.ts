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
  readonly plural: string;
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
};

export type TriggerParameterChoices = FixedChoices | ListedChoices;

export type TriggerServiceForm = {
  /** What a new trigger starts with, on all places. */
  readonly start: readonly TriggerDraft[];
  /** By parameter key. Any other parameter is typed. */
  readonly choices: Readonly<Record<string, TriggerParameterChoices>>;
  /** The event the service counts, and the parameter it splits the count by. */
  readonly counted: {
    readonly kind: string;
    readonly parameter: string;
  } | null;
};

const PLAIN_FORM: TriggerServiceForm = {
  start: [],
  choices: {},
  counted: null,
};

const SERVICE_FORMS: Partial<Record<ConnectorProviderId, TriggerServiceForm>> =
  {
    linear: {
      start: [],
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
        },
      },
      counted: null,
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
          plural: "rules",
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
        },
      },
      counted: { kind: "issue.created", parameter: "levels" },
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
