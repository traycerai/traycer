import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  mentionAttachmentFromAttrs,
  type DashboardRequestMentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";

/**
 * The dashboard requests a message carries: `mention` nodes whose
 * `contextType` is `dashboard-request`, each once, in reading order. The app
 * puts one in the draft of the chat a request goes to, and the host marks each
 * as sent when it accepts the message.
 */
export function dashboardRequestsInContent(
  content: JsonContent,
): DashboardRequestMentionAttachment[] {
  const found = new Map<string, DashboardRequestMentionAttachment>();
  const nodes: JsonContent[] = [content];
  for (let node = nodes.pop(); node !== undefined; node = nodes.pop()) {
    if (node.type === "mention") {
      const mention = mentionAttachmentFromAttrs(node.attrs);
      if (
        mention?.contextType === "dashboard-request" &&
        !found.has(mention.requestId)
      ) {
        found.set(mention.requestId, mention);
      }
    }
    for (const child of (node.content ?? []).toReversed()) nodes.push(child);
  }
  return [...found.values()];
}

export function dashboardRequestIdsInContent(content: JsonContent): string[] {
  return dashboardRequestsInContent(content).map(
    (request) => request.requestId,
  );
}
