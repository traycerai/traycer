/**
 * The focused copy keeps the person's document as written: every node and mark
 * kind, every text and child, in order. It drops only attributes no reader
 * takes, by kind. Chips keep the attributes the prompt box's node defines,
 * which is what a paste, an edit, a resend and a selection's clipboard twin
 * carry. So Copy, Edit, Reply-quote, Find and resend read the copy exactly as
 * they read the original, and none needs the original record. A select-and-copy
 * is synchronous and reads the chip twins in the DOM, so it could not fetch
 * anything on demand.
 *
 * | Kind | Kept |
 * | --- | --- |
 * | root | its kind (`doc`, or none); block children |
 * | paragraph | inline children |
 * | text, or a node with no kind | its text; bold, italic, strike, underline and code marks; a link mark's `href` |
 * | hardBreak | nothing |
 * | bulletList, listItem | block children |
 * | orderedList | `start`; block children |
 * | codeBlock | `language`; each child's text, as plain text |
 * | blockquote | block children; on the reply quote a message leads with, its `courierReplyTo` |
 * | sourcedQuote | `sourceType`, `sourceId`, `sourceEpicId`; block children |
 * | attachmentGroup | the images the gallery draws: one held directly stays direct, one held deeper stays one level down, in a paragraph |
 * | imageAttachment | `id`, `fileName`, `mimeType`, `size`, `byHashEligible`, `hash`; `b64content` only without a hash |
 * | fileAttachment | `id`, `hash`, `fileName`, `mediaType`, `size` |
 * | mention | `contextType` and the attributes its context is read by (`MENTION_ATTRIBUTES`); one of a context no reader knows keeps nothing |
 * | slashCommand | `commandName`, `name`, `id` (its name), `trigger`, `kind` (a skill) |
 * | personReaction | when the whole message is one reaction: `onMessageId`, `onBlockId`, `emoji` and its text; otherwise as an unknown kind |
 * | any other kind | its visible text: a paragraph of it among blocks, a text among inline nodes; nothing when it has none |
 */

import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const ALL_EXTRA_ATTRS: Record<string, unknown> = {
  start: "EXTRA-NOT-NUM",
  language: 999,
  sourceType: 999,
  sourceId: 999,
  sourceEpicId: 999,
  courierReplyTo: { kind: "message", messageId: "EXTRA-REPLY" },
  id: 999,
  fileName: 999,
  mimeType: 999,
  hash: 999,
  b64content: 999,
  size: "EXTRA-NOT-NUM",
  byHashEligible: "EXTRA-NOT-BOOL",
  mediaType: 999,
  commandName: 999,
  name: 999,
  trigger: 999,
  kind: 999,
  onMessageId: 999,
  onBlockId: 999,
  emoji: 999,
  contextType: 999,
  junk: "EXTRA-JUNK",
};

const ALL_MENTION_ATTR_EXTRAS: Record<string, unknown> = {
  id: "EXTRA-ID",
  path: "EXTRA-PATH",
  relPath: "EXTRA-RELPATH",
  absolutePath: "EXTRA-ABSPATH",
  worktreePath: "EXTRA-WTPATH",
  gitType: "EXTRA-GITTYPE",
  branchName: "EXTRA-BRANCH",
  commitHash: "EXTRA-COMMIT",
  hostId: "EXTRA-HOSTID",
  tabId: "EXTRA-TABID",
  sessionId: "EXTRA-SESSID",
  organizationLogin: "EXTRA-ORG",
  repositoryName: "EXTRA-REPO",
  issueNumber: 99999,
  githubHost: "EXTRA-GHHOST",
  url: "EXTRA-URL",
  epicId: "EXTRA-EPICID",
  chatId: "EXTRA-CHATID",
  terminalAgentId: "EXTRA-TERMAGENTID",
  terminalId: "EXTRA-TERMID",
  botId: "EXTRA-BOTID",
  botTrunkChatId: "EXTRA-BOTTRUNKID",
  artifactId: "EXTRA-ARTID",
  artifactType: "EXTRA-ARTTYPE",
  label: "EXTRA-LABEL",
  description: "EXTRA-DESC",
  branch: "EXTRA-BRANCH-DECODED",
  isMain: true,
  junk: "EXTRA-MENTION-JUNK",
};

const STUFFED_MARKS = [
  { type: "bold", attrs: { extra: "EXTRA-BOLD" } },
  { type: "italic", attrs: { extra: "EXTRA-ITALIC" } },
  { type: "strike", attrs: { extra: "EXTRA-STRIKE" } },
  { type: "underline", attrs: { extra: "EXTRA-UNDERLINE" } },
  { type: "code", attrs: { extra: "EXTRA-CODE" } },
  {
    type: "link",
    attrs: { href: "https://example.com", target: "EXTRA-TARGET" },
  },
  { type: "highlight", attrs: { color: "EXTRA-HIGHLIGHT" } },
];

const EXPECTED_MARKS = [
  { type: "bold" },
  { type: "italic" },
  { type: "strike" },
  { type: "underline" },
  { type: "code" },
  { type: "link", attrs: { href: "https://example.com" } },
];

describe("focused-rich-text allowlist", () => {
  it.each<{
    readonly name: string;
    readonly input: JsonContent;
    readonly expected: JsonContent;
  }>([
    {
      name: "root (typed doc)",
      input: {
        type: "doc",
        attrs: ALL_EXTRA_ATTRS,
        text: "EXTRA-ROOT-TEXT",
        marks: STUFFED_MARKS,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "ok" }] },
        ],
      },
      expected: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "ok" }] },
        ],
      },
    },
    {
      name: "root (typeless)",
      input: {
        attrs: ALL_EXTRA_ATTRS,
        text: "EXTRA-ROOT-TEXT",
        marks: STUFFED_MARKS,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "ok" }] },
        ],
      },
      expected: {
        content: [
          { type: "paragraph", content: [{ type: "text", text: "ok" }] },
        ],
      },
    },
    {
      name: "paragraph",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: ALL_EXTRA_ATTRS,
            text: "EXTRA-PARA-TEXT",
            marks: STUFFED_MARKS,
            content: [
              { type: "text", text: "hi" },
              {
                type: "customInline",
                content: [{ type: "text", text: "!" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "hi" },
              { type: "text", text: "!" },
            ],
          },
        ],
      },
    },
    {
      name: "text",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                attrs: ALL_EXTRA_ATTRS,
                text: "styled",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "EXTRA-CHILD" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "styled",
                marks: EXPECTED_MARKS,
              },
            ],
          },
        ],
      },
    },
    {
      name: "typeless text",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                attrs: ALL_EXTRA_ATTRS,
                text: "raw",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "EXTRA-CHILD" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                text: "raw",
                marks: EXPECTED_MARKS,
              },
            ],
          },
        ],
      },
    },
    {
      name: "hardBreak",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "hardBreak",
                attrs: ALL_EXTRA_ATTRS,
                text: "EXTRA-BR-TEXT",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "EXTRA-BR-CHILD" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "hardBreak" }],
          },
        ],
      },
    },
    {
      name: "bulletList and listItem",
      input: {
        type: "doc",
        content: [
          {
            type: "bulletList",
            attrs: ALL_EXTRA_ATTRS,
            text: "EXTRA-BL",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "listItem",
                attrs: ALL_EXTRA_ATTRS,
                text: "EXTRA-LI",
                marks: STUFFED_MARKS,
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "item" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "item" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      name: "orderedList",
      input: {
        type: "doc",
        content: [
          {
            type: "orderedList",
            attrs: { ...ALL_EXTRA_ATTRS, start: 4 },
            text: "EXTRA-OL",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "fourth" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "orderedList",
            attrs: { start: 4 },
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "fourth" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      name: "codeBlock",
      input: {
        type: "doc",
        content: [
          {
            type: "codeBlock",
            attrs: { ...ALL_EXTRA_ATTRS, language: "ts" },
            text: "EXTRA-CB",
            marks: STUFFED_MARKS,
            content: [
              { type: "text", text: "const x = 1;", marks: STUFFED_MARKS },
              { text: "\nconst y = 2;" },
              { type: "hardBreak" },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "codeBlock",
            attrs: { language: "ts" },
            content: [
              { type: "text", text: "const x = 1;" },
              { type: "text", text: "\nconst y = 2;" },
            ],
          },
        ],
      },
    },
    {
      name: "blockquote (leading recognized reply)",
      input: {
        type: "doc",
        content: [
          {
            type: "blockquote",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              courierReplyTo: {
                kind: "block",
                blockId: "b-1",
                extra: "EXTRA-Q",
              },
            },
            text: "EXTRA-BQ",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Dana", marks: [{ type: "bold" }] },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Reply line" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "blockquote",
            attrs: { courierReplyTo: { kind: "block", blockId: "b-1" } },
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Dana", marks: [{ type: "bold" }] },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Reply line" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "blockquote (non-leading drops courierReplyTo)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Lead" }],
          },
          {
            type: "blockquote",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              courierReplyTo: { kind: "message", messageId: "m-1" },
            },
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Dana", marks: [{ type: "bold" }] },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Later quote" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Lead" }],
          },
          {
            type: "blockquote",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Dana", marks: [{ type: "bold" }] },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Later quote" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "sourcedQuote",
      input: {
        type: "doc",
        content: [
          {
            type: "sourcedQuote",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              sourceType: "artifact",
              sourceId: "art-1",
              sourceEpicId: "epic-1",
            },
            text: "EXTRA-SQ",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "quoted" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "sourcedQuote",
            attrs: {
              sourceType: "artifact",
              sourceId: "art-1",
              sourceEpicId: "epic-1",
            },
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "quoted" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "attachmentGroup (direct stays direct, nested stays one level down in paragraph)",
      input: {
        type: "doc",
        content: [
          {
            type: "attachmentGroup",
            attrs: ALL_EXTRA_ATTRS,
            text: "EXTRA-AG",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "direct-1",
                  fileName: "direct.png",
                  hash: HASH_A,
                  junk: "EXTRA-IMG",
                },
              },
              {
                type: "imageAttachment",
                attrs: {
                  id: "empty-1",
                  fileName: "empty.png",
                },
              },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "EXTRA-CAPTION" },
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "nested-1",
                      fileName: "nested.png",
                      hash: HASH_B,
                      b64content: "EXTRA-BYTES",
                    },
                  },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "EXTRA-PROSE" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "attachmentGroup",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "direct-1",
                  fileName: "direct.png",
                  hash: HASH_A,
                },
              },
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "nested-1",
                      fileName: "nested.png",
                      hash: HASH_B,
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      name: "imageAttachment (hash only)",
      input: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              id: "img-1",
              fileName: "a.png",
              mimeType: "image/png",
              hash: HASH_A,
              size: 100,
              byHashEligible: true,
            },
            text: "EXTRA-IMG-TEXT",
            marks: STUFFED_MARKS,
            content: [{ type: "text", text: "EXTRA-IMG-CHILD" }],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "a.png",
              mimeType: "image/png",
              hash: HASH_A,
              size: 100,
              byHashEligible: true,
            },
          },
        ],
      },
    },
    {
      name: "imageAttachment (bytes only)",
      input: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-2",
              fileName: "b.png",
              mimeType: "image/png",
              b64content: "AAAA",
              size: 4,
              junk: "EXTRA-J",
            },
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-2",
              fileName: "b.png",
              mimeType: "image/png",
              b64content: "AAAA",
              size: 4,
            },
          },
        ],
      },
    },
    {
      name: "imageAttachment (both hash and bytes drops b64content)",
      input: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-3",
              fileName: "c.png",
              mimeType: "image/png",
              hash: HASH_A,
              b64content: "EXTRA-B64",
              size: 8,
            },
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-3",
              fileName: "c.png",
              mimeType: "image/png",
              hash: HASH_A,
              size: 8,
            },
          },
        ],
      },
    },
    {
      name: "fileAttachment",
      input: {
        type: "doc",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              id: "fa-1",
              hash: HASH_A,
              fileName: "spec.pdf",
              mediaType: "application/pdf",
              size: 256,
              uploadState: "EXTRA-UPLOAD",
            },
            text: "EXTRA-FA-TEXT",
            marks: STUFFED_MARKS,
            content: [{ type: "text", text: "EXTRA-FA-CHILD" }],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              id: "fa-1",
              hash: HASH_A,
              fileName: "spec.pdf",
              mediaType: "application/pdf",
              size: 256,
            },
          },
        ],
      },
    },
    {
      name: "slashCommand",
      input: {
        type: "doc",
        content: [
          {
            type: "slashCommand",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              commandName: "review",
              name: "review",
              id: "cmd-1",
              trigger: "$",
              kind: "skill",
              harnessId: "EXTRA-HARNESS",
              path: "EXTRA-PATH",
              description: "EXTRA-DESC",
              argumentHint: "EXTRA-HINT",
            },
            text: "EXTRA-SC-TEXT",
            marks: STUFFED_MARKS,
            content: [{ type: "text", text: "EXTRA-SC-CHILD" }],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "slashCommand",
            attrs: {
              commandName: "review",
              name: "review",
              id: "cmd-1",
              trigger: "$",
              kind: "skill",
            },
          },
        ],
      },
    },
    {
      name: "personReaction (whole reaction)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "personReaction",
                attrs: {
                  ...ALL_EXTRA_ATTRS,
                  onMessageId: "m-1",
                  onBlockId: "b-1",
                  emoji: "\u{1F44D}",
                },
                text: "EXTRA-RX-TEXT",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "\u{1F44D}" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "personReaction",
                attrs: {
                  onMessageId: "m-1",
                  onBlockId: "b-1",
                  emoji: "\u{1F44D}",
                },
                content: [{ type: "text", text: "\u{1F44D}" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "personReaction (mixed degrades as unknown kind)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "personReaction",
                attrs: {
                  onMessageId: "EXTRA-MSG",
                  onBlockId: "EXTRA-BLK",
                  emoji: "\u{1F44D}",
                },
                content: [{ type: "text", text: "\u{1F44D}" }],
              },
              { type: "text", text: " hello" },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "\u{1F44D}" },
              { type: "text", text: " hello" },
            ],
          },
        ],
      },
    },
    {
      name: "unknown kind (block place becomes paragraph of visible text)",
      input: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { ...ALL_EXTRA_ATTRS, level: 2 },
            content: [
              { type: "text", text: "Title ", marks: STUFFED_MARKS },
              { type: "text", text: "text" },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Title text" }],
          },
        ],
      },
    },
    {
      name: "unknown kind (inline place becomes plain text)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "customInline",
                attrs: ALL_EXTRA_ATTRS,
                content: [
                  { type: "text", text: "inline", marks: STUFFED_MARKS },
                ],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "inline" }],
          },
        ],
      },
    },
    {
      name: "unknown kind (no text drops completely)",
      input: {
        type: "doc",
        content: [
          {
            type: "customEmpty",
            attrs: ALL_EXTRA_ATTRS,
          },
        ],
      },
      expected: {
        type: "doc",
        content: [],
      },
    },
  ])("copies $name strictly by allowlist", ({ input, expected }) => {
    expect(richTextCopy(input)).toEqual(expected);
  });

  it.each<{
    readonly contextType: string;
    readonly expected: Record<string, unknown>;
  }>([
    {
      contextType: "file",
      expected: {
        contextType: "file",
        id: "EXTRA-ID",
        path: "EXTRA-PATH",
        relPath: "EXTRA-RELPATH",
        absolutePath: "EXTRA-ABSPATH",
      },
    },
    {
      contextType: "folder",
      expected: {
        contextType: "folder",
        id: "EXTRA-ID",
        path: "EXTRA-PATH",
        relPath: "EXTRA-RELPATH",
        absolutePath: "EXTRA-ABSPATH",
      },
    },
    {
      contextType: "worktree",
      expected: {
        contextType: "worktree",
        id: "EXTRA-ID",
        worktreePath: "EXTRA-WTPATH",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "git",
      expected: {
        contextType: "git",
        id: "EXTRA-ID",
        path: "EXTRA-PATH",
        gitType: "EXTRA-GITTYPE",
        branchName: "EXTRA-BRANCH",
        commitHash: "EXTRA-COMMIT",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "host",
      expected: {
        contextType: "host",
        id: "EXTRA-ID",
        hostId: "EXTRA-HOSTID",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "browser-tab",
      expected: {
        contextType: "browser-tab",
        id: "EXTRA-ID",
        tabId: "EXTRA-TABID",
        sessionId: "EXTRA-SESSID",
        label: "EXTRA-LABEL",
        url: "EXTRA-URL",
      },
    },
    {
      contextType: "github_pull_request",
      expected: {
        contextType: "github_pull_request",
        organizationLogin: "EXTRA-ORG",
        repositoryName: "EXTRA-REPO",
        issueNumber: 99999,
        githubHost: "EXTRA-GHHOST",
        url: "EXTRA-URL",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "github_issue",
      expected: {
        contextType: "github_issue",
        organizationLogin: "EXTRA-ORG",
        repositoryName: "EXTRA-REPO",
        issueNumber: 99999,
        githubHost: "EXTRA-GHHOST",
        url: "EXTRA-URL",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "epic",
      expected: {
        contextType: "epic",
        id: "EXTRA-ID",
        epicId: "EXTRA-EPICID",
        path: "EXTRA-PATH",
        relPath: "EXTRA-RELPATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "chat",
      expected: {
        contextType: "chat",
        id: "EXTRA-ID",
        epicId: "EXTRA-EPICID",
        chatId: "EXTRA-CHATID",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "terminal-agent",
      expected: {
        contextType: "terminal-agent",
        id: "EXTRA-ID",
        epicId: "EXTRA-EPICID",
        terminalAgentId: "EXTRA-TERMAGENTID",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "terminal",
      expected: {
        contextType: "terminal",
        id: "EXTRA-ID",
        epicId: "EXTRA-EPICID",
        terminalId: "EXTRA-TERMID",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "bot",
      expected: {
        contextType: "bot",
        epicId: "EXTRA-EPICID",
        botId: "EXTRA-BOTID",
        botTrunkChatId: "EXTRA-BOTTRUNKID",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "spec",
      expected: {
        contextType: "spec",
        id: "EXTRA-ID",
        epicId: "EXTRA-EPICID",
        artifactId: "EXTRA-ARTID",
        artifactType: "EXTRA-ARTTYPE",
        relPath: "EXTRA-RELPATH",
        path: "EXTRA-PATH",
        label: "EXTRA-LABEL",
        description: "EXTRA-DESC",
      },
    },
    {
      contextType: "weird",
      expected: {},
    },
  ])(
    "copies mention context $contextType keeping only its own attributes",
    ({ contextType, expected }) => {
      const input: JsonContent = {
        type: "doc",
        content: [
          {
            type: "mention",
            attrs: { ...ALL_MENTION_ATTR_EXTRAS, contextType },
          },
        ],
      };
      const expectedNode: JsonContent =
        Object.keys(expected).length === 0
          ? { type: "mention" }
          : { type: "mention", attrs: expected };
      expect(richTextCopy(input)).toEqual({
        type: "doc",
        content: [expectedNode],
      });
    },
  );

  it("strips skill chip harness/path/description/argumentHint, cross-context mention attrs, misplaced text/children, and unrecognized reply quotes", () => {
    // (a) skill chip
    const skillCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "review",
                name: "review",
                id: "skill-1",
                trigger: "/",
                kind: "skill",
                harnessId: "PRIVATE-HARNESS",
                path: "PRIVATE-SKILL-PATH",
                description: "PRIVATE-DESC",
                argumentHint: "PRIVATE-HINT",
              },
            },
          ],
        },
      ],
    });
    expect(skillCopy.content?.[0]?.content?.[0]).toEqual({
      type: "slashCommand",
      attrs: {
        commandName: "review",
        name: "review",
        id: "skill-1",
        trigger: "/",
        kind: "skill",
      },
    });
    const skillJson = JSON.stringify(skillCopy);
    for (const marker of [
      "PRIVATE-HARNESS",
      "PRIVATE-SKILL-PATH",
      "PRIVATE-DESC",
      "PRIVATE-HINT",
    ]) {
      expect(skillJson).not.toContain(marker);
    }

    // (b) file mention with cross-context attrs
    const fileMentionCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: {
                contextType: "file",
                path: "src/app.ts",
                worktreePath: "PRIVATE-WT",
                sessionId: "PRIVATE-SESSION",
                botTrunkChatId: "PRIVATE-TRUNK",
              },
            },
          ],
        },
      ],
    });
    const fileJson = JSON.stringify(fileMentionCopy);
    expect(fileJson).not.toContain("PRIVATE-WT");
    expect(fileJson).not.toContain("PRIVATE-SESSION");
    expect(fileJson).not.toContain("PRIVATE-TRUNK");

    // (c) paragraph with own text/marks, and hardBreak with child text
    const misplacedCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "paragraph",
          text: "PRIVATE-PARA",
          marks: [{ type: "link", attrs: { href: "https://PRIVATE-LINK" } }],
          content: [
            {
              type: "hardBreak",
              content: [{ type: "text", text: "PRIVATE-BR" }],
            },
          ],
        },
      ],
    });
    const misplacedJson = JSON.stringify(misplacedCopy);
    expect(misplacedJson).not.toContain("PRIVATE-PARA");
    expect(misplacedJson).not.toContain("PRIVATE-LINK");
    expect(misplacedJson).not.toContain("PRIVATE-BR");

    // (d) courierReplyTo only on recognized leading reply
    const plainLeadQuote = richTextCopy({
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "message", messageId: "PRIVATE-PLAIN-Q" },
          },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Not bold" }],
            },
            { type: "paragraph", content: [{ type: "text", text: "Body" }] },
          ],
        },
      ],
    });
    expect(plainLeadQuote.content?.[0]?.attrs).toBeUndefined();
    expect(JSON.stringify(plainLeadQuote)).not.toContain("PRIVATE-PLAIN-Q");

    const codeInLeadQuote = richTextCopy({
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "message", messageId: "PRIVATE-CODE-Q" },
          },
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Dana", marks: [{ type: "bold" }] },
              ],
            },
            {
              type: "codeBlock",
              content: [{ type: "text", text: "const x = 1;" }],
            },
          ],
        },
      ],
    });
    expect(codeInLeadQuote.content?.[0]?.attrs).toBeUndefined();
    expect(JSON.stringify(codeInLeadQuote)).not.toContain("PRIVATE-CODE-Q");

    const recognizedLeadQuote = richTextCopy({
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "message", messageId: "m-valid" },
          },
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Dana", marks: [{ type: "bold" }] },
              ],
            },
            { type: "paragraph", content: [{ type: "text", text: "Body" }] },
          ],
        },
      ],
    });
    expect(recognizedLeadQuote.content?.[0]?.attrs).toEqual({
      courierReplyTo: { kind: "message", messageId: "m-valid" },
    });

    // Reaction helper parity on whole reaction copy
    const reactionDoc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "personReaction",
              attrs: {
                onMessageId: "m-1",
                onBlockId: "b-1",
                emoji: "\u{1F44D}",
              },
              content: [{ type: "text", text: "\u{1F44D}" }],
            },
          ],
        },
      ],
    };
    expect(personReactionOfContent(richTextCopy(reactionDoc))).toEqual(
      personReactionOfContent(reactionDoc),
    );
  });
});
