import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import type { ComputerClient } from "../../../client";
import { withImageBytes } from "../../chat/composer/uploads";

/** Waking costs money, so an older message goes back to its field instead. */
export const RESUME_MS = 15 * 60_000;

/** What a kept message sends: its text, and its pictures written into it. */
export async function rebuildMessage(
  typed: JsonContent,
  remote: ComputerClient["remote"],
): Promise<JsonContent> {
  return buildSubmittedChatJSONContent(
    await withImageBytes(typed, remote, false),
    null,
  );
}
