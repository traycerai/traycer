import type {
  ModelProviderAuthMethod,
  ModelProviderEntry,
  ModelProviderPrompt,
  ModelProviderSource,
  ProviderModelProvidersCapabilities,
} from "@traycer/protocol/host/provider-native-schemas";

/**
 * The rules the Model Providers tab and its connect dialog render FROM, kept
 * out of both components so they can be exercised directly - and so neither
 * file exports a non-component (which costs the whole module its fast refresh).
 */

/**
 * Connected first, then everything else, each half alphabetical.
 *
 * ONE list rather than a "connected" section above a "catalog" section. The two
 * sections read better on a mock and worse in use: search would either have to
 * run twice or be scoped to the catalog half, and a connected provider would
 * then be the one row a search for its name could not find. Sorting carries the
 * same "what you already did comes first" meaning with one list, one search and
 * one empty state.
 */
export function sortModelProviderEntries(
  entries: readonly ModelProviderEntry[],
): readonly ModelProviderEntry[] {
  return [...entries].sort((left, right) => {
    if (left.connected !== right.connected) return left.connected ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

/**
 * Where the credential in effect comes from, as a badge - in the upstream app's
 * own vocabulary, so a row reads the same in both places.
 *
 * Keep API key badges short. {@link sourceBadgeHint} explains that the
 * provider stores the key in its own credential store.
 *
 * `config` splits on `configDeclaredCustom` - the host's copy of upstream's
 * `T(id)` predicate, true for a provider the user DECLARED in the config file
 * (`@ai-sdk/openai-compatible` plus a non-empty model map) rather than merely
 * credentialed there. Same source, two very different rows: one the user owns
 * end to end, one that just happens to be keyed from a file.
 */
export function sourceBadgeLabel(
  source: ModelProviderSource,
  configDeclaredCustom: boolean,
): string {
  switch (source) {
    case "api":
      return "API key";
    case "env":
      return "Shell variable";
    case "config":
      return configDeclaredCustom ? "Custom" : "Config";
    case "custom":
      return "Custom";
  }
}

export function sourceBadgeHint(
  source: ModelProviderSource,
  providerLabel: string,
  configDeclaredCustom: boolean,
): string {
  switch (source) {
    case "api":
      return `This key is stored in ${providerLabel}'s own credential store, shared with its CLI, and can be removed from here.`;
    case "env":
      return "This credential comes from a shell variable, so it's managed outside Traycer.";
    case "config":
      return configDeclaredCustom
        ? `You declared this provider in ${providerLabel}'s config file, with its own base URL and models.`
        : `This credential comes from a ${providerLabel} config file, so it's managed outside Traycer.`;
    case "custom":
      return `This provider is loaded by a custom ${providerLabel} loader.`;
  }
}

/**
 * What a user should know before signing a provider in that ALREADY has a
 * credential from somewhere else - or null when there is nothing to warn about.
 *
 * Keep Connect available so users can prepare a stored credential for
 * when the overriding shell variable is unset.
 *
 * The precedence is real - observed live, an account holding a stored `openai`
 * OAuth credential still reports `source: "env"` while OPENAI_API_KEY is
 * exported.
 *
 * So the row keeps its Connect button and the dialog says this instead.
 */
export function credentialPrecedenceNotice(
  source: ModelProviderSource | null,
  providerLabel: string,
): string | null {
  switch (source) {
    case "env":
      // The client lacks the variable name, so avoid guessing it.
      return "A shell variable on this host already provides this credential, and it takes precedence - what you save here will not take effect until that variable is unset.";
    case "config":
      // Possessive rather than "A/An {label}": the article cannot be derived
      // from an arbitrary provider name, and "A OpenCode config file" is what
      // interpolating one blindly produces.
      return `${providerLabel}'s own config file already provides this credential and takes precedence. What you save here will not take effect until it is removed there.`;
    case "custom":
      return "This provider is loaded by a custom loader, which may already supply its credential.";
    case "api":
    case null:
      return null;
  }
}

/**
 * A confirmation code lifted out of a provider's OAuth `instructions`, or null
 * when the text does not contain one worth isolating.
 *
 * The `auto` arm of some flows asks the user to READ a short code off our
 * screen and type it into the browser, so it wants to be a copyable field
 * rather than a sentence. Upstream extracts it as `instructions.split(":")
 * .pop().trim()` and shows that in a read-only copyable input.
 *
 * That rule alone is lossy and we deliberately do not copy it: instruction text
 * routinely contains a URL, and splitting `"Visit https://example.test/device
 * and enter ABCD-1234"` on `:` yields `"//example.test/device and enter
 * ABCD-1234"` - a confident, wrong "code". So the tail has to LOOK like a code
 * before we present it as one, and anything else degrades to showing the whole
 * instruction string, which is what the panel rendered before this existed.
 *
 * "Looks like a code" is deliberately narrow: one whitespace-free run of
 * alphanumerics and dashes. A URL tail fails it on `/` or `.`, and a trailing
 * sentence fails it on the spaces.
 */
const CONFIRMATION_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{2,31}$/;

export function extractConfirmationCode(
  instructions: string | null,
): string | null {
  if (instructions === null) return null;
  const start = instructions.lastIndexOf(":") + 1;
  const candidate = instructions.slice(start).trim();
  return CONFIRMATION_CODE_PATTERN.test(candidate) ? candidate : null;
}

/**
 * One selectable way to sign in.
 *
 * The plain API-key path is a choice with `methodIndex: null` rather than a
 * separate mode: it is what the host means by "no advertised method applies",
 * and modelling it as a peer of the advertised methods is what lets one picker,
 * one form and one submit path cover every provider in the catalog.
 */
export type ConnectChoice = {
  readonly id: string;
  readonly label: string;
  readonly methodIndex: number | null;
  readonly kind: "api" | "oauth";
  readonly prompts: readonly ModelProviderPrompt[];
  /** Null when this choice is usable; a reason when it is shown disabled. */
  readonly unavailableReason: string | null;
};

/**
 * The choices a provider offers, and why some of them are shown but disabled.
 *
 * One gate: the capability `actions` list. The host says which verbs it will
 * accept, and a missing one is shown unavailable rather than hidden, because
 * "this provider offers OAuth, but not from here" is a fact the user is
 * entitled to and silently dropping the row would read as the provider not
 * having it.
 *
 * SYNTHESIS LIVES HOST-SIDE. When `/provider/auth` advertises nothing for a
 * provider, the host puts a generic `{type: "api", label: "API key"}` method in
 * `methods[]` - so every row arrives with at least one method and this function
 * only ever maps what it was given.
 *
 * An empty `methods` therefore means the HOST offered nothing, not that we
 * forgot to add something - the caller renders the honest empty state.
 */
export function connectChoicesFor(
  entry: ModelProviderEntry,
  capabilities: ProviderModelProvidersCapabilities,
): readonly ConnectChoice[] {
  const canConnect = capabilities.actions.includes("connect");
  const canOauth = capabilities.actions.includes("oauth");
  const choices: ConnectChoice[] = [];
  entry.methods.forEach((method, index) => {
    choices.push({
      id: `method-${index}`,
      label: method.label,
      methodIndex: index,
      kind: method.type,
      prompts: method.prompts,
      unavailableReason: unavailableReasonFor(method, {
        canConnect,
        canOauth,
      }),
    });
  });
  return choices;
}

function unavailableReasonFor(
  method: ModelProviderAuthMethod,
  gates: { readonly canConnect: boolean; readonly canOauth: boolean },
): string | null {
  if (method.type === "oauth") {
    return gates.canOauth
      ? null
      : "Browser sign-in isn't available on this host.";
  }
  return gates.canConnect
    ? null
    : "Saving an API key isn't available on this host.";
}

/** The choice a freshly opened dialog starts on: the first usable one. */
export function initialConnectChoiceId(
  choices: readonly ConnectChoice[],
): string {
  const usable = choices.find((choice) => choice.unavailableReason === null);
  return usable?.id ?? choices.at(0)?.id ?? "";
}
