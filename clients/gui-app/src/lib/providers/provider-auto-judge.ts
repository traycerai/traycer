import type { AutoJudgeKind } from "@traycer/protocol/host/auto-mode/contracts";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";

/**
 * Which classifier decides this provider's `auto`-mode approvals, as the host
 * has it stored.
 *
 * THE ONE READ SEAM for that value. `ProviderCliState.autoJudge` is
 * `.optional()` on the wire rather than defaulted, so absent stays
 * distinguishable at the protocol boundary. When nothing was chosen, `"traycer"`
 * is the safe default because the other direction would tell a user their
 * actions are being reviewed by a provider classifier that is not in the loop.
 */
export function providerAutoJudgeFor(state: ProviderCliState): AutoJudgeKind {
  return state.autoJudge ?? "traycer";
}
