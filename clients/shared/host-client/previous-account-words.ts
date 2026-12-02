import type { HostPreviousAccountReadResponse } from "@traycer/protocol/host/previous-account";
import {
  providerIdSchema,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

/**
 * The words the app and the command line say about a computer that still
 * holds the previous account's settings, and about a variable a secret holds
 * on this computer. One producer for each sentence, so the two surfaces
 * cannot drift; each surface brings its own provider display names.
 */

/** The card's title, and the start of the command line's line. */
export const PREVIOUS_ACCOUNT_STILL_HERE =
  "Previous account's settings are still here";

export type PreviousAccountHeld = Extract<
  HostPreviousAccountReadResponse,
  { readonly held: true }
>;

/** What the card, the confirm and the command line count. */
export interface PreviousAccountCounts {
  readonly settings: number;
  readonly signIns: number;
  /** The named agents, joined; `null` when every count is for every agent. */
  readonly agents: string | null;
}

const AGENT_LIST = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

export function previousAccountCounts(
  held: PreviousAccountHeld,
  displayName: (providerId: ProviderId) => string,
): PreviousAccountCounts {
  const names: string[] = [];
  let settings = 0;
  for (const entry of held.settings) {
    settings += entry.count;
    if (entry.providerId === null || entry.count === 0) continue;
    const parsed = providerIdSchema.safeParse(entry.providerId);
    if (!parsed.success) continue;
    const name = displayName(parsed.data);
    if (!names.includes(name)) names.push(name);
  }
  return {
    settings,
    signIns: held.signIns,
    agents: names.length === 0 ? null : AGENT_LIST.format(names),
  };
}

/** "[n] settings" */
export function settingsCountWords(count: number): string {
  return count === 1 ? "1 setting" : `${count} settings`;
}

/** "[n] sign-ins" */
export function signInsCountWords(count: number): string {
  return count === 1 ? "1 sign-in" : `${count} sign-ins`;
}

/** "[n] settings in [agents]" */
export function settingsInAgentsWords(counts: PreviousAccountCounts): string {
  const settings = settingsCountWords(counts.settings);
  return counts.agents === null ? settings : `${settings} in ${counts.agents}`;
}

/** "[n] settings and [n] sign-ins in [agents]" */
export function previousAccountSummary(counts: PreviousAccountCounts): string {
  const both = `${settingsCountWords(counts.settings)} and ${signInsCountWords(counts.signIns)}`;
  return counts.agents === null ? both : `${both} in ${counts.agents}`;
}

/**
 * The line on a variable row whose save a secret's value refused. The
 * nameless form is not yet worded by the owner; it lives only here.
 */
export function slotHeldLine(secret: string | null): string {
  return secret === null
    ? "Held by secret on this computer."
    : `Held by secret ${secret} on this computer.`;
}

/** The Replace… confirm's words; the nameless form follows {@link slotHeldLine}. */
export interface SlotReplaceWords {
  readonly title: string;
  readonly removes: readonly string[];
  readonly keeps: readonly string[];
}

export function slotReplaceWords(
  name: string,
  secret: string | null,
): SlotReplaceWords {
  return {
    title: `Replace ${name} on this computer?`,
    removes: [
      secret === null
        ? "The value secret set here"
        : `The value secret ${secret} set here`,
    ],
    keeps:
      secret === null
        ? ["Other computers"]
        : [`${secret} in Personal`, "Other computers"],
  };
}
