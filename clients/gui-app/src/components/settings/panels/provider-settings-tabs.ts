import type { ProviderSettingsTab } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";

/**
 * A tab the detail pane can render. Every wire tab, plus `account` — which is
 * CLIENT-ONLY and deliberately never added to `providerSettingsTabSchema`.
 *
 * The API key and the profile/limits surfaces answer different questions
 * ("how does this provider authenticate?" vs "which account is running, and
 * how much of it is left?"), and a provider can support either without the
 * other: amp advertises no `usage` tab at all yet takes an API key, while
 * claude-code has profiles and limits but no key field. One shared tab meant
 * whichever half a provider lacked left a hole in it.
 *
 * Client-only because the wire enum is a compatibility surface, not a UI list:
 * `supportedTabs` rides `nativeCapabilities`, which released clients decode
 * through a single `.catch(DEFAULT_PROVIDER_NATIVE_CAPABILITIES)` over the
 * whole object — an id an older client cannot parse fails the enum and drops
 * MCP/Plugins/Skills with it. Nothing about "does this provider take an API
 * key?" needs the host to say so anyway; `state.apiKey.supported` already does.
 */
export type ProviderTabKey = ProviderSettingsTab | "account" | "permissions";

/**
 * Stable display order for the provider detail tab bar. Unsupported tabs are
 * filtered out per provider by {@link supportedTabsFor}.
 *
 * Account and Profiles & Limits lead: they are what people open Providers to
 * do (sign in, switch profile, check remaining quota). CLI & Args is rarer
 * setup and sits after them. The first *supported* tab is also the default
 * selection ({@link supportedTabsFor} keeps this order), so a provider with
 * neither account nor usage still opens on a sensible first tab (env, mcp, …).
 *
 * `modelProviders` sits after `env` and before the three inventory tabs, for
 * two reasons. It is CONFIGURATION - which upstream models this provider can
 * reach at all - rather than an inventory of things installed into it, so it
 * belongs with the other configuration tabs. And placing it there cannot move
 * any provider's DEFAULT tab: every provider that advertises it also advertises
 * `general` and `env`, which come first.
 *
 * `permissions` - client-only, like `account` - sits after `env`, with the
 * other configuration tabs: who reviews this provider's commands in Auto mode
 * is configuration about the provider, not an inventory. It is drawn for
 * every provider once the host supports auto mode at all, so a user looking
 * for "permissions" finds the answer on every provider - a switch where the
 * provider has a classifier of its own, a read-only line where it does not.
 * After `env` rather than after `general` so it cannot become a provider's
 * DEFAULT tab: amp and cursor advertise `env` without `general`, and a tab
 * that every provider gets must not displace the one the provider asked for.
 */
export const PROVIDER_TAB_ORDER: readonly ProviderTabKey[] = [
  "account",
  "usage",
  "general",
  "env",
  "permissions",
  "modelProviders",
  "mcp",
  "plugins",
  "skills",
];

/**
 * Everything {@link supportedTabsFor} needs, and nothing else - so the rule can
 * be exercised without constructing a whole `ProviderCliState` (or rendering
 * the panel) just to ask which tabs a provider should show.
 *
 * Carries no `providerId` on purpose. It used to, for the sole benefit of the
 * `hidesCliCandidates` id check below; keeping it once that check went would
 * leave an unread field sitting here as an invitation to write the next
 * per-provider rule against an id instead of a fact.
 */
export interface ProviderTabInputs {
  readonly apiKeySupported: boolean;
  /** `nativeCapabilities.supportedTabs` as advertised by the host. */
  readonly advertised: readonly ProviderSettingsTab[];
  /**
   * Whether the selected host has Auto mode at all - the one fact that makes a
   * Permissions tab worth drawing. A host that predates it has no judge to
   * name, so the tab would describe a reviewer that does not exist there.
   *
   * The CALLER decides it, and what it reads has moved twice: first
   * `autoJudge.get` (a different method's fact - that one names the HOST-WIDE
   * judge, while this tab holds the per-provider classifier), then the harness
   * catalog's mode union (which an unconstrained row contributes nothing to),
   * and now the negotiated `agent.gui.listHarnesses` line via
   * `catalogLineKnowsAutoMode`. Whether the tab then holds a switch, a
   * read-only line or a can't-write panel is the section's own question,
   * answered from `nativeAutoJudge` and `providers.setAutoJudge` support.
   */
  readonly autoModeSupported: boolean;
}

/**
 * The visible tab set: what the provider ADVERTISES, minus what would render
 * EMPTY, plus what must stay reachable.
 *
 * - `general` holds exactly the CLI candidate table, and is now shown whenever the host advertises it. It used to be
 *   suppressed for cursor/amp by a `hidesCliCandidates(providerId)` id check on
 *   the premise that those two have no CLI-binary concept - which was never
 *   true: both route their MCP write verbs through the Traycer-resolved binary
 *   (`runAmpCliCapture`, `runCursorMcpCli`), so the candidate table is the only
 *   control over the binary those verbs spawn and the only way to point Traycer
 *   at one when none is found. Hiding it turned "no amp on PATH" into an MCP
 *   tab with no Add button and no route back.
 *
 *   Nothing replaced the id check: the emptiness worry it encoded is already
 *   answered upstream. `baseBinaryName` (host) is an exhaustive switch, so
 *   every provider has a binary name to search for, and the candidates section
 *   renders a real empty state when nothing is found rather than nothing at
 *   all.
 * - `account` is client-derived and shows exactly when the provider takes an
 *   API key — the key field is the only way to authenticate those providers,
 *   so its visibility must not depend on a host advertisement that (for amp)
 *   legitimately omits every account-ish tab.
 * - `usage` is taken at the host's word. It already gates that tab on being
 *   able to populate it (managed profiles, the Traycer subscription card, or
 *   rate limits), which is the same question this side would have to re-derive.
 * - `permissions` is client-derived from the host's auto-mode support, for
 *   the reason on {@link ProviderTabInputs}.
 */
export function supportedTabsFor(
  input: ProviderTabInputs,
): readonly ProviderTabKey[] {
  const advertised = new Set<ProviderTabKey>(input.advertised);
  return PROVIDER_TAB_ORDER.filter((tab) => {
    if (tab === "account") return input.apiKeySupported;
    if (tab === "permissions") return input.autoModeSupported;
    return advertised.has(tab);
  });
}

export function providerTabInputs(
  state: ProviderCliState,
  autoModeSupported: boolean,
): ProviderTabInputs {
  return {
    apiKeySupported: state.apiKey.supported,
    advertised: state.nativeCapabilities.supportedTabs,
    autoModeSupported,
  };
}

/**
 * The tab that holds this provider's key on the Providers page, named as the
 * pane names it.
 *
 * Account holds the key. A provider with no key has no such tab.
 * A link that names the label opens `tab`.
 */
export type ProviderKeyTab = {
  readonly tab: "account";
  readonly label: "Account";
};

export function providerKeyTab(input: {
  readonly apiKeySupported: boolean;
}): ProviderKeyTab | null {
  if (!input.apiKeySupported) return null;
  return { tab: "account", label: "Account" };
}

/**
 * Whether this provider has MANAGED PROFILES at all.
 *
 * A deliberate mirror of the host's `providerSupportsManagedProfiles`
 * (`traycer-host/src/domain/providers/provider-profile-support.ts`), which is
 * itself an id check - there is no capability on the wire to read instead,
 * because the host answers this question before it builds one. For a provider
 * outside this set `profiles` is empty BY RULE rather than by chance
 * (`resolveProfileWireEntries` returns `[]` without consulting the registry),
 * so the array cannot stand in for the rule: an unseeded claude-code is empty
 * too.
 *
 * Adding a profile-capable provider means updating BOTH sides.
 *
 * Exported for the Fallback section, whose "switch to another profile" step is
 * inert for a user with no second account anywhere - and which must decide
 * that from the same set, not from a second id list that would answer
 * differently the day a fourth provider gains profiles.
 */
export function providerSupportsManagedProfiles(
  providerId: ProviderId,
): boolean {
  return (
    providerId === "claude-code" ||
    providerId === "codex" ||
    providerId === "grok" ||
    providerId === "antigravity"
  );
}

export const PROVIDERS_COPY = {
  title: "Providers",
  description: "Sign-ins, keys and tools for each coding agent.",
};

export const PROVIDER_DESCRIPTIONS: Record<ProviderId, string> = {
  "claude-code": "Anthropic's Claude Code CLI.",
  codex: "OpenAI's Codex CLI.",
  opencode: "OpenCode CLI agent.",
  cursor: "Cursor's coding agent, signed in with your Cursor API key.",
  traycer:
    "Traycer's managed harness uses the selected OpenCode CLI binary. Turning it on or off changes this computer only.",
  openrouter:
    "OpenRouter - OpenAI-compatible gateway authenticated with your OpenRouter API key.",
  huggingface:
    "Hugging Face - OpenAI-compatible router authenticated with your Hugging Face token.",
  grok: "Grok agent - xAI's coding CLI via your SuperGrok / X subscription.",
  qwen: "Qwen Code CLI agent.",
  kiro: "Kiro agent - Kiro's coding CLI via login or KIRO_API_KEY.",
  droid:
    "Droid agent - Factory's coding CLI via your Factory account or API key.",
  kimi: "Kimi agent - MoonshotAI's coding CLI via your Kimi account.",
  copilot:
    "GitHub Copilot CLI agent via your active Copilot subscription or policy.",
  kilocode: "Kilo Code CLI agent via Kilo login or configured providers.",
  amp: "Amp agent - Ampcode's coding CLI via your Amp account or API key.",
  devin:
    "Devin agent - Cognition's coding CLI via Windsurf/Devin login or API key.",
  pi: "Pi agent - pi.dev coding agent via your configured model API key (BYOK).",
  hermes: "Hermes Agent - Nous Research's coding CLI via your Hermes account.",
  omp: "Oh My Pi - can1357's coding CLI via your linked provider subscriptions.",
  reasonix:
    "Reasonix - a coding CLI you point at your own model provider; keys live in Reasonix's own store, set up from its terminal wizard.",
  antigravity: "Antigravity agent via your Google account.",
  commandcode:
    "Command Code - a coding CLI via your Command Code account; install it yourself and sign in from a terminal.",
};

/**
 * Which page the provider rail and tabs are drawn for. Providers keeps every
 * tab the provider has. A Local computer's Connectors or Skills page is the
 * same rail narrowed to that one tab (`mcp` or `skills`). The `supportedTabs`
 * wire is unchanged; the narrowing is here.
 */
export type ProvidersPanelView = "providers" | "mcp-servers" | "skills";

const VIEW_TAB: Readonly<
  Record<Exclude<ProvidersPanelView, "providers">, ProviderTabKey>
> = {
  "mcp-servers": "mcp",
  skills: "skills",
};

/** `tabs` as `view` shows them. */
export function tabsForView(
  tabs: readonly ProviderTabKey[],
  view: ProvidersPanelView,
): readonly ProviderTabKey[] {
  if (view === "providers") return tabs;
  const only = VIEW_TAB[view];
  return tabs.filter((tab) => tab === only);
}
