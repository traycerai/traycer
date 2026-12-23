import type { HostPreviousAccountReadResponse } from "@traycer/protocol/host/previous-account";
import {
  providerIdSchema,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

export const PREVIOUS_ACCOUNT_STILL_HERE =
  "Previous account's settings are still here";

export type PreviousAccountHeld = Extract<
  HostPreviousAccountReadResponse,
  { readonly held: true }
>;

const agentList = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

export function previousAccountWords(
  held: PreviousAccountHeld,
  providerName: (providerId: ProviderId) => string,
) {
  const agents = new Set<string>();
  let count = 0;
  for (const entry of held.settings) {
    count += entry.count;
    if (entry.providerId === null || entry.count === 0) continue;
    const parsed = providerIdSchema.safeParse(entry.providerId);
    if (parsed.success) agents.add(providerName(parsed.data));
  }
  const settings = count === 1 ? "1 setting" : `${count} settings`;
  const signIns = held.signIns === 1 ? "1 sign-in" : `${held.signIns} sign-ins`;
  const total = `${settings} and ${signIns}`;
  const suffix = agents.size === 0 ? "" : ` in ${agentList.format(agents)}`;
  return {
    total,
    summary: total + suffix,
    settings: settings + suffix,
    signIns,
  };
}
