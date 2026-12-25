import type { FileAttachmentAttrs } from "@traycer/protocol/common/file-attachment";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentAttrsOf,
} from "@/lib/composer/file-attachments";
import { localFile } from "../../chat/composer/local-files";
import { giveFile } from "../../chat/composer/uploads";
import type { Remote } from "../creation";

/** A file its message cannot be sent without did not reach the computer. */
export class FileNotGiven extends Error {}

function filesIn(node: JsonContent): readonly FileAttachmentAttrs[] {
  if (node.type !== FILE_ATTACHMENT_NODE_TYPE)
    return (node.content ?? []).flatMap(filesIn);
  const attrs = fileAttachmentAttrsOf(node.attrs);
  return attrs === null ? [] : [attrs];
}

/** The name of a file in the message that this phone has no copy of, or null. */
export function fileElsewhere(content: JsonContent): string | null {
  return (
    filesIn(content).find(({ hash }) => !localFile(hash).exists)?.fileName ??
    null
  );
}

/** Uploads a message's files to the computer the message is about to go to. */
export async function giveFiles(
  remote: Remote,
  content: JsonContent,
  signal: AbortSignal,
): Promise<void> {
  for (const attrs of filesIn(content)) {
    try {
      await giveFile(remote, attrs, signal);
    } catch {
      throw new FileNotGiven(`Couldn't upload ${attrs.fileName}. Try again.`);
    }
  }
}
