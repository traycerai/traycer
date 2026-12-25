import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";

/** Who pays while a sandbox is awake, or null while that is not known. */
export function payerOf(host: HostScopeOption): StageConfiguration | null {
  switch (host.sandbox?.ownerKind) {
    case "user":
      return { kind: "personal" };
    case "team": {
      const team = hostOptionTeamOwner(host);
      return team === null ? null : { kind: "team", ...team };
    }
    default:
      return null;
  }
}
