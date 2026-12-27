import {
  savedPlaceName,
  savedWriterName,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { UserMessagePayload } from "@traycer/protocol/persistence/epic/messages";
import type { ChatSearchWriter } from "./schemas";

export type OutsideSearchWriter = Extract<
  ChatSearchWriter,
  { kind: "external" }
>;

/** Only the words a row needs. A thread key is displayed on GitHub and GitLab. */
export function outsideSearchWriter(
  message: Extract<UserMessagePayload, { kind: "external" | "slack" }>,
): OutsideSearchWriter {
  if (message.kind === "slack") {
    return {
      kind: "external",
      provider: "slack",
      displayName: savedWriterName(message.author),
    };
  }
  const { sender, place } = message;
  const { provider } = sender;
  const writer: OutsideSearchWriter = {
    kind: "external",
    provider,
    displayName: savedWriterName(sender),
  };
  if (place === undefined) return writer;
  const { kind, threadKey, threadReference, threadTitle, thread } = place;
  return {
    ...writer,
    place: {
      name: savedPlaceName(sender, place),
      kind,
      threadKey,
      threadReference,
      threadTitle,
      thread: provider === "github" || provider === "gitlab" ? thread : null,
    },
  };
}
