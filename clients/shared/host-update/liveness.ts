import type { AttemptLiveness } from "@traycer/protocol/config/host-update-attempt-liveness";
import { deriveAttemptLiveness as deriveAttemptLivenessCore } from "@traycer/protocol/config/host-update-attempt-liveness";
import type { HostUpdateAttemptRead } from "./decode";
import type { AttemptHolderEvidence } from "./lock";

// Read-side interruption derivation (§1.5).
//
// The host cannot import this package. Both sides use the protocol’s
// derivation so projections agree when inferring interruption.
// Interruption is the only conclusion projections may draw on their own.
//
// ### This module exports the protocol FUNCTION under THIS package's SIGNATURE
//
// `AttemptLivenessInput`
// below is this package's own: its `holder` is the rich
// `AttemptHolderEvidence`, whose `holder-live` arm carries `LockMetadata`. The
// protocol function deliberately takes a NARROWER structural observation - it
// reads only `kind` and `cause` - so that the host, which has no `LockMetadata`,
// can call the same derivation.
//
// Downstream `Parameters<typeof deriveAttemptLiveness>[0]` must require
// metadata for `holder-live` and expose the holder's pid after narrowing.
//
// So the same function OBJECT is exported (one implementation, no wrapper, no
// second copy of the algebra) under an explicit signature stated in this
// package's own vocabulary. Two independent checks keep that honest, and both
// are compile-time:
//
//   1. the initializer below - protocol's function must remain assignable to
//      this signature, which requires the rich input to stay assignable to the
//      narrow one;
//   2. `_livenessInputSurfacesAgree` - the exported callable's parameter and
//      the exported `AttemptLivenessInput` must be MUTUALLY assignable. A
//      future edit that "simplifies" this back to a bare re-export makes that
//      parameter protocol's narrow type again and fails this line.

export type { AttemptLiveness };

export {
  RECOMMENDED_ATTEMPT_STALENESS_MS,
  attemptHolderProbeRequired,
  attemptIsFromAnotherBoot,
} from "@traycer/protocol/config/host-update-attempt-liveness";

export interface AttemptLivenessInput {
  readonly current: HostUpdateAttemptRead;
  readonly holder: AttemptHolderEvidence;
  readonly nowMs: number;
  readonly stalenessMs: number;
  /** The boot this read runs in (`currentBootId`), `null` when unknown. */
  readonly bootId: string | null;
}

export const deriveAttemptLiveness: (
  input: AttemptLivenessInput,
) => AttemptLiveness = deriveAttemptLivenessCore;

type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;

const _livenessInputSurfacesAgree: MutuallyAssignable<
  Parameters<typeof deriveAttemptLiveness>[0],
  AttemptLivenessInput
> = true;
void _livenessInputSurfacesAgree;
