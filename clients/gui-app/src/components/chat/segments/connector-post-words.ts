import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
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

/**
 * Where a post went, as its line names it: the thread's short name ("KAN-9"),
 * else the place, else the service, for a place it gave no name and for a
 * private chat in Telegram.
 */
export function postPlaceName({
  place,
  provider,
  thread,
  threadReference,
}: ConnectorPostStamp): string {
  const name =
    provider === "telegram" && place.kind === "direct"
      ? ""
      : conversationName(place.name, provider === "github" ? thread : null);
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
  const { name, kind } = post.place;
  switch (post.cause) {
    case "not_in_place":
      if (post.provider === "linear") return notInLinear(post.place, botName);
      return `Not in ${placeName(name, kind)}. Add ${botName} there in ${service}.`;
    case "place_archived":
      return `${name || capitalized(placeName(name, kind))} is archived`;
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
