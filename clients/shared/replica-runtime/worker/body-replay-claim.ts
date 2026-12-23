import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ReplayCompletion } from "./bridge-protocol";

function fingerprint(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** Identifies an exact retry without keeping its transferred body buffers alive. */
export function bodyReplayClaim(
  completion: ReplayCompletion,
  update: Uint8Array,
): string {
  const { target, sources, rendererSequences, rendererUpdates, placement } =
    completion;
  const placementBytes =
    placement.kind === "equal"
      ? fingerprint(placement.comparedViewSnapshot)
      : placement.carriedUpdate !== undefined &&
          placement.carriedUpdate !== null
        ? fingerprint(placement.carriedUpdate)
        : placement.carriedUpdate === null
          ? null
          : "all";
  return JSON.stringify([
    target.attachment,
    target.docGuid,
    target.hold,
    sources.map(({ cutId, throughLocalSequence }) => [
      cutId,
      throughLocalSequence,
    ]),
    rendererSequences,
    rendererUpdates?.map(({ cutId, sequences, update: tail, basisUpdate }) => [
      cutId,
      sequences,
      fingerprint(tail),
      basisUpdate === undefined ? null : fingerprint(basisUpdate),
    ]),
    placement.kind,
    placementBytes,
    fingerprint(update),
  ]);
}
