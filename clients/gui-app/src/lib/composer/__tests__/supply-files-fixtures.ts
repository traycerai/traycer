import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import {
  NO_FILES,
  sendableContent,
  supplyMessageFiles,
  type SendableContent,
} from "@/lib/composer/message-files";

/** `content`, which names no attached file, as a message that may go out. */
export function sendable(content: JsonContent): SendableContent {
  const ready = sendableContent(content, NO_FILES);
  if (ready === null) throw new Error("This message names an attached file");
  return ready;
}

/**
 * The files step of a harness with no computer behind it: a message without
 * files goes out, and one with files does not.
 */
export const supplyWithNoComputer: ChatFilesSupply = (content, press) =>
  supplyMessageFiles({
    content,
    press,
    target: null,
    signal: null,
    readHeld: () => Promise.resolve(undefined),
    put: () => Promise.reject(new Error("this harness has no computer")),
  });
