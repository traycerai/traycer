import type { FileAttachmentAttrs } from "@traycer/protocol/common/file-attachment";
import { File } from "expo-file-system";
import { CHAT_FILE_READ_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/chat-file-read-response-timeout";
import type { ComputerClient } from "../../client";
import { requestWithin } from "../create/creation";
import { storeFile } from "../resources/files/assets";
import { KeptFiles } from "./kept-files";

type Remote = NonNullable<ComputerClient["remote"]>;

export interface ChatFile {
  readonly remote: Remote;
  readonly taskId: string;
  readonly chatId: string;
  readonly attrs: FileAttachmentAttrs;
}

const kept = new KeptFiles(192 * 1024 * 1024);
const loading = new Map<string, Promise<string | null>>();

async function load({ remote, taskId, chatId, attrs }: ChatFile) {
  const reply = await requestWithin(
    remote,
    "epic.readChatFile",
    { epicId: taskId, chatId, hash: attrs.hash },
    CHAT_FILE_READ_RESPONSE_TIMEOUT_MS,
  );
  if (!reply.ok) return null;
  const uri = await storeFile(attrs.fileName, "");
  // Decoded by the system: up to 64 MB would hold up the JS thread.
  await new File(uri).write(reply.bytesBase64, { encoding: "base64" });
  return uri;
}

/**
 * Where a file of the chat is on the phone, read from the chat's computer
 * once. `null` when that computer no longer has it.
 */
export async function chatFile(file: ChatFile): Promise<string | null> {
  const { remote, taskId, chatId, attrs } = file;
  const key = [
    remote.userId,
    remote.hostId,
    taskId,
    chatId,
    attrs.hash,
    attrs.fileName,
  ].join("\n");
  const known = kept.get(key);
  if (known !== null) return known;
  const running = loading.get(key);
  if (running !== undefined) return running;
  const started = load(file);
  loading.set(key, started);
  try {
    const uri = await started;
    if (uri !== null) kept.keep(key, uri, attrs.size);
    return uri;
  } finally {
    loading.delete(key);
  }
}
