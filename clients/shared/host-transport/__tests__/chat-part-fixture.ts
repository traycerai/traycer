import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type {
  ChatPartFragment,
  ChatPartPurpose,
  ChatPartDefinition,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import {
  IDS,
  rangeEnvelope,
  snapshotEnvelope,
} from "./chat-stream-client-test-support";
export const encoder = new TextEncoder();
export function definition(
  slot: number,
  bytes: Uint8Array,
): ChatPartDefinition {
  return {
    kind: "page",
    revision: 1,
    handle: { slot, incarnation: 1 },
    bytes: bytes.length,
    witness: bytesToHex(sha256(bytes)),
  };
}
export function range(text: string) {
  const frame = rangeEnvelope(
    [],
    [
      {
        role: "assistant",
        messageId: "a1",
        turnId: "t1",
        startedAt: 10,
        timestamp: 20,
        usage: null,
        reasoningEffort: null,
        serviceTier: null,
        blocksVersion: 1,
        imageResolutions: [],
        envCredentialVar: null,
        sender: {
          type: "agent",
          harnessId: "codex",
          agentId: "agent-1",
          displayName: "Coder",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        blocks: [
          {
            blockId: "text-1",
            status: "streaming",
            timestamp: 10,
            parentBlockId: null,
            type: "text",
            text,
          },
        ],
      },
    ],
  );
  if (!frame.range || typeof frame.range !== "object")
    throw new Error("Missing range");
  return { ...frame, range: { ...frame.range, rowIds: ["assistant:turn:t1"] } };
}
export function snapshot() {
  const frame = snapshotEnvelope([], []);
  if (!frame.snapshot || typeof frame.snapshot !== "object")
    throw new Error("Missing snapshot");
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    },
  };
}
export function parts(
  transfer: number,
  purpose: ChatPartPurpose,
  values: readonly { bytes: Uint8Array; slot: number; held: boolean }[],
) {
  return partsFor(IDS, transfer, purpose, values);
}
export function partsFor(
  scope: typeof IDS,
  transfer: number,
  purpose: ChatPartPurpose,
  values: readonly { bytes: Uint8Array; slot: number; held: boolean }[],
) {
  let i = 0;
  const pieces = values.map((p) => ({
    object: p.held ? null : ++i,
    definition: definition(p.slot, p.bytes),
  }));
  const descriptor = encoder.encode(JSON.stringify({ ...scope, pieces }));
  const data = values.filter((p) => !p.held);
  const begin = {
    purpose,
    objects: i + 1,
    projectedBytes: values.reduce((n, v) => n + v.bytes.length, 0),
    installBytes: data.reduce((n, v) => n + v.bytes.length, 0),
    bytes: descriptor.length + data.reduce((s, p) => s + p.bytes.length, 0),
  };
  const frames: { packet: ChatPartFragment; bytes: Uint8Array }[] = [];
  let offset = 0;
  for (const [object, page] of [
    descriptor,
    ...data.map((p) => p.bytes),
  ].entries()) {
    for (let objectOffset = 0; objectOffset < page.length;) {
      const length = Math.min(
        page.length - objectOffset,
        objectOffset === 0 ? 1 : 512 * 1024,
      );
      const packet: ChatPartFragment = {
        type: "fragment",
        transfer,
        begin: offset === 0 ? begin : null,
        offset,
        object,
        objectOffset,
        length,
        definition:
          object > 0 && objectOffset === 0
            ? definition(data[object - 1].slot, page)
            : null,
        end: offset + length === begin.bytes,
        objectEnd: objectOffset + length === page.length,
      };
      frames.push({
        packet,
        bytes: page.subarray(objectOffset, objectOffset + length),
      });
      offset += length;
      objectOffset += length;
    }
  }
  return { frames, begin };
}
