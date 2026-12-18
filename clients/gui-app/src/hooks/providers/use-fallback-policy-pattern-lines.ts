import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  providersFallbackPolicyPreviewTierGroupsV11,
  providersFallbackPolicyPreviewTierGroupsV20,
} from "@traycer/protocol/host/fallback-policy";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";

/**
 * What the surface's host can do with a preview request, read off the
 * NEGOTIATED `providers.fallbackPolicy.previewTierGroups` line rather than off
 * whether the method exists:
 *
 *  - `blankPreviewRows` - `previewTierGroups` is on 1.1 or later (including
 *    major 2, which is the 1.1 line over a wider harness id set), so a draft
 *    row with a blank pattern may travel in the preview request and comes back
 *    as a skipped row. On 1.0 the client's own projection refuses such a
 *    request before it is sent, so the editor keeps its old gate there.
 *
 * Deliberately NOT inferred from the preview response: the 1.0 → 1.1 upgrade
 * synthesises `matches`, so a response always has it, and only the negotiated
 * line says what the host really is.
 *
 * Fails closed: no handshake yet reads as `false`, and the page's own policy
 * read completes a handshake before the editor has anything to render.
 */
export interface FallbackPolicyPatternLines {
  readonly blankPreviewRows: boolean;
}

export function useFallbackPolicyPatternLines(): FallbackPolicyPatternLines {
  // The surface's host - under Settings' re-provided binding this is the
  // scoped host, the one the policy is read from and saved to.
  const hostId = useAddressableHostId();
  const previewLine = useHostMethodSchemaVersion(
    hostId,
    providersFallbackPolicyPreviewTierGroupsV11.method,
  );
  return {
    blankPreviewRows: lineReaches(
      previewLine,
      providersFallbackPolicyPreviewTierGroupsV11.schemaVersion,
      providersFallbackPolicyPreviewTierGroupsV20.schemaVersion,
    ),
  };
}

/**
 * Whether a negotiated line is on `wanted`'s major at or above its minor, or
 * anywhere on `widened`'s major.
 *
 * A different major is a different contract, so it answers no rather than
 * comparing minors across it - the same rule `catalogLineKnowsAutoMode`
 * applies. `widened` is the one later major NAMED as keeping the behaviour:
 * major 2 is the 1.1 line over a wider harness id set.
 */
function lineReaches(
  negotiated: SchemaVersion | null,
  wanted: SchemaVersion,
  widened: SchemaVersion,
): boolean {
  if (negotiated === null) return false;
  if (negotiated.major === widened.major) return true;
  if (negotiated.major !== wanted.major) return false;
  return negotiated.minor >= wanted.minor;
}
