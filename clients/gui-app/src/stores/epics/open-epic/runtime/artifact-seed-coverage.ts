import { replaceEqualDeep } from "@tanstack/react-query";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactBodyCarryManifest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  artifactSeedCoverageSchema,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import * as Y from "yjs";
import { snapshotContainsSnapshot } from "./body-update-coverage";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import {
  readArtifactBodyReplayProof,
  type ArtifactBodyReplayProof,
} from "./worker/stage-artifact-body-replay";

export type ArtifactSeedCoverageVerdict =
  | "covered"
  | "insufficient"
  | "unknown";

function decodeReceiptSnapshot(base64: string): Y.Snapshot | null {
  try {
    const decoded = atob(base64);
    if (btoa(decoded) !== base64) return null;
    const bytes = Uint8Array.from(decoded, (character) =>
      character.charCodeAt(0),
    );
    const snapshot = Y.decodeSnapshot(bytes);
    const encoded = Y.encodeSnapshot(snapshot);
    if (
      encoded.length !== bytes.length ||
      encoded.some((byte, index) => byte !== bytes[index])
    ) {
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}

/** The two receipts must describe this artifact's same originating editor. */
export function compareArtifactSeedCoverage(
  candidate: ArtifactSeedCoverage | undefined,
  required: ArtifactSeedCoverage,
): ArtifactSeedCoverageVerdict {
  if (
    candidate === undefined ||
    candidate.docGuid !== required.docGuid ||
    !artifactSeedCoverageSchema.safeParse(candidate).success ||
    !artifactSeedCoverageSchema.safeParse(required).success
  ) {
    return "unknown";
  }
  const snapshot = decodeReceiptSnapshot(candidate.snapshotBase64);
  const needed = decodeReceiptSnapshot(required.snapshotBase64);
  if (snapshot === null || needed === null) return "unknown";
  for (const [client, clock] of needed.sv) {
    if ((snapshot.sv.get(client) ?? 0) < clock) return "insufficient";
  }
  const combinedDeletes = Y.mergeDeleteSets([snapshot.ds, needed.ds]);
  return Y.equalDeleteSets(snapshot.ds, combinedDeletes)
    ? "covered"
    : "insufficient";
}

export type ArtifactSeedRequirement = NonNullable<
  ArtifactBodyCarryManifest["seedRequirements"]
>[number];

function decodeArchiveAuthority(
  artifactId: string,
  update: Uint8Array,
): ArtifactBodyReplayProof | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return readArtifactBodyReplayProof(doc, artifactId);
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

export interface AcknowledgedArchiveProof {
  readonly seedSnapshot: Uint8Array;
  /** Each captured archive cut is identified; true means the seed covers it. */
  readonly cuts: ReadonlyMap<string, boolean>;
}

/**
 * The cuts a seed's receipt proves it holds: the receipt names the cut's own
 * document, and that document's state up to the receipt contains the cut. The
 * seed's base holds that state, so the cut is in the seed whatever later
 * words the seed holds besides, which a structural comparison cannot see past.
 */
function receiptCoveredCuts(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  receipt: ArtifactSeedCoverage | undefined,
): ReadonlySet<string> {
  const covered = new Set<string>();
  if (
    receipt === undefined ||
    !artifactSeedCoverageSchema.safeParse(receipt).success
  )
    return covered;
  const offered = decodeReceiptSnapshot(receipt.snapshotBase64);
  if (offered === null) return covered;
  for (const { cutId, source } of archive) {
    if (source.sourceDocGuid !== receipt.docGuid) continue;
    const local = decodeArchiveAuthority(artifactId, source.localUpdate);
    if (local !== null && snapshotContainsSnapshot(offered, local.snapshot))
      covered.add(cutId);
  }
  return covered;
}

function sameArchiveContent(
  a: ArtifactBodyReplayProof,
  b: ArtifactBodyReplayProof,
): boolean {
  const bodyMatches =
    a.body === null ? b.body === null : b.body !== null && a.body.eq(b.body);
  return bodyMatches && replaceEqualDeep(a.canvas, b.canvas) === a.canvas;
}

function followsArchive(
  first: AcknowledgedBodyCarry,
  entry: AcknowledgedBodyCarry,
  previous: { proof: ArtifactBodyReplayProof; sequence: number } | null,
  base: ArtifactBodyReplayProof,
): boolean {
  if (
    entry.binding !== first.binding ||
    entry.source.sourceDocGuid !== first.source.sourceDocGuid
  )
    return false;
  return (
    previous === null ||
    (previous.sequence < entry.source.includedLocalSequence &&
      snapshotContainsSnapshot(base.snapshot, previous.proof.snapshot))
  );
}

export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: Uint8Array,
  receipt: ArtifactSeedCoverage | undefined,
): AcknowledgedArchiveProof | null {
  const destination = decodeArchiveAuthority(artifactId, seed);
  const first = archive.at(0);
  if (destination === null || first === undefined) return null;
  const receipted = receiptCoveredCuts(artifactId, archive, receipt);
  const structural = proveArchiveStructure(artifactId, archive, destination);
  const seedSnapshot = Y.encodeSnapshot(destination.snapshot);
  if (structural !== null) {
    const cuts = new Map(
      [...structural].map(([cutId, inSeed]) => [
        cutId,
        inSeed || receipted.has(cutId),
      ]),
    );
    return { seedSnapshot, cuts };
  }
  if (receipted.size === 0) return null;
  const cuts = new Map(
    archive.map(({ cutId }) => [cutId, receipted.has(cutId)]),
  );
  return { seedSnapshot, cuts };
}

function proveArchiveStructure(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  destination: ArtifactBodyReplayProof,
): ReadonlyMap<string, boolean> | null {
  const first = archive.at(0);
  if (first === undefined) return null;

  const independent = new Map<string, boolean>();
  let allMatchIndependently = true;
  let matchesChain = true;
  let coveredThrough = -1;
  let latestRequiredBoundary = 0;
  let previous: { proof: ArtifactBodyReplayProof; sequence: number } | null =
    null;
  for (const [index, entry] of archive.entries()) {
    const { source } = entry;
    const base = decodeArchiveAuthority(artifactId, source.baseUpdate);
    const local = decodeArchiveAuthority(artifactId, source.localUpdate);
    if (base === null || local === null) return null;
    const matchesBase = sameArchiveContent(destination, base);
    const matchesLocal = sameArchiveContent(destination, local);
    if (matchesBase || matchesLocal) independent.set(entry.cutId, matchesLocal);
    else allMatchIndependently = false;
    if (!followsArchive(first, entry, previous, base)) matchesChain = false;
    if (previous !== null && !sameArchiveContent(previous.proof, base))
      latestRequiredBoundary = index;
    if (matchesBase) coveredThrough = index;
    if (matchesLocal) coveredThrough = index + 1;
    previous = { proof: local, sequence: source.includedLocalSequence };
  }
  if (matchesChain && coveredThrough >= latestRequiredBoundary) {
    return new Map(
      archive.map(({ cutId }, index) => [cutId, index < coveredThrough]),
    );
  }
  return allMatchIndependently ? independent : null;
}

/**
 * The seed's receipt holds every word the outgoing host confirmed. What the
 * window offered beyond those the host never acknowledged, so it is owed work,
 * placed on the seed as such.
 */
function coversConfirmedBasis(
  requirement: ArtifactSeedRequirement,
  receipt: ArtifactSeedCoverage | undefined,
): boolean {
  if (receipt === undefined || requirement.coveredUpdate === null) return false;
  const offered = decodeReceiptSnapshot(receipt.snapshotBase64);
  if (offered === null) return false;
  const confirmed = new Y.Doc();
  try {
    Y.applyUpdate(confirmed, requirement.coveredUpdate);
    if (
      confirmed.store.pendingStructs !== null ||
      confirmed.store.pendingDs !== null
    )
      return false;
    return snapshotContainsSnapshot(offered, Y.snapshot(confirmed));
  } catch {
    return false;
  } finally {
    confirmed.destroy();
  }
}

export function seedCoversOutgoingBody(
  requirement: ArtifactSeedRequirement,
  receipt: ArtifactSeedCoverage | undefined,
  seedUpdate: Uint8Array,
): boolean {
  const verdict =
    requirement.receipt === null
      ? "unknown"
      : compareArtifactSeedCoverage(receipt, requirement.receipt);
  if (verdict === "covered") return true;
  if (verdict === "insufficient")
    return coversConfirmedBasis(requirement, receipt);
  return compareProofBodies(requirement, seedUpdate, (covered, seed) =>
    covered.eq(seed),
  );
}

/**
 * Whether the seed holds everything the held body shows, in order, with the
 * attributes and marks the host keeps: the shown body is the seed with
 * nothing but insertions taken out. Each shown block is held by a seed block
 * of the same type, attributes and marks whose content holds its content, or,
 * for a text block, by a run of consecutive seed siblings of that same type
 * and attributes (a split). Inside a text block, the seed may add text or
 * inline nodes. Seed blocks between the ones that hold shown blocks are
 * insertions. The seed is then not older than what is shown by any word,
 * attribute or mark the display holds.
 *
 * It does not see a deletion: a seed that still holds a word the display had
 * seen deleted also passes. Only a display that owes nothing may be released
 * on it, so nothing the window typed is lost, and the window shows the host's
 * body. It refuses what it cannot read as insertions, such as a join of two
 * shown blocks or a split of a list item, so such a display stays held.
 */
export function seedContainsShownBody(
  requirement: ArtifactSeedRequirement,
  seedUpdate: Uint8Array,
): boolean {
  return compareProofBodies(requirement, seedUpdate, (shown, seed) =>
    blocksContain(childrenOf(shown), childrenOf(seed)),
  );
}

function childrenOf(node: ProseMirrorNode): ProseMirrorNode[] {
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => {
    children.push(child);
  });
  return children;
}

/** A node's type, attributes and marks: what must match for it to hold another. */
function nodeHead(node: ProseMirrorNode): string {
  const marks = node.marks.map((mark) => ({
    type: mark.type.name,
    attrs: mark.attrs,
  }));
  return `${node.type.name}${JSON.stringify(node.attrs)}${JSON.stringify(marks)}`;
}

/** A text block's content: each character with its marks, each inline node whole. */
function inlineTokens(block: ProseMirrorNode): string[] {
  const tokens: string[] = [];
  block.forEach((inline) => {
    if (!inline.isText) {
      tokens.push(`(${nodeHead(inline)}${JSON.stringify(inline.textContent)}`);
      return;
    }
    const marks = nodeHead(inline);
    for (const character of inline.text ?? "")
      tokens.push(`t${JSON.stringify(character)}${marks}`);
  });
  return tokens;
}

/** Whether the seed blocks hold the shown blocks, each in order. */
function blocksContain(
  shown: readonly ProseMirrorNode[],
  seed: readonly ProseMirrorNode[],
): boolean {
  let next = 0;
  for (const block of shown) {
    const after = takeBlock(block, seed, next);
    if (after === null) return false;
    next = after;
  }
  return true;
}

/**
 * The index after the first seed blocks, from `from` on, that hold `block`,
 * or null. A text block is held by one seed block or by a run of consecutive
 * siblings with its head; the run is as short as it can be.
 */
function takeBlock(
  block: ProseMirrorNode,
  seed: readonly ProseMirrorNode[],
  from: number,
): number | null {
  const head = nodeHead(block);
  let start = from;
  while (start < seed.length) {
    if (nodeHead(seed[start]) !== head) {
      start += 1;
      continue;
    }
    if (!block.isTextblock) {
      if (blocksContain(childrenOf(block), childrenOf(seed[start])))
        return start + 1;
      start += 1;
      continue;
    }
    const wanted = inlineTokens(block);
    let matched = 0;
    let end = start;
    while (end < seed.length && nodeHead(seed[end]) === head) {
      for (const token of inlineTokens(seed[end])) {
        if (matched < wanted.length && token === wanted[matched]) matched += 1;
      }
      end += 1;
      if (matched === wanted.length) return end;
    }
    // A later start in the same run of siblings sees a suffix of the same
    // content, so it holds no more of the block.
    start = end;
  }
  return null;
}

/**
 * Decodes the held body and the seed with the proof schema and compares
 * them. Compares persisted nodes and marks across Yjs identities. Rendering
 * as Markdown would discard information such as anchored comment ranges.
 */
function compareProofBodies(
  requirement: ArtifactSeedRequirement,
  seedUpdate: Uint8Array,
  compare: (covered: ProseMirrorNode, seed: ProseMirrorNode) => boolean,
): boolean {
  if (requirement.coveredUpdate === null) return false;
  const covered = new Y.Doc();
  const seed = new Y.Doc();
  try {
    Y.applyUpdate(covered, requirement.coveredUpdate);
    Y.applyUpdate(seed, seedUpdate);
    if (
      covered.store.pendingStructs !== null ||
      covered.store.pendingDs !== null ||
      seed.store.pendingStructs !== null ||
      seed.store.pendingDs !== null
    ) {
      return false;
    }
    // The schema reader can repair unreadable content by deleting it from
    // the scratch replica. A repaired view cannot prove the seed covers it.
    const decoding = { repaired: false };
    const noteRepair = () => {
      decoding.repaired = true;
    };
    covered.on("update", noteRepair);
    seed.on("update", noteRepair);
    const name = artifactBodyFragmentName(requirement.artifactId);
    // Compare with the proof schema: the replay schema's nodes and marks with
    // the attributes the host keeps. A host-written reference then reads as
    // the host wrote it, and an attribute only this app's editor declares,
    // which the host drops from its copy, does not fail the comparison. An
    // element the schema does not declare is still repaired away and refuses
    // the comparison, as readReplayBody refuses it.
    const coveredBody = yXmlFragmentToProseMirrorRootNode(
      covered.getXmlFragment(name),
      artifactProofSchema,
    );
    const seedBody = yXmlFragmentToProseMirrorRootNode(
      seed.getXmlFragment(name),
      artifactProofSchema,
    );
    return !decoding.repaired && compare(coveredBody, seedBody);
  } catch {
    return false;
  } finally {
    covered.destroy();
    seed.destroy();
  }
}
