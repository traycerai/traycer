import type { SecretHolding } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  isEnvironmentListedSecret,
  isManagedGithubSecret,
} from "@/components/settings/secrets/listed-secrets";
import type {
  SecretEnvironment,
  SecretPlace,
} from "@/hooks/environment/team/use-requested-secret";
import type { SecretReplaceTarget } from "@/hooks/environment/team/use-secret-value-mutations";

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
  readonly environmentSecretsUsable: boolean | null;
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
    case "computer":
      return saying(
        facts.environmentSecretsUsable === true
          ? "Update Traycer to answer this request."
          : `Agents on this computer can't use a secret from ${place.environment.label} yet.`,
      );
    case "sandbox":
      if (!facts.canTell) return saying("Secrets can't be saved here yet.");
      return sandboxView(name, facts.hostId, place);
  }
}

function sandboxView(
  name: string,
  hostId: string | null,
  place: Extract<SecretPlace, { kind: "sandbox" }>,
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
  const taken = takenNameOf(holdings, name, hostId);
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
        lines: [
          `Saved to ${environment.label} › Secrets for all its sandboxes.`,
        ],
        save: { kind: "create", environment },
      };
  }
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

/** What the environment already saves under `name`, or null. */
function takenNameOf(
  holdings: readonly SecretHolding[],
  name: string,
  hostId: string | null,
): TakenName | null {
  const isHeld = (secret: SecretHolding): boolean =>
    secret.heldBy.some((holder) => holder.hostId === hostId);
  const gives = (secret: SecretHolding): boolean =>
    secret.variables.some((variable) => variable.name === name);
  const named = holdings.find((secret) => secret.name === name);
  if (named === undefined) {
    const source = holdings.find((secret) => isHeld(secret) && gives(secret));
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
      replace:
        isEnvironmentListedSecret(named) && !isManagedGithubSecret(named)
          ? { secretId: named.id, expectedVersionId: named.currentVersionId }
          : null,
    };
  }
  if (
    gives(named) ||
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
