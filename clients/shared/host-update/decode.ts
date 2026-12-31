import type {
  DurableBytes,
  FileReadResult,
} from "@traycer-clients/shared/host-lifecycle/durable/decoder";
import { fileReadToDurableBytes } from "@traycer-clients/shared/host-lifecycle/durable/decoder";
import type { DurableRecord } from "@traycer-clients/shared/host-lifecycle/evidence";
import type {
  DurableBytes as ProtocolDurableBytes,
  DurableRecord as ProtocolDurableRecord,
} from "@traycer/protocol/config/host-update-attempt";
import type { HostUpdateAttemptRecord } from "./record";

// Total decode of `update-attempt.json`.
//
// The host cannot import this package, so protocol owns the decoder.
// Protocol cannot import the lifecycle layer. Keep the client types here
// and check mutual assignability below to avoid an adapter.

export type HostUpdateAttemptRead = DurableRecord<HostUpdateAttemptRecord>;

export type { DurableBytes, FileReadResult };
export { fileReadToDurableBytes };

export { decodeHostUpdateAttempt } from "@traycer/protocol/config/host-update-attempt";

// The "mutually assignable" claim above, enforced at compile time. The
// protocol module cannot import the lifecycle layer (nor vice versa), so
// nothing structural stops the two copies from drifting — only this
// assertion does. If either side changes shape unilaterally, this line stops
// compiling instead of `decodeHostUpdateAttempt` quietly rejecting the
// lifecycle `DurableBytes` a client hands it.
type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;
const _durableVocabularyAgrees: [
  MutuallyAssignable<DurableBytes, ProtocolDurableBytes>,
  MutuallyAssignable<
    DurableRecord<HostUpdateAttemptRecord>,
    ProtocolDurableRecord<HostUpdateAttemptRecord>
  >,
] = [true, true];
void _durableVocabularyAgrees;
