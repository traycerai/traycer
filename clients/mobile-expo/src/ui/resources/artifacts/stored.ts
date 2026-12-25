import { File, FileMode, type FileHandle } from "expo-file-system";
import { useEffect, useRef } from "react";
import type { Remote } from "../../../live/directory/rpc";
import { storeAsset, storeFile } from "../files/assets";
import { readPieces, type ObjectRef } from "./objects";
import { writeZip, type ZipEntry } from "./zip";

async function writeInto(
  file: File,
  write: (handle: FileHandle) => Promise<void>,
): Promise<void> {
  const handle = file.open(FileMode.ReadWrite);
  try {
    await write(handle);
  } finally {
    handle.close();
  }
}

/**
 * Puts a file of an artifact on the phone, each piece as it arrives, or finds
 * it there from the last time.
 */
export function storeObject(
  remote: Remote,
  epicId: string,
  name: string,
  object: ObjectRef,
  signal: AbortSignal,
): Promise<string> {
  return storeAsset(
    JSON.stringify([remote.userId, object.sha256, name]),
    name,
    (file) =>
      writeInto(file, (handle) =>
        readPieces(remote, epicId, object, null, signal, (piece) =>
          handle.writeBytes(piece),
        ),
      ),
  );
}

/** Archives the files, or leaves nothing behind. */
export async function storeZip(
  name: string,
  entries: readonly ZipEntry[],
): Promise<string> {
  const file = new File(await storeFile(name, ""));
  try {
    await writeInto(file, (handle) => writeZip(handle, entries));
  } catch (error) {
    file.delete();
    throw error;
  }
  return file.uri;
}

/** A signal for work that is only worth finishing while the screen is open. */
export function useLifetime(): () => AbortSignal {
  const lifetime = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      lifetime.current?.abort();
      lifetime.current = null;
    },
    [],
  );
  return () => (lifetime.current ??= new AbortController()).signal;
}
