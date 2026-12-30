import {
  connectorProviderLabel,
  savedPlaceName,
  savedWriterName,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  capitalized,
  threadNumber,
} from "@/components/chat/external-sender-label";
import {
  conversationName,
  conversationNumber,
  placeName,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import { markdownToPlainText } from "@/lib/markdown/markdown-to-plain-text";

/** What a post says, on one line. */
export function postPreview(post: ConnectorPostStamp): string {
  const text = post.text ?? "";
  // Text with no words of its own, such as an image alone, shows as written.
  return markdownToPlainText(text).trim() || post.files.join(", ") || text;
}

/**
 * Where a post went, as its line names it: the thread's short name ("KAN-9"),
 * else the place, else the service, for a place it gave no name and for a
 * private chat in Telegram.
 */
export function postPlaceName(post: ConnectorPostStamp): string {
  const { place, provider, thread, threadReference } = post;
  const name =
    provider === "telegram" && place.kind === "direct"
      ? ""
      : conversationName(
          savedPlaceName(post, place),
          provider === "github" ? thread : null,
        );
  return (
    threadReference ??
    place.threadKey ??
    (name || connectorProviderLabel(provider))
  );
}

/** Nobody adds a bot to a team in Linear. A place with no name can have its id there. */
function notInLinear(
  { id, name, kind }: ConnectorPostStamp["place"],
  botName: string,
): string {
  const unnamed = kind === "issue" ? "this issue" : "this team";
  const place = name === "" || name === id ? unnamed : name;
  return `${capitalized(botName)} can’t post in ${place}.`;
}

/** What a place is called in a service without channels. The computer calls one it can't find public or a team. */
const PLACE_NOUNS: ReadonlyMap<string, string> = new Map([
  ["github", "repository"],
  ["gitlab", "project"],
  ["jira", "project"],
  ["telegram", "chat"],
]);

function notInPlace(
  post: ConnectorPostStamp,
  botName: string,
  service: string,
): string {
  const { provider, place } = post;
  if (provider === "linear") return notInLinear(place, botName);
  const { kind } = place;
  const name =
    kind === "direct"
      ? (savedWriterName({ provider, displayName: place.name }) ?? "")
      : place.name;
  if (name !== "" || kind === "private" || kind === "direct")
    return `Not in ${placeName(name, kind)}. Add ${botName} there in ${service}.`;

  // Without a name, the id itself may be wrong.
  const own = kind === "issue" ? undefined : PLACE_NOUNS.get(provider);
  const noun = own ?? placeName(name, kind).replace(/^an? /u, "");
  const missing = `Couldn’t find that ${noun} in ${service}.`;
  return own === undefined && (kind === "public" || kind === "team")
    ? `${missing} If it’s private, add ${botName} there.`
    : missing;
}

/** The merge request or issue beside that name, where the service has one. */
export function postPlaceNumber(post: ConnectorPostStamp): string | null {
  return post.place.name.length === 0
    ? null
    : threadNumber(post.provider, post.thread);
}

// Only these two messages confirm that the computer never sent the post.
function confirmedUnsentGitHubPost(post: ConnectorPostStamp): boolean {
  return (
    post.cause === "no_answer" &&
    post.provider === "github" &&
    (post.reason === "The comment wasn’t sent" ||
      post.reason === "It wasn’t sent to GitHub")
  );
}

export function activityFailureText(
  post: ConnectorPostStamp,
  botName: string,
): string {
  const service = connectorProviderLabel(post.provider);
  switch (post.cause) {
    case "no_answer":
      if (confirmedUnsentGitHubPost(post)) return "Not sent";
      return `Not sent · ${service} didn’t respond`;
    case null:
      return post.reason ? `Not sent · ${post.reason}` : "Not sent";
    case "refused":
      return `Not sent · ${post.reason ?? `${service} refused it`}`;
    case "not_in_place":
    case "place_archived":
      return `Not sent · ${postFailureText(post, botName)}`;
  }
}

/** Why a post did not go out, as its line says it. */
function postFailureText(post: ConnectorPostStamp, botName: string): string {
  const service = connectorProviderLabel(post.provider);
  const name = savedPlaceName(post, post.place);
  switch (post.cause) {
    case "not_in_place":
      return notInPlace(post, botName, service);
    case "place_archived":
      return `${name || capitalized(placeName(name, post.place.kind))} is archived`;
    case "refused": {
      const reason = post.reason ?? `${service} refused it`;
      return post.provider !== "github" ||
        conversationNumber(post.thread) === null
        ? reason
        : `Not sent to ${postPlaceName(post)}. ${reason}`;
    }
    case "no_answer":
    case null:
      if (post.reason !== null && confirmedUnsentGitHubPost(post))
        return post.reason;
      return post.threadReference === undefined
        ? `${service} didn’t answer`
        : `Couldn’t send to ${post.threadReference}`;
  }
}

export function postFindUnitId(
  blockId: string,
  part: "files" | "delivery",
): string {
  return `segment:${blockId}:${part}`;
}

/** The status line under a post, without its action buttons. */
export function postDeliveryText(
  post: ConnectorPostStamp,
  botName: string,
): string {
  if (post.status === "failed")
    return post.dismissed ? "" : postFailureText(post, botName);
  const number = postPlaceNumber(post);
  const place = postPlaceName(post);
  const numbered = number === null ? place : `${place} ${number}`;
  return post.status === "checking"
    ? `Checking that ${numbered} got this`
    : `Sent to ${numbered}`;
}

/** Whether sending the same post again can help. */
export function canRetryPost(post: ConnectorPostStamp): boolean {
  return post.cause === "no_answer" || post.cause === "not_in_place";
}
