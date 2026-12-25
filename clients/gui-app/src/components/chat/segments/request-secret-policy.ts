import type { SecretHolding } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  isEnvironmentListedSecret,
  isManagedGithubSecret,
} from "@/components/settings/secrets/listed-secrets";
import type {
  EnvironmentSecretPlace,
  SecretEnvironment,
  SecretPlace,
} from "@/hooks/environment/team/use-requested-secret";
import type { SecretReplaceTarget } from "@/hooks/environment/team/use-secret-value-mutations";
import { RESERVED_NAME_CLAUSE } from "@/lib/sandboxes/secrets-page-copy";

/** What an open secret card offers, and the lines under its name. */
export interface SecretCardView {
  readonly lines: readonly string[];
  /** Where a typed value goes on the primary button; null offers no field. */
  readonly save: SecretCardSave | null;
  /** The environment whose saved secret answers the request, unchanged. */
  readonly keep: SecretEnvironment | null;
  /** Something is still being read: the primary button waits. */
  readonly checking: boolean;
  /** A read failed: the card offers to ask again. */
  readonly retry: boolean;
}

export type SecretCardSave =
  | { readonly kind: "this_machine" }
  | { readonly kind: "create"; readonly environment: SecretEnvironment }
  | {
      readonly kind: "replace";
      readonly environment: SecretEnvironment;
      readonly target: SecretReplaceTarget;
    };

const SKIP_ONLY: SecretCardView = {
  lines: [],
  save: null,
  keep: null,
  checking: false,
  retry: false,
};
const CHECKING: SecretCardView = { ...SKIP_ONLY, checking: true };
const PLACE_UNREAD: SecretCardView = {
  ...SKIP_ONLY,
  lines: ["Couldn't check where this is saved."],
  retry: true,
};

function saying(line: string): SecretCardView {
  return { ...SKIP_ONLY, lines: [line] };
}

export function secretCardView(facts: {
  readonly name: string;
  readonly hostId: string | null;
  readonly place: SecretPlace;
  /** Whether the host takes an answer saved in its environment. */
  readonly canTell: boolean;
}): SecretCardView {
  const { name, place } = facts;
  switch (place.kind) {
    case "checking":
      return CHECKING;
    case "unknown":
      return PLACE_UNREAD;
    case "this_machine":
      return {
        ...SKIP_ONLY,
        lines: ["Saved to Settings › Secrets."],
        save: { kind: "this_machine" },
      };
    case "computer_without_secrets":
      return saying(
        `Agents on this computer can't use a secret from ${place.environment.label} yet.`,
      );
    case "environment":
      if (!facts.canTell) return saying("Secrets can't be saved here yet.");
      return environmentView(name, facts.hostId, place);
  }
}

function environmentView(
  name: string,
  hostId: string | null,
  place: EnvironmentSecretPlace,
): SecretCardView {
  const { environment, right, holdings } = place;
  if (holdings === null) {
    if (!place.holdingsFailed) return CHECKING;
    return {
      ...SKIP_ONLY,
      lines: [`Couldn't check whether ${name} is already saved.`],
      retry: true,
    };
  }
  const taken =
    place.host === "sandbox"
      ? takenNameOnSandbox(holdings, name, hostId)
      : takenNameOnComputer(holdings, name, environment);
  if (taken !== null) {
    if (!taken.usable) return saying(taken.line);
    return {
      ...SKIP_ONLY,
      lines: [
        `${name} is already saved in ${environment.label}.`,
        ...(taken.line === null ? [] : [taken.line]),
      ],
      save:
        right === "may" && taken.replace !== null
          ? { kind: "replace", environment, target: taken.replace }
          : null,
      keep: environment,
    };
  }
  switch (right) {
    case "checking":
      return CHECKING;
    case "unknown":
      return PLACE_UNREAD;
    case "refused":
      return saying(
        `Only an Admin or Editor of ${environment.label} can save this.`,
      );
    case "off":
      return saying("Secrets can't be saved here yet.");
    case "elsewhere":
      return saying(
        "Open this chat on your own computer to save this in Personal.",
      );
    case "may":
      return {
        ...SKIP_ONLY,
        lines: [savedToLine(environment, place.reachesComputers)],
        save: { kind: "create", environment },
      };
  }
}

/** Where a new secret goes, and who can read it there. */
function savedToLine(
  environment: SecretEnvironment,
  reachesComputers: boolean,
): string {
  const savedTo = `Saved to ${environment.label} › Secrets for all its sandboxes`;
  return reachesComputers
    ? `${savedTo} and computers. ${readersLine(environment)}`
    : `${savedTo}.`;
}

/** Who can read a secret that the environment's computers get. */
function readersLine(environment: SecretEnvironment): string {
  return environment.personal
    ? "Programs on your computers can read it."
    : "Anyone who can run work on one of its computers can read it.";
}

type TakenName =
  | {
      /** Programs on the host already get the name. */
      readonly usable: true;
      readonly line: string | null;
      /** The key a typed value may replace. */
      readonly replace: SecretReplaceTarget | null;
    }
  | { readonly usable: false; readonly line: string };

/** The protocols whose secrets programs get under the secret's own name. */
const NAMED_FOR_ITSELF: ReadonlySet<string> = new Set([
  "https",
  "http",
  "h2c",
  "h3",
]);

const siteNames = new Intl.ListFormat("en", { type: "conjunction" });

/** Whether programs on a sandbox get `name` as one of the secret's variables. */
function gives(secret: SecretHolding, name: string): boolean {
  return secret.variables.some((variable) => variable.name === name);
}

/** The key a typed value may replace: no sign-in's or connection's own. */
function replaceTargetOf(secret: SecretHolding): SecretReplaceTarget | null {
  return isEnvironmentListedSecret(secret) && !isManagedGithubSecret(secret)
    ? { secretId: secret.id, expectedVersionId: secret.currentVersionId }
    : null;
}

/**
 * What the environment already saves under `name`, for a request from a
 * computer. Whether computers get a secret is the list's own answer. A name
 * another secret gives sandboxes is taken too: the same save reaches them.
 */
function takenNameOnComputer(
  holdings: readonly SecretHolding[],
  name: string,
  environment: SecretEnvironment,
): TakenName | null {
  const named = holdings.find((secret) => secret.name === name);
  if (named === undefined) {
    const source = holdings.find((secret) => gives(secret, name));
    if (source === undefined) return null;
    return {
      usable: false,
      line: `${name} already comes from the secret ${source.name} on sandboxes. The agent can ask under another name.`,
    };
  }
  if (named.computerRelease === "released") {
    return {
      usable: true,
      line: readersLine(environment),
      replace: replaceTargetOf(named),
    };
  }
  return {
    usable: false,
    line: `${keptFromComputersLine(name, named.computerRelease)} The agent can ask under another name.`,
  };
}

function keptFromComputersLine(
  name: string,
  reason: Exclude<SecretHolding["computerRelease"], "released">,
): string {
  switch (reason) {
    case "login_in_parts":
      return `${name} is already used by a login saved in parts, which computers aren't given.`;
    case "not_a_variable":
      return `${name} is already used by a key that isn't one value a program can read.`;
    case "reserved_name":
      return `${name} is already saved, but computers aren't given a name that ${RESERVED_NAME_CLAUSE}.`;
    case "withheld":
      return `${name} is already used by a key this computer isn't given.`;
    // Such as a provider's key, which computers may get in another way.
    case undefined:
      return `${name} is already saved for another use, so it can't be saved here.`;
  }
}

/**
 * What the environment already saves under `name`, for a request from the
 * sandbox `hostId`, or null.
 */
function takenNameOnSandbox(
  holdings: readonly SecretHolding[],
  name: string,
  hostId: string | null,
): TakenName | null {
  const isHeld = (secret: SecretHolding): boolean =>
    secret.heldBy.some((holder) => holder.hostId === hostId);
  const named = holdings.find((secret) => secret.name === name);
  if (named === undefined) {
    const source = holdings.find(
      (secret) => isHeld(secret) && gives(secret, name),
    );
    if (source === undefined) return null;
    return {
      usable: true,
      line: `${name} already comes from the secret ${source.name}.`,
      replace: null,
    };
  }
  if (!isHeld(named)) {
    return {
      usable: false,
      line: `${name} is already used by a key this sandbox isn't given. The agent can ask under another name.`,
    };
  }
  if (named.accessMode === "environment") {
    return {
      usable: true,
      line: sentOnlyTo(named.destinationPatterns ?? []),
      replace: replaceTargetOf(named),
    };
  }
  if (
    gives(named, name) ||
    (named.kind !== "provider" && NAMED_FOR_ITSELF.has(named.protocol))
  ) {
    return {
      usable: true,
      // An older server doesn't say where a key may go.
      line: named.accessMode === undefined ? null : sentOnlyTo(named.hosts),
      replace: null,
    };
  }
  return {
    usable: false,
    line: `${name} is already used for ${named.hosts.length === 0 ? "another login" : siteNames.format(named.hosts)}, and agents aren't given it by that name. The agent can ask under another name.`,
  };
}

function sentOnlyTo(sites: readonly string[]): string | null {
  return sites.length === 0
    ? null
    : `It is sent only to ${siteNames.format(sites)}.`;
}
