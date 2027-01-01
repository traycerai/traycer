import type { Attribute } from "@tiptap/core";

function htmlDataAttributeValue(value: unknown): string | null {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return null;
}

export function dataAttributeMap(
  names: ReadonlyArray<string>,
): Record<string, Attribute> {
  return Object.fromEntries(
    names.map((name) => [
      name,
      {
        default: null,
        parseHTML: (element: HTMLElement) =>
          element.getAttribute(`data-${name}`),
        renderHTML: (attributes: Record<string, unknown>) => {
          const value = htmlDataAttributeValue(attributes[name]);
          if (value === null) return {};
          return { [`data-${name}`]: value };
        },
      },
    ]),
  );
}

export const MENTION_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "contextType",
  "id",
  "hostId",
  // The name of the `hostId` computer of a file or folder dragged in from the
  // app's own file views, for the agent alone.
  "hostName",
  "path",
  "pathKind",
  "relPath",
  "absolutePath",
  "workspacePath",
  "label",
  "description",
  "gitType",
  "branchName",
  "commitHash",
  "epicId",
  "artifactId",
  "artifactType",
  "chatId",
  "terminalAgentId",
  "terminalId",
  "status",
  // Browser tab reference (`ContextType.BrowserTab`). `url` is already listed
  // below for GitHub; the browser-tab arm reuses it for the tab's address.
  "tabId",
  "sessionId",
  // Dashboard request (`ContextType.DashboardRequest`): what it is about, with
  // `tabId` above.
  "widgetId",
  "copyOf",
  // Bot reference (`ContextType.Bot`): the LLM projection names the bot's
  // trunk agent, so a node without `botTrunkChatId` tells the agent nothing
  // it can message.
  "botId",
  "botTrunkChatId",
  // GitHub PR/issue references. These names are the protocol serializer's
  // (`MentionAttrs`), not local ones: `formatMentionForLLMQuery` reads them off
  // the submitted node by name to build `@github-pr:org/repo#N [url=…]`.
  "githubHost",
  "organizationLogin",
  "repositoryName",
  "issueNumber",
  "url",
];

export const SLASH_COMMAND_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "commandName",
  "name",
  "id",
  "harnessId",
  "kind",
  "description",
  "argumentHint",
  "path",
  // Which character opened the picker. Display-only - it changes the chip's
  // label, never what the node serializes to.
  "trigger",
];

export const IMAGE_ATTACHMENT_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "id",
  "fileName",
  "b64content",
  // Content hash of a persisted image. Editing an already-sent message loads its
  // hash-only node back into the editor; carrying `hash` through the schema lets
  // it round-trip to the host instead of being stripped (and the image lost).
  "hash",
  "mimeType",
  "size",
  // For hash-only nodes, composer-image-preparation.ts marks only prepared
  // rasters eligible for attachmentsByHash. Source fallbacks retain their
  // declared MIME type, so MIME alone cannot establish eligibility. Missing
  // means inline-only. The flag is metadata, separate from the payload.
  // The host checks raster support as a backstop.
  "byHashEligible",
];
