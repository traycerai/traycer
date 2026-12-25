import { useCallback, useEffect, useState } from "react";
import { request } from "../create/creation";
import { storeFile } from "../resources/files/assets";
import type { ComputerClient } from "../../client";
import { KeptFiles } from "./kept-files";
import { useTranscript } from "./segments/context";

type Remote = NonNullable<ComputerClient["remote"]>;

export interface ChatPicture {
  readonly remote: Remote;
  readonly taskId: string;
  readonly chatId: string;
  readonly hash: string;
}

/** Pictures on the phone by content. */
const kept = new KeptFiles(96 * 1024 * 1024);
const loading = new Map<string, Promise<string>>();

function keyOf({ remote, taskId, chatId, hash }: ChatPicture): string {
  return [remote.userId, remote.hostId, taskId, chatId, hash].join("\n");
}

function bytesOf(base64: string): Uint8Array {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++)
    bytes[index] = text.charCodeAt(index);
  return bytes;
}

const extensions: Partial<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/heic": "heic",
};

/**
 * The file that holds a chat's picture on the phone, read from the chat's
 * computer once. Any number of rows may ask for the same picture.
 */
export async function chatPictureFile(picture: ChatPicture): Promise<string> {
  const key = keyOf(picture);
  const known = kept.get(key);
  if (known !== null) return known;
  const running = loading.get(key);
  if (running !== undefined) return running;
  const load = (async () => {
    const reply = await request(picture.remote, "epic.readChatAttachment", {
      epicId: picture.taskId,
      chatId: picture.chatId,
      hash: picture.hash,
    });
    if (!reply.ok) throw new Error("This picture is no longer available.");
    const bytes = bytesOf(reply.bytesBase64);
    const uri = await storeFile(
      `Picture.${extensions[reply.mediaType] ?? "png"}`,
      bytes,
    );
    kept.keep(key, uri, bytes.length);
    return uri;
  })();
  loading.set(key, load);
  try {
    return await load;
  } finally {
    loading.delete(key);
  }
}

export type PictureState =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly retry: () => void }
  | {
      readonly status: "ready";
      readonly uri: string;
      /** Call when the file could not be drawn. */
      readonly broken: () => void;
    };

/** A picture of the open chat, by its hash or already at a `uri`. */
export function useChatPicture(
  hash: string | null,
  uri: string | null,
): PictureState {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const [loaded, setLoaded] = useState<{
    readonly hash: string;
    readonly uri: string | null;
  } | null>(() => {
    const known =
      uri !== null || hash === null || remote === null
        ? null
        : kept.get(keyOf({ remote, taskId, chatId: chat.id, hash }));
    return hash === null || known === null ? null : { hash, uri: known };
  });
  const [attempt, setAttempt] = useState(0);
  const chatId = chat.id;
  const current = loaded?.hash === hash ? loaded : null;
  const settled = current !== null;
  useEffect(() => {
    if (uri !== null || hash === null || remote === null || settled) return;
    let mounted = true;
    chatPictureFile({ remote, taskId, chatId, hash }).then(
      (file) => mounted && setLoaded({ hash, uri: file }),
      () => mounted && !remote.signal.aborted && setLoaded({ hash, uri: null }),
    );
    return () => {
      mounted = false;
    };
  }, [attempt, chatId, hash, remote, settled, taskId, uri]);
  const retry = useCallback(() => {
    setLoaded(null);
    setAttempt((value) => value + 1);
  }, []);
  const broken = useCallback(() => {
    if (hash !== null) setLoaded({ hash, uri: null });
  }, [hash]);
  if (current?.uri === null) return { status: "failed", retry };
  const shown = current?.uri ?? uri;
  if (shown !== null) return { status: "ready", uri: shown, broken };
  return hash === null ? { status: "failed", retry } : { status: "loading" };
}
