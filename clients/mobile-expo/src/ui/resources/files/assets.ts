import {
  AssetStreamClient,
  type AssetStreamFailureReason,
  type AssetStreamHeader,
} from "@traycer-clients/shared/host-transport/asset-stream-client";
import {
  DOCUMENT_ASSET_LABELS,
  documentAssetKindOf,
} from "@/lib/assets/image-extension-allowlist";
import { getBasename } from "@/lib/path/cross-platform-path";
import { Directory, File, Paths } from "expo-file-system";
import { onAccountLeft } from "../../auth/account-scope";
import type { Live } from "../read";
import { sampleMedia } from "./sample";

/** Which bytes to fetch: a file in a folder, or one side of a Git change. */
export type AssetSource =
  | { kind: "file"; workspacePath: string; filePath: string }
  | {
      kind: "git";
      runningDir: string;
      filePath: string;
      previousPath: string | null;
      side: "old" | "new";
      stage: "staged" | "unstaged";
    };

export interface Asset {
  uri: string;
  mediaType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}
export class AssetError extends Error {
  constructor(
    message: string,
    readonly missing: boolean,
  ) {
    super(message);
  }
}

const CACHE_BYTES = 64 * 1024 * 1024;
const root = new Directory(Paths.cache, "traycer-files");
/** Files on the phone by content, oldest use first. */
const stored = new Map<string, { uri: string; sizeBytes: number }>();
/** Files being written, so two screens that open one share the write. */
const writing = new Map<string, Promise<string>>();
let nextFolder = 0;
let started = false;
let account = 0;

/** An earlier run's files have no entry here, so they could never be reused. */
function begin() {
  if (started) return;
  started = true;
  if (root.exists) root.delete();
  root.create({ intermediates: true });
}

onAccountLeft(() => {
  account += 1;
  stored.clear();
  writing.clear();
  // Whatever this can't delete, the next stored file does.
  started = false;
  try {
    if (root.exists) root.delete();
  } catch {}
});

function emptyFile(name: string): File {
  begin();
  const folder = new Directory(root, String(++nextFolder));
  folder.create();
  const file = new File(folder, safeName(name));
  file.create();
  return file;
}

/** Stays until the next start. `storeAsset` is for what may be opened again. */
export async function storeFile(name: string, contents: Uint8Array | string) {
  const file = emptyFile(name);
  await file.write(contents);
  return file.uri;
}

/**
 * The file kept under `key`, which names its content and whose it is. `fill`
 * writes a new empty one when there is none.
 */
export function storeAsset(
  key: string,
  name: string,
  fill: (file: File) => Promise<void>,
): Promise<string> {
  const known = recall(key);
  if (known !== null) return Promise.resolve(known);
  // The other screen can close and give up. This one still wants the file.
  const other = writing.get(key);
  if (other !== undefined)
    return other.catch(() => storeAsset(key, name, fill));
  const mine = account;
  const made = (async () => {
    const file = emptyFile(name);
    try {
      await fill(file);
      if (mine !== account) throw new Error("Signed out.");
    } catch (error) {
      if (file.exists) file.parentDirectory.delete();
      throw error;
    } finally {
      if (mine === account) writing.delete(key);
    }
    keep(key, { uri: file.uri, sizeBytes: file.size });
    return file.uri;
  })();
  writing.set(key, made);
  return made;
}
export function safeName(name: string) {
  return name.replace(/[/\\:*?"<>|\p{Cc}]/gu, "-").slice(-120) || "file";
}

/** iOS empties the cache folder when the phone runs out of room. */
function recall(key: string): string | null {
  const known = stored.get(key);
  stored.delete(key);
  if (known === undefined || !new File(known.uri).exists) return null;
  stored.set(key, known);
  return known.uri;
}

function keep(key: string, entry: { uri: string; sizeBytes: number }) {
  stored.set(key, entry);
  let total = 0;
  for (const entry of stored.values()) total += entry.sizeBytes;
  for (const [oldest, { uri, sizeBytes }] of stored) {
    if (total <= CACHE_BYTES || oldest === key) break;
    stored.delete(oldest);
    total -= sizeBytes;
    const file = new File(uri);
    if (file.exists) file.parentDirectory.delete();
  }
}

function describe(reason: AssetStreamFailureReason, path: string) {
  const kind = documentAssetKindOf(path);
  const label = kind === null ? "image" : DOCUMENT_ASSET_LABELS[kind];
  switch (reason) {
    case "not-found":
      return "This file could not be found.";
    case "too-large":
      return `This ${label} is too large to preview.`;
    case "too-many-pixels":
      return "This image’s dimensions are too large to preview.";
    case "mismatch":
      return "This file’s contents do not match its extension.";
    case "not-image":
    case "unsupported-method":
      return `This computer does not support ${label} previews yet.`;
    case "read-failed":
      return `This ${label} could not be read.`;
    case "interrupted":
    case "length-mismatch":
      return "The file transfer was interrupted.";
    case "fatal":
      return `This ${label} could not be loaded.`;
  }
}

/** Streams a file to the phone's cache, or finds it there unchanged. */
export function loadAsset(remote: Live, source: AssetSource): Promise<Asset> {
  const path =
    source.kind === "git" && source.side === "old"
      ? (source.previousPath ?? source.filePath)
      : source.filePath;
  return new Promise((resolve, reject) => {
    function keyFor(header: AssetStreamHeader) {
      return JSON.stringify([
        remote.userId,
        remote.hostId,
        source,
        header.contentIdentity,
      ]);
    }
    const found = (header: AssetStreamHeader, uri: string) =>
      resolve({
        uri,
        mediaType: header.mediaType,
        sizeBytes: header.sizeBytes,
        width: header.width,
        height: header.height,
      });
    const callbacks = {
      onHeader(header: AssetStreamHeader) {
        const known = recall(keyFor(header));
        if (known === null) return;
        finish();
        found(header, known);
      },
      onReady(header: AssetStreamHeader, bytes: Uint8Array) {
        finish();
        void storeAsset(keyFor(header), getBasename(path), (file) =>
          file.write(bytes),
        ).then(
          (uri) => found(header, uri),
          () => reject(new AssetError("Couldn’t save this file here.", false)),
        );
      },
      onFailure(failure: { reason: AssetStreamFailureReason }) {
        finish();
        reject(
          new AssetError(
            describe(failure.reason, path),
            failure.reason === "not-found",
          ),
        );
      },
    };
    const client =
      source.kind === "file"
        ? new AssetStreamClient({
            wsStreamClient: remote.streamClient,
            method: "workspace.streamAsset",
            params: {
              workspacePath: source.workspacePath,
              filePath: source.filePath,
            },
            callbacks,
          })
        : new AssetStreamClient({
            wsStreamClient: remote.streamClient,
            method: "git.streamFileAsset",
            params: {
              runningDir: source.runningDir,
              filePath: source.filePath,
              previousPath: source.previousPath,
              side: source.side,
              stage: source.stage,
            },
            callbacks,
          });
    function cancel() {
      client.close();
      reject(new Error("Disconnected"));
    }
    function finish() {
      remote.signal.removeEventListener("abort", cancel);
      queueMicrotask(() => client.close());
    }
    if (remote.signal.aborted) cancel();
    else remote.signal.addEventListener("abort", cancel);
  });
}

/** The sample's pictures and documents, written to the phone like real ones. */
export async function loadSampleAsset(
  path: string,
  side: "old" | "new",
): Promise<Asset> {
  const media = sampleMedia(path, side);
  if (media === null)
    throw new AssetError("This file could not be found.", true);
  const contents =
    media.encoding === "base64"
      ? Uint8Array.from(atob(media.data), (byte) => byte.charCodeAt(0))
      : media.data;
  return {
    uri: await storeFile(getBasename(path), contents),
    mediaType: media.mediaType,
    sizeBytes: contents.length,
    width: media.width,
    height: media.height,
  };
}
