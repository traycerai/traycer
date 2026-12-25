import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentSpriteSheetsReadResponse } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  readTranscriptImageBytes,
  removeTranscriptImageBytes,
  writeTranscriptImageBytes,
} from "@/lib/attachments/transcript-image-bytes-store";
import type { HostRpcRegistry } from "@/lib/host";

export const SPRITE_SHEETS_READ_METHOD =
  "environment.configuration.spriteSheets.read";

/** How long an answered sheet is drawn before a computer is asked again. */
const RECHECK_AFTER_MS = 5 * 60_000;
/**
 * How long a replaced image stays loadable, so a mark still painting it is
 * never left with a released address.
 */
const RELEASE_AFTER_MS = 60_000;

/** A sheet's image as this app holds it. */
export interface SpriteSheetImage {
  readonly url: string;
  /** `null` for a kept copy whose hash could not be worked out. */
  readonly sha256: string | null;
}

/** One computer a sheet may be read from. */
export interface SpriteSheetReadHost {
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** Whether a call can be sent to it now. */
  readonly reachable: boolean;
  /** Whether it answers the read. */
  readonly supported: boolean;
}

/** A question that is out, and the computers it went to, in order. */
interface PendingCheck {
  readonly done: Promise<void>;
  readonly hostIds: readonly (string | null)[];
}

interface HeldSheet {
  image: SpriteSheetImage | null;
  restored: Promise<void> | null;
  check: PendingCheck | null;
  checkedAt: number | null;
  /** The computer asked first for the answer `checkedAt` times. */
  checkedFirst: string | null;
}

const held = new Map<string, HeldSheet>();
const listeners = new Set<() => void>();
/** Moves when the account's images are dropped; work begun before it stops. */
let generation = 0;

function keyOf(environmentId: string, fileName: string): string {
  return JSON.stringify(["sprite-sheet", environmentId, fileName]);
}

function heldSheet(key: string): HeldSheet {
  const existing = held.get(key);
  if (existing !== undefined) return existing;
  const created: HeldSheet = {
    image: null,
    restored: null,
    check: null,
    checkedAt: null,
    checkedFirst: null,
  };
  held.set(key, created);
  return created;
}

function setImage(sheet: HeldSheet, image: SpriteSheetImage | null): void {
  const previous = sheet.image;
  sheet.image = image;
  if (previous !== null) {
    setTimeout(() => {
      URL.revokeObjectURL(previous.url);
    }, RELEASE_AFTER_MS);
  }
  for (const listener of listeners) listener();
}

async function sha256Of(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return null;
  }
}

/** Draws the copy kept on this device, once, unless an image is already held. */
function restore(key: string, sheet: HeldSheet): Promise<void> {
  sheet.restored ??= (async () => {
    const started = generation;
    const copy = await readTranscriptImageBytes(key);
    if (copy === null || copy.mediaType === null) return;
    const sha256 = await sha256Of(copy.bytes);
    if (started !== generation || sheet.image !== null) return;
    setImage(sheet, {
      url: URL.createObjectURL(
        new Blob([copy.bytes], { type: copy.mediaType }),
      ),
      sha256,
    });
  })();
  return sheet.restored;
}

/**
 * The computers to ask, in the order given: each one once, and only those a
 * call can reach and that answer the read.
 */
export function spriteSheetHostsToAsk(
  hosts: readonly SpriteSheetReadHost[],
): readonly HostClient<HostRpcRegistry>[] {
  const asked = new Set<string>();
  const clients: HostClient<HostRpcRegistry>[] = [];
  for (const host of hosts) {
    if (host.hostId === null || host.client === null) continue;
    if (!host.reachable || !host.supported || asked.has(host.hostId)) continue;
    asked.add(host.hostId);
    clients.push(host.client);
  }
  return clients;
}

/**
 * Asks `hosts` for a sheet one at a time. A computer that serves no copy, or
 * fails to answer, passes the question to the next; any other answer is the
 * answer. `not_served` when none of them had one.
 */
export async function readSpriteSheetFromHosts(
  hosts: readonly HostClient<HostRpcRegistry>[],
  environmentId: string,
  fileName: string,
): Promise<EnvironmentSpriteSheetsReadResponse> {
  for (const host of hosts) {
    try {
      const answer = await host.request(SPRITE_SHEETS_READ_METHOD, {
        environmentId,
        fileName,
      });
      if (answer.outcome !== "not_served") return answer;
    } catch {
      // Passed over like a computer that serves no copy.
    }
  }
  return { outcome: "not_served" };
}

/**
 * An answer stands for {@link RECHECK_AFTER_MS} while the computer asked
 * first is the one it was asked of: a sheet answered by a later computer is
 * asked again once another comes first. A sheet no computer has is dropped
 * from this device too; one that went unanswered keeps its copy.
 */
async function check(
  hosts: readonly HostClient<HostRpcRegistry>[],
  environmentId: string,
  fileName: string,
): Promise<void> {
  const key = keyOf(environmentId, fileName);
  const sheet = heldSheet(key);
  const started = generation;
  const first = hosts.at(0)?.getActiveHostId() ?? null;
  await restore(key, sheet);
  if (started !== generation) return;
  if (
    sheet.checkedAt !== null &&
    sheet.checkedFirst === first &&
    Date.now() - sheet.checkedAt < RECHECK_AFTER_MS
  ) {
    return;
  }
  const answer = await readSpriteSheetFromHosts(hosts, environmentId, fileName);
  if (started !== generation || answer.outcome === "not_served") return;
  sheet.checkedAt = Date.now();
  sheet.checkedFirst = first;
  if (answer.outcome === "not_found") {
    if (sheet.image !== null) setImage(sheet, null);
    await removeTranscriptImageBytes(key);
    return;
  }
  if (sheet.image?.sha256 === answer.sha256) return;
  const bytes = Uint8Array.from(atob(answer.bytesBase64), (byte) =>
    byte.charCodeAt(0),
  );
  setImage(sheet, {
    url: URL.createObjectURL(new Blob([bytes], { type: answer.mediaType })),
    sha256: answer.sha256,
  });
  await writeTranscriptImageBytes(key, {
    bytes,
    mediaType: answer.mediaType,
  });
}

/**
 * Holds sheet `fileName` of `environmentId`: first the copy kept on this
 * device, then what `hosts` answer, which replaces the copy when it differs.
 * Callers naming the same computers in the same order share one question;
 * other computers named while one is out are asked after it, if it went
 * unanswered.
 */
export function loadSpriteSheetImage(
  environmentId: string,
  fileName: string,
  hosts: readonly HostClient<HostRpcRegistry>[],
): Promise<void> {
  const key = keyOf(environmentId, fileName);
  const sheet = heldSheet(key);
  if (hosts.length === 0) return restore(key, sheet);
  const hostIds = hosts.map((host) => host.getActiveHostId());
  const pending = sheet.check;
  if (pending !== null) {
    const sameHosts =
      pending.hostIds.length === hostIds.length &&
      pending.hostIds.every((hostId, index) => hostId === hostIds[index]);
    return sameHosts
      ? pending.done
      : pending.done.then(() =>
          loadSpriteSheetImage(environmentId, fileName, hosts),
        );
  }
  const running: PendingCheck = {
    done: check(hosts, environmentId, fileName).finally(() => {
      if (sheet.check === running) sheet.check = null;
    }),
    hostIds,
  };
  sheet.check = running;
  return running.done;
}

/**
 * Asks `hosts` for sheet `fileName` again without waiting out the time an
 * answer stands: this device has just replaced or removed it. A question
 * already out is let finish first, as it may have left before the change.
 */
export function reloadSpriteSheetImage(
  environmentId: string,
  fileName: string,
  hosts: readonly HostClient<HostRpcRegistry>[],
): Promise<void> {
  const sheet = heldSheet(keyOf(environmentId, fileName));
  return (sheet.check?.done ?? Promise.resolve()).then(() => {
    sheet.checkedAt = null;
    return loadSpriteSheetImage(environmentId, fileName, hosts);
  });
}

export function readSpriteSheetImage(
  environmentId: string,
  fileName: string,
): SpriteSheetImage | null {
  return held.get(keyOf(environmentId, fileName))?.image ?? null;
}

export function subscribeSpriteSheetImages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Drops every image held for the account that is leaving. The copies kept on
 * the device go with that account's image partition.
 */
export function clearSpriteSheetImages(): void {
  generation += 1;
  for (const sheet of held.values()) {
    if (sheet.image !== null) URL.revokeObjectURL(sheet.image.url);
  }
  held.clear();
  for (const listener of listeners) listener();
}
