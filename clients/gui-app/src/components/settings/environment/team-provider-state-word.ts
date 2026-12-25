import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentPlan } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";

/**
 * The variable a team's `provider` secret is named for, per provider: a
 * provider secret's name is its provider's key variable, and authn refuses
 * any other name. Used by the Providers rail to classify legacy secret-backed
 * keys. Only these providers take a team key; Claude Code and Codex do not.
 */
export const PROVIDER_KEY_SECRET_NAMES: Partial<Record<ProviderId, string>> = {
  cursor: "CURSOR_API_KEY",
  kiro: "KIRO_API_KEY",
  droid: "FACTORY_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  huggingface: "HF_TOKEN",
  amp: "AMP_API_KEY",
  antigravity: "GEMINI_API_KEY",
};

/**
 * A team's Providers rail word for a provider, the first rule that holds
 * winning:
 *
 * - `plan`: an admin's plan is linked for the provider's harness;
 * - `key`: a live team key is set for the provider;
 * - `no plan`: neither, so the provider can't run on the team's hosts.
 *
 * `null` while a read that could change the word is still out, so the rail
 * never states a guess. The secrets are only that for a provider that takes a
 * team key.
 */
export function teamProviderStateWord(input: {
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly plans: readonly EnvironmentPlan[] | null;
  readonly secrets: readonly EnvironmentSecret[] | null;
}): string | null {
  if (input.plans === null) return null;
  const linked = input.plans.some(
    (plan) => plan.harness === input.harnessId && plan.status === "linked",
  );
  if (linked) return "plan";
  const keyName = PROVIDER_KEY_SECRET_NAMES[input.providerId];
  if (keyName === undefined) return "no plan";
  if (input.secrets === null) return null;
  const keyed = input.secrets.some(
    (secret) =>
      secret.kind === "provider" && secret.name === keyName && !secret.revoked,
  );
  if (keyed) return "key";
  return "no plan";
}

export type CloudProviderStanding = "configured" | "absent" | "unknown";

/**
 * Whether a cloud-backed provider (Personal or a team) is set up: it has a
 * managed profile, a linked plan, or a live provider key. `unknown` while an
 * inventory that could still change the answer is unread, so a provider is
 * never folded away as absent on a guess. `profileCount` is `null` while the
 * profile inventory is unread.
 */
export function cloudProviderStanding(input: {
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly profileCount: number | null;
  readonly plans: readonly EnvironmentPlan[] | null;
  readonly secrets: readonly EnvironmentSecret[] | null;
}): CloudProviderStanding {
  if (input.profileCount !== null && input.profileCount > 0) {
    return "configured";
  }
  const word = teamProviderStateWord(input);
  if (word === "plan" || word === "key") return "configured";
  if (input.profileCount === null || word === null) return "unknown";
  return "absent";
}
