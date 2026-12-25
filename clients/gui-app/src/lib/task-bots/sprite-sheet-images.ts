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

/** What this app holds of one sheet. */
export interface HeldSpriteSheet {
  readonly image: SpriteSheetImage | null;
  /** Whether the copy kept on this device has been looked for. */
  readonly restored: boolean;
}

/**
 * A computer's answer to a sheet read as the query cache keeps it: the image
 * itself is held here, drawn from an address the cache could not release.
 */
export type SpriteSheetReadVerdict =
  | { readonly outcome: "read"; readonly sha256: string }
  | { readonly outcome: "not_found" }
  | { readonly outcome: "not_served" };

/** One computer a sheet may be read from. */
export interface SpriteSheetReadHost {
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** Whether a call can be sent to it now. */
  readonly reachable: boolean;
  /** Whether it answers the read. */
  readonly supported: boolean;
}

interface Sheet {
  held: HeldSpriteSheet;
  restoring: Promise<void> | null;
}

const NOT_HELD: HeldSpriteSheet = { image: null, restored: false };

const sheets = new Map<string, Sheet>();
const listeners = new Set<() => void>();
/** Moves when the account's images are dropped; work begun before it stops. */
let generation = 0;

function keyOf(environmentId: string, fileName: string): string {
  return JSON.stringify(["sprite-sheet", environmentId, fileName]);
}

function sheetOf(key: string): Sheet {
  const existing = sheets.get(key);
  if (existing !== undefined) return existing;
  const created: Sheet = { held: NOT_HELD, restoring: null };
  sheets.set(key, created);
  return created;
}

function hold(sheet: Sheet, held: HeldSpriteSheet): void {
  const previous = sheet.held.image;
  sheet.held = held;
  if (previous !== null && previous !== held.image) {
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
function restore(key: string, sheet: Sheet): Promise<void> {
  sheet.restoring ??= (async () => {
    const started = generation;
    const copy = await readTranscriptImageBytes(key);
    const sha256 =
      copy === null || copy.mediaType === null
        ? null
        : await sha256Of(copy.bytes);
    if (started !== generation) return;
    hold(sheet, {
      image:
        sheet.held.image === null && copy !== null && copy.mediaType !== null
          ? {
              url: URL.createObjectURL(
                new Blob([copy.bytes], { type: copy.mediaType }),
              ),
              sha256,
            }
          : sheet.held.image,
      restored: true,
    });
  })();
  return sheet.restoring;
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
 * Looks for the copy of sheet `fileName` of `environmentId` kept on this
 * device and holds it, so the sheet is drawn before, and without, a computer.
 */
export function restoreSpriteSheetImage(
  environmentId: string,
  fileName: string,
): Promise<void> {
  const key = keyOf(environmentId, fileName);
  return restore(key, sheetOf(key));
}

/** What a sheet read begun now must still find when its answer is taken. */
export function spriteSheetImagesGeneration(): number {
  return generation;
}

/**
 * Takes a computer's `answer` to a read of sheet `fileName` that left at
 * `started`: an image that differs from the one held replaces it, here and
 * in the copy kept on this device; a sheet the computer says is gone is
 * dropped from both. A computer that serves no copy changes nothing, and
 * neither does an answer to the account that has since left.
 */
export async function takeSpriteSheetRead(
  environmentId: string,
  fileName: string,
  answer: EnvironmentSpriteSheetsReadResponse,
  started: number,
): Promise<SpriteSheetReadVerdict> {
  if (answer.outcome === "not_served") return { outcome: "not_served" };
  const verdict: SpriteSheetReadVerdict =
    answer.outcome === "not_found"
      ? { outcome: "not_found" }
      : { outcome: "read", sha256: answer.sha256 };
  const key = keyOf(environmentId, fileName);
  const sheet = sheetOf(key);
  await restore(key, sheet);
  if (started !== generation) return verdict;
  if (answer.outcome === "not_found") {
    if (sheet.held.image !== null) hold(sheet, { image: null, restored: true });
    await removeTranscriptImageBytes(key);
    return verdict;
  }
  if (sheet.held.image?.sha256 === answer.sha256) return verdict;
  const bytes = Uint8Array.from(atob(answer.bytesBase64), (byte) =>
    byte.charCodeAt(0),
  );
  hold(sheet, {
    image: {
      url: URL.createObjectURL(new Blob([bytes], { type: answer.mediaType })),
      sha256: answer.sha256,
    },
    restored: true,
  });
  await writeTranscriptImageBytes(key, {
    bytes,
    mediaType: answer.mediaType,
  });
  return verdict;
}

/**
 * Drops sheet `fileName` of `environmentId` from this app and this device: a
 * computer has just removed it, or said it was already gone.
 */
export async function forgetSpriteSheetImage(
  environmentId: string,
  fileName: string,
): Promise<void> {
  const key = keyOf(environmentId, fileName);
  const sheet = sheetOf(key);
  await restore(key, sheet);
  if (sheet.held.image !== null) hold(sheet, { image: null, restored: true });
  await removeTranscriptImageBytes(key);
}

export function readHeldSpriteSheet(
  environmentId: string,
  fileName: string,
): HeldSpriteSheet {
  return sheets.get(keyOf(environmentId, fileName))?.held ?? NOT_HELD;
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
  for (const sheet of sheets.values()) {
    if (sheet.held.image !== null) URL.revokeObjectURL(sheet.held.image.url);
  }
  sheets.clear();
  for (const listener of listeners) listener();
}
