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
 * | root | its kind (`doc`, or none); its children |
 * | doc, within the root | children |
 * | paragraph, heading | inline children; a heading's `level`; `triedEvent` on the paragraph a message leads with (`triedEventOf`) |
 * | text, or a node with no kind | its text; bold, italic, strike, underline and code marks; a link mark's `href` |
 * | hardBreak | nothing |
 * | bulletList, listItem | children |
 * | orderedList | `start`, `type`; children |
 * | codeBlock | `language`; each child's text, as plain text |
 * | blockquote | children; `courierReplyTo` on the reply quote a message leads with (`leadingReplyQuote`) |
 * | sourcedQuote | `sourceType`, `sourceId`, `sourceEpicId`; children |
 * | attachmentGroup | the images the gallery draws: a direct one stays direct, a nested one stays nested in a paragraph |
 * | imageAttachment | `id`, `fileName`, `mimeType`, `size`, `byHashEligible`, `hash`; `b64content` only without a hash |
 * | fileAttachment | `id`, `hash`, `fileName`, `mediaType`, `size` |
 * | mention | `contextType` and its context's attributes (`FOCUSED_MENTION_ATTRIBUTES`); an unknown context keeps nothing |
 * | slashCommand | its name, under the one spelling the readers take; `trigger`; `kind` |
 * | personReaction | when the whole message is one reaction: what it marks and its emoji text |
 * | any other kind | an `unknown` node of its copied children, which every reader draws, copies and finds as it did the original |
 */

import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  droppedPathDocument,
  DROPPED_PATH_RECORD,
} from "../../../common/__tests__/dropped-path-test-support";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  FOCUSED_MENTION_ATTRIBUTES,
  FOCUSED_NODE_ATTRIBUTES,
  richTextCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const R =
  "clients/gui-app/src/components/chat/composer/content-renderer/render-node.tsx";
const D =
  "clients/gui-app/src/components/chat/composer/nodes/composer-mention-decorator.tsx";
const S = "protocol/src/common/json-content-serializer.ts";
const M = "protocol/src/common/composer-mention-attrs.ts";

/**
 * Literal map of every kept node attribute and its reader. Adding a key to
 * `FOCUSED_NODE_ATTRIBUTES` without updating this table fails the test.
 */
const DECLARED_NODE_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  heading: {
    level: `${S}:1289`,
  },
  orderedList: {
    start: `${R}:231`,
    type: "tiptap OrderedList.type",
  },
  codeBlock: {
    language: `${R}:176`,
  },
  sourcedQuote: {
    sourceType: `${S}:1563`,
    sourceId: `${S}:1564`,
    sourceEpicId: `${S}:1565`,
  },
  imageAttachment: {
    id: `${R}:116`,
    fileName: `${R}:117`,
    mimeType: "clients/gui-app/src/lib/composer/tiptap-json-content.ts:595",
    hash: "clients/gui-app/src/components/chat/composer/nodes/composer-chip-clipboard-twin.tsx:40",
    b64content: "clients/gui-app/src/lib/composer/image-atoms.ts:264",
    size: "clients/gui-app/src/lib/composer/tiptap-json-content.ts:607",
    byHashEligible: "clients/gui-app/src/lib/composer/image-atoms.ts:275",
  },
  fileAttachment: {
    id: "clients/gui-app/src/lib/composer/file-attachments.ts:54",
    hash: "clients/gui-app/src/components/chat/composer/content-renderer/file-attachment-transcript-chip.tsx:127",
    fileName:
      "clients/gui-app/src/components/chat/composer/content-renderer/file-attachment-transcript-chip.tsx:128",
    mediaType: "clients/gui-app/src/lib/composer/file-attachments.ts:57",
    size: "clients/gui-app/src/lib/composer/file-attachments.ts:58",
  },
  slashCommand: {
    commandName: "protocol/src/common/composer-plain-text.ts:151",
    name: "protocol/src/common/composer-plain-text.ts:151",
    id: "protocol/src/common/composer-plain-text.ts:151",
    trigger: "protocol/src/common/composer-plain-text.ts:144",
    kind: "clients/gui-app/src/lib/composer/content-recovery.ts:235",
  },
};

const DECLARED_GITHUB_MENTION_ATTRIBUTES: Readonly<Record<string, string>> = {
  organizationLogin: `${M}:445`,
  repositoryName: `${S}:996`,
  issueNumber: `${S}:996`,
  githubHost: `${S}:1014`,
  url: `${S}:1007`,
  path: `${M}:461`,
  label: `${D}:235`,
  description: `${D}:238`,
};

const DECLARED_ARTIFACT_MENTION_ATTRIBUTES: Readonly<Record<string, string>> = {
  id: `${D}:117`,
  epicId: `${D}:116`,
  path: `${D}:234`,
  label: `${D}:235`,
  description: `${D}:238`,
  artifactId: `${D}:117`,
  artifactType: `${D}:118`,
};

/**
 * Literal map of every kept mention context, its kept attributes, and their
 * readers. Adding a context or key to `FOCUSED_MENTION_ATTRIBUTES` without
 * updating this table fails the test.
 */
const DECLARED_MENTION_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  file: {
    id: `${S}:975`,
    path: `${D}:234`,
    relPath: `${S}:975`,
    absolutePath: `${D}:237`,
    hostId: `${D}:237`,
    hostName: `${D}:237`,
  },
  folder: {
    id: `${S}:975`,
    path: `${D}:234`,
    relPath: `${S}:975`,
    absolutePath: `${D}:237`,
    hostId: `${D}:237`,
    hostName: `${D}:237`,
  },
  worktree: {
    id: `${S}:980`,
    worktreePath: `${S}:980`,
    path: `${M}:389`,
    label: `${D}:235`,
    description: `${D}:238`,
  },
  git: {
    id: `${M}:412`,
    path: `${M}:412`,
    gitType: `${M}:414`,
    branchName: `${S}:1020`,
    commitHash: `${S}:1022`,
    label: `${D}:235`,
    description: `${D}:238`,
  },
  host: {
    id: `${S}:1077`,
    hostId: `${S}:1077`,
    label: `${D}:235`,
    description: `${D}:238`,
  },
  "browser-tab": {
    id: `${S}:1070`,
    tabId: `${D}:198; ${S}:1070`,
    sessionId: `${D}:196`,
    label: `${D}:200`,
    url: `${D}:201`,
  },
  github_pull_request: DECLARED_GITHUB_MENTION_ATTRIBUTES,
  github_issue: DECLARED_GITHUB_MENTION_ATTRIBUTES,
  epic: {
    id: `${S}:991`,
    epicId: `${S}:991`,
    path: `${D}:234`,
    label: `${D}:235`,
    description: `${D}:238`,
    relPath: `${S}:991`,
  },
  chat: {
    id: `${S}:1049`,
    epicId: `${D}:82`,
    path: `${D}:234`,
    label: `${D}:235`,
    description: `${D}:238`,
    chatId: `${D}:82`,
  },
  "terminal-agent": {
    id: `${M}:523`,
    epicId: `${M}:523`,
    path: `${D}:234`,
    label: `${D}:235`,
    description: `${D}:238`,
    terminalAgentId: `${M}:523`,
  },
  terminal: {
    id: `${S}:1060`,
    epicId: `${S}:1060`,
    path: `${D}:234`,
    label: `${D}:235`,
    description: `${D}:238`,
    terminalId: `${S}:1060`,
  },
  bot: {
    epicId: `${M}:527`,
    botId: `${M}:527`,
    botTrunkChatId: `${S}:1088`,
    path: `${D}:234`,
    label: `${D}:235`,
    description: `${D}:238`,
  },
  spec: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  ticket: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  story: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  review: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  html: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  canvas: DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
  "file-artifact": DECLARED_ARTIFACT_MENTION_ATTRIBUTES,
};

const ALL_EXTRA_ATTRS: Record<string, unknown> = {
  level: 2,
  start: 5,
  type: "A",
  language: "ts",
  sourceType: "artifact",
  sourceId: "extra-source-id",
  sourceEpicId: "extra-epic-id",
  courierReplyTo: { kind: "message", messageId: "EXTRA-REPLY" },
  id: "extra-id",
  fileName: "extra.png",
  mimeType: "image/png",
  hash: HASH_A,
  b64content: "AQID",
  size: 128,
  byHashEligible: true,
  mediaType: "application/pdf",
  commandName: "extra-cmd",
  name: "extra-name",
  trigger: "/",
  kind: "skill",
  onMessageId: "extra-msg",
  onBlockId: "extra-blk",
  emoji: "🔥",
  contextType: "file",
  junk: "EXTRA-JUNK",
};

const ALL_MENTION_ATTR_EXTRAS: Record<string, unknown> = {
  id: "EXTRA-ID",
  path: "EXTRA-PATH",
  relPath: "EXTRA-RELPATH",
  absolutePath: "/extra/abs/path",
  worktreePath: "/extra/wt",
  gitType: "against_branch",
  branchName: "extra-branch",
  commitHash: "deadbeef",
  hostId: "EXTRA-HOSTID",
  tabId: "EXTRA-TABID",
  sessionId: "EXTRA-SESSID",
  organizationLogin: "extra-org",
  repositoryName: "extra-repo",
  issueNumber: 99999,
  githubHost: "extra.example.com",
  url: "https://extra.example.com/item",
  epicId: "EXTRA-EPICID",
  chatId: "EXTRA-CHATID",
  terminalAgentId: "EXTRA-TERMAGENTID",
  terminalId: "EXTRA-TERMID",
  botId: "EXTRA-BOTID",
  botTrunkChatId: "EXTRA-BOTTRUNKID",
  artifactId: "EXTRA-ARTID",
  artifactType: "ticket",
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

const MAX_STRING = 65_536;
const OVERSIZED_STR = "a".repeat(MAX_STRING + 1);
const MAX_LEN_STR = "a".repeat(MAX_STRING);
const LONG_PATH = `/projects/${"sub/".repeat(72)}file.ts`;

interface ValueFuzzSpec {
  readonly invalid: readonly unknown[];
  readonly valid: readonly unknown[];
}

const STRING_FUZZ: ValueFuzzSpec = {
  invalid: [{ bad: 1 }, 42, "", OVERSIZED_STR],
  valid: [MAX_LEN_STR, LONG_PATH],
};

const NUMBER_FUZZ: ValueFuzzSpec = {
  invalid: [
    { bad: 1 },
    "3",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ],
  valid: [-1, 1_000_000],
};

const NODE_FUZZ_SPECS: Readonly<
  Record<string, Readonly<Record<string, ValueFuzzSpec>>>
> = {
  heading: {
    level: NUMBER_FUZZ,
  },
  orderedList: {
    start: NUMBER_FUZZ,
    type: STRING_FUZZ,
  },
  codeBlock: {
    language: STRING_FUZZ,
  },
  sourcedQuote: {
    sourceType: STRING_FUZZ,
    sourceId: STRING_FUZZ,
    sourceEpicId: STRING_FUZZ,
  },
  imageAttachment: {
    id: STRING_FUZZ,
    fileName: STRING_FUZZ,
    mimeType: STRING_FUZZ,
    hash: STRING_FUZZ,
    b64content: {
      invalid: [{ bad: 1 }, 42, ""],
      valid: ["AQID", "A".repeat(MAX_STRING + 10)],
    },
    size: NUMBER_FUZZ,
    byHashEligible: {
      invalid: [{ bad: 1 }, 1, false, "false", OVERSIZED_STR],
      valid: [true, "true"],
    },
  },
  fileAttachment: {
    id: STRING_FUZZ,
    hash: {
      invalid: [
        { bad: 1 },
        42,
        "",
        "not-a-hash",
        "A".repeat(64),
        OVERSIZED_STR,
      ],
      valid: [HASH_B],
    },
    fileName: STRING_FUZZ,
    mediaType: STRING_FUZZ,
    size: {
      invalid: [
        { bad: 1 },
        "",
        "not-digits",
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ],
      valid: [-1, 1_000_000, "256"],
    },
  },
  slashCommand: {
    commandName: STRING_FUZZ,
    name: STRING_FUZZ,
    id: STRING_FUZZ,
    trigger: {
      invalid: [{ bad: 1 }, 42, "", "!", OVERSIZED_STR],
      valid: ["/", "$"],
    },
    kind: {
      invalid: [{ bad: 1 }, 42, "", "tool", OVERSIZED_STR],
      valid: ["slash-command", "skill"],
    },
  },
};

function mentionFuzzSpec(attr: string): ValueFuzzSpec {
  switch (attr) {
    case "gitType":
      return {
        invalid: [{ bad: 1 }, 42, "", "against_tag", OVERSIZED_STR],
        valid: ["against_branch", "against_commit"],
      };
    case "issueNumber":
      return {
        invalid: [
          { bad: 1 },
          "",
          "abc",
          0,
          -1,
          Number.MAX_SAFE_INTEGER + 1,
          "9".repeat(30),
        ],
        valid: [42, "42"],
      };
    case "artifactType":
      return {
        invalid: [{ bad: 1 }, 42, "", "unknown_kind", OVERSIZED_STR],
        valid: ["spec", "file"],
      };
    default:
      return STRING_FUZZ;
  }
}

describe("focused-rich-text declared attribute tables", () => {
  it("matches FOCUSED_NODE_ATTRIBUTES keys exactly against the literal reader table", () => {
    expect(FOCUSED_NODE_ATTRIBUTES).toBeDefined();
    expect(Object.keys(FOCUSED_NODE_ATTRIBUTES).sort()).toEqual(
      Object.keys(DECLARED_NODE_ATTRIBUTES).sort(),
    );
    for (const [kind, declared] of Object.entries(DECLARED_NODE_ATTRIBUTES)) {
      const exported = FOCUSED_NODE_ATTRIBUTES[kind];
      expect(exported, `missing kind ${kind}`).toBeDefined();
      expect(Object.keys(exported ?? {}).sort(), `keys for ${kind}`).toEqual(
        Object.keys(declared).sort(),
      );
    }
  });

  it("matches FOCUSED_MENTION_ATTRIBUTES contexts and keys exactly against the literal reader table", () => {
    expect(FOCUSED_MENTION_ATTRIBUTES).toBeDefined();
    expect(Object.keys(FOCUSED_MENTION_ATTRIBUTES).sort()).toEqual(
      Object.keys(DECLARED_MENTION_ATTRIBUTES).sort(),
    );
    for (const [contextType, declared] of Object.entries(
      DECLARED_MENTION_ATTRIBUTES,
    )) {
      const exported = FOCUSED_MENTION_ATTRIBUTES[contextType];
      expect(exported, `missing mention context ${contextType}`).toBeDefined();
      expect(
        Object.keys(exported ?? {}).sort(),
        `keys for mention context ${contextType}`,
      ).toEqual(Object.keys(declared).sort());
    }
  });
});

describe("focused-rich-text value fuzz", () => {
  const nodeFuzzRows: Array<{
    readonly label: string;
    readonly kind: string;
    readonly attr: string;
    readonly spec: ValueFuzzSpec;
  }> = [];
  for (const [kind, attrs] of Object.entries(DECLARED_NODE_ATTRIBUTES)) {
    for (const attr of Object.keys(attrs)) {
      const spec = NODE_FUZZ_SPECS[kind]?.[attr];
      if (spec === undefined) {
        throw new Error(`missing fuzz spec for ${kind}.${attr}`);
      }
      nodeFuzzRows.push({ label: `${kind}.${attr}`, kind, attr, spec });
    }
  }

  it.each(nodeFuzzRows)(
    "validates node attribute $label",
    ({ kind, attr, spec }) => {
      for (const bad of spec.invalid) {
        const copied = richTextCopy({
          type: "doc",
          content: [{ type: kind, attrs: { [attr]: bad } }],
        });
        expect(
          copied.content?.[0]?.attrs?.[attr],
          `${kind}.${attr} should reject ${JSON.stringify(bad)}`,
        ).toBeUndefined();
      }
      for (const good of spec.valid) {
        const validCopy = richTextCopy({
          type: "doc",
          content: [{ type: kind, attrs: { [attr]: good } }],
        });
        expect(validCopy.content?.[0]?.attrs?.[attr]).toEqual(good);
      }
    },
  );

  const mentionFuzzRows: Array<{
    readonly label: string;
    readonly contextType: string;
    readonly attr: string;
    readonly spec: ValueFuzzSpec;
  }> = [];
  for (const [contextType, attrs] of Object.entries(
    DECLARED_MENTION_ATTRIBUTES,
  )) {
    for (const attr of Object.keys(attrs)) {
      mentionFuzzRows.push({
        label: `${contextType}.${attr}`,
        contextType,
        attr,
        spec: mentionFuzzSpec(attr),
      });
    }
  }

  it.each(mentionFuzzRows)(
    "validates mention attribute $label",
    ({ contextType, attr, spec }) => {
      for (const bad of spec.invalid) {
        const copied = richTextCopy({
          type: "doc",
          content: [{ type: "mention", attrs: { contextType, [attr]: bad } }],
        });
        expect(
          copied.content?.[0]?.attrs?.[attr],
          `${contextType}.${attr} should reject ${JSON.stringify(bad)}`,
        ).toBeUndefined();
      }
      for (const good of spec.valid) {
        const validCopy = richTextCopy({
          type: "doc",
          content: [{ type: "mention", attrs: { contextType, [attr]: good } }],
        });
        expect(validCopy.content?.[0]?.attrs?.[attr]).toEqual(good);
      }
    },
  );
});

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
          {
            type: "paragraph",
            content: [{ type: "text", text: "Visible" }],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Visible" }],
          },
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
          {
            type: "paragraph",
            content: [{ type: "text", text: "Still visible" }],
          },
        ],
      },
      expected: {
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Still visible" }],
          },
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
              { type: "text", text: "Hello" },
              { type: "hardBreak" },
              {
                type: "mysteryInline",
                attrs: ALL_EXTRA_ATTRS,
                content: [{ type: "text", text: "inline-from-unknown" }],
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
              { type: "text", text: "Hello" },
              { type: "hardBreak" },
              {
                type: "unknown",
                content: [{ type: "text", text: "inline-from-unknown" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "heading",
      input: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { ...ALL_EXTRA_ATTRS, level: 2 },
            text: "EXTRA-HEADING-TEXT",
            marks: STUFFED_MARKS,
            content: [
              { type: "text", text: "Section", marks: [{ type: "italic" }] },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [
              { type: "text", text: "Section", marks: [{ type: "italic" }] },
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
                text: "Marked",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "EXTRA-TEXT-CHILD" }],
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
                text: "Marked",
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
                text: "Bare",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "EXTRA-BARE-CHILD" }],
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
                text: "Bare",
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
            text: "EXTRA-BL-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "listItem",
                attrs: ALL_EXTRA_ATTRS,
                text: "EXTRA-LI-TEXT",
                marks: STUFFED_MARKS,
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Item" }],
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
                    content: [{ type: "text", text: "Item" }],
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
            attrs: { ...ALL_EXTRA_ATTRS, start: 4, type: "A" },
            text: "EXTRA-OL-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Fourth" }],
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
            attrs: { start: 4, type: "A" },
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Fourth" }],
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
            text: "EXTRA-CB-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "text",
                text: "const x = 1;",
                marks: STUFFED_MARKS,
                attrs: ALL_EXTRA_ATTRS,
              },
              {
                type: "mysteryCodeChild",
                content: [{ type: "text", text: "EXTRA-NESTED" }],
              },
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
            content: [{ type: "text", text: "const x = 1;" }],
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
                blockId: "blk-1",
                extra: "EXTRA-REPLY-KEY",
              },
            },
            text: "EXTRA-BQ-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "Dana Okafor",
                    marks: [{ type: "bold" }],
                  },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Quoted body" }],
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
            attrs: {
              courierReplyTo: { kind: "block", blockId: "blk-1" },
            },
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "Dana Okafor",
                    marks: [{ type: "bold" }],
                  },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Quoted body" }],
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
              courierReplyTo: { kind: "message", messageId: "m-2" },
            },
            text: "EXTRA-BQ-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "Dana Okafor",
                    marks: [{ type: "bold" }],
                  },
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
                  {
                    type: "text",
                    text: "Dana Okafor",
                    marks: [{ type: "bold" }],
                  },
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
              sourceId: "art-9",
              sourceEpicId: "epic-3",
            },
            text: "EXTRA-SQ-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Excerpt" }],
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
              sourceId: "art-9",
              sourceEpicId: "epic-3",
            },
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Excerpt" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "attachmentGroup (direct stays direct, nested stays nested, empties dropped)",
      input: {
        type: "doc",
        content: [
          {
            type: "attachmentGroup",
            attrs: ALL_EXTRA_ATTRS,
            text: "EXTRA-AG-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "imageAttachment",
                attrs: { id: "direct-1", hash: HASH_A, fileName: "direct.png" },
              },
              {
                type: "imageAttachment",
                attrs: { id: "empty-no-payload", fileName: "empty.png" },
              },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "EXTRA-HIDDEN-CAPTION" },
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "nested-1",
                      hash: HASH_B,
                      fileName: "nested.png",
                    },
                  },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "EXTRA-NO-IMAGE" }],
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
                attrs: { id: "direct-1", hash: HASH_A, fileName: "direct.png" },
              },
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "nested-1",
                      hash: HASH_B,
                      fileName: "nested.png",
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
              b64content: undefined,
              id: "img-h",
              fileName: "shot.png",
              mimeType: "image/png",
              hash: HASH_A,
              size: 512,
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
              id: "img-h",
              fileName: "shot.png",
              mimeType: "image/png",
              hash: HASH_A,
              size: 512,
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
              ...ALL_EXTRA_ATTRS,
              hash: undefined,
              id: "img-b",
              fileName: "raw.png",
              mimeType: "image/png",
              b64content: "AQID",
              size: 3,
              byHashEligible: false,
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
              id: "img-b",
              fileName: "raw.png",
              mimeType: "image/png",
              b64content: "AQID",
              size: 3,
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
              ...ALL_EXTRA_ATTRS,
              id: "img-both",
              fileName: "both.png",
              mimeType: "image/png",
              hash: HASH_A,
              b64content: "PRIVATE-BYTES",
              size: 100,
              byHashEligible: true,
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
              id: "img-both",
              fileName: "both.png",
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
      name: "fileAttachment",
      input: {
        type: "doc",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              ...ALL_EXTRA_ATTRS,
              id: "fa-1",
              hash: HASH_B,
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
              hash: HASH_B,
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
              name: "EXTRA-REDUNDANT-NAME",
              id: "EXTRA-REDUNDANT-ID",
              trigger: "/",
              kind: "skill",
              path: "EXTRA-SKILL-PATH",
              description: "EXTRA-SKILL-DESC",
              argumentHint: "EXTRA-HINT",
              harnessId: "EXTRA-HARNESS",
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
              trigger: "/",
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
                  emoji: "👍",
                },
                text: "EXTRA-PR-TEXT",
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "👍" }],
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
                  emoji: "👍",
                },
                content: [{ type: "text", text: "👍" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "personReaction (mixed becomes unknown of copied children)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Nice " },
              {
                type: "personReaction",
                attrs: {
                  onMessageId: "m-1",
                  onBlockId: "b-1",
                  emoji: "👍",
                },
                content: [{ type: "text", text: "👍" }],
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
              { type: "text", text: "Nice " },
              {
                type: "unknown",
                content: [{ type: "text", text: "👍" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "unknown kind (block place becomes unknown of copied children)",
      input: {
        type: "doc",
        content: [
          {
            type: "callout",
            attrs: ALL_EXTRA_ATTRS,
            text: "EXTRA-DIRECT-TEXT",
            marks: STUFFED_MARKS,
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Callout body" }],
              },
            ],
          },
        ],
      },
      expected: {
        type: "doc",
        content: [
          {
            type: "unknown",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Callout body" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "unknown kind (inline place becomes unknown of copied children)",
      input: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Before " },
              {
                type: "customInline",
                attrs: ALL_EXTRA_ATTRS,
                marks: STUFFED_MARKS,
                content: [{ type: "text", text: "Inner" }],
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
              { type: "text", text: "Before " },
              {
                type: "unknown",
                content: [{ type: "text", text: "Inner" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "unknown kind (no children becomes empty unknown)",
      input: {
        type: "doc",
        content: [
          {
            type: "emptyWidget",
            attrs: ALL_EXTRA_ATTRS,
            marks: STUFFED_MARKS,
          },
        ],
      },
      expected: {
        type: "doc",
        content: [{ type: "unknown" }],
      },
    },
  ])("copies $name strictly by allowlist", ({ input, expected }) => {
    const copy = richTextCopy(input);
    expect(copy).toEqual(expected);
    if (input.content?.[0]?.content?.[0]?.type === "personReaction") {
      expect(personReactionOfContent(copy)).toEqual(
        personReactionOfContent(input),
      );
    }
  });

  const artifactExpected = (
    contextType: string,
    artifactType: string,
  ): Record<string, unknown> => ({
    contextType,
    id: `art-${contextType}-1`,
    epicId: "epic-1",
    path: `${contextType}:art-1`,
    label: `Art ${contextType}`,
    description: `Desc ${contextType}`,
    artifactId: `art-${contextType}-1`,
    artifactType,
  });

  it.each<{
    readonly contextType: string;
    readonly own: Record<string, unknown>;
    readonly expected: Record<string, unknown> | null;
  }>([
    {
      contextType: "file",
      own: {
        id: "f-1",
        path: "src/index.ts",
        relPath: "src/index.ts",
        absolutePath: "/repo/src/index.ts",
        hostId: "H1",
        hostName: "Ava's Mac",
      },
      expected: {
        contextType: "file",
        id: "f-1",
        path: "src/index.ts",
        relPath: "src/index.ts",
        absolutePath: "/repo/src/index.ts",
        hostId: "H1",
        hostName: "Ava's Mac",
      },
    },
    {
      contextType: "folder",
      own: {
        id: "d-1",
        path: "src/lib",
        relPath: "src/lib",
        absolutePath: "/repo/src/lib",
        hostId: "H1",
        hostName: "Ava's Mac",
      },
      expected: {
        contextType: "folder",
        id: "d-1",
        path: "src/lib",
        relPath: "src/lib",
        absolutePath: "/repo/src/lib",
        hostId: "H1",
        hostName: "Ava's Mac",
      },
    },
    {
      contextType: "worktree",
      own: {
        id: "wt-1",
        worktreePath: "/wt/feat",
        path: "wt/feat",
        label: "feat",
        description: "feature wt",
      },
      expected: {
        contextType: "worktree",
        id: "wt-1",
        worktreePath: "/wt/feat",
        path: "wt/feat",
        label: "feat",
        description: "feature wt",
      },
    },
    {
      contextType: "git",
      own: {
        id: "git-1",
        path: "git:against_commit:deadbeef",
        gitType: "against_commit",
        branchName: "main",
        commitHash: "deadbeef",
        label: "deadbeef",
        description: "commit diff",
      },
      expected: {
        contextType: "git",
        id: "git-1",
        path: "git:against_commit:deadbeef",
        gitType: "against_commit",
        branchName: "main",
        commitHash: "deadbeef",
        label: "deadbeef",
        description: "commit diff",
      },
    },
    {
      contextType: "host",
      own: {
        id: "h-1",
        hostId: "host-mac",
        label: "MacBook",
        description: "local host",
      },
      expected: {
        contextType: "host",
        id: "h-1",
        hostId: "host-mac",
        label: "MacBook",
        description: "local host",
      },
    },
    {
      contextType: "browser-tab",
      own: {
        id: "bt-1",
        tabId: "tab-9",
        sessionId: "sess-3",
        label: "Docs",
        url: "https://docs.example.com",
      },
      expected: {
        contextType: "browser-tab",
        id: "bt-1",
        tabId: "tab-9",
        sessionId: "sess-3",
        label: "Docs",
        url: "https://docs.example.com",
      },
    },
    {
      contextType: "github_pull_request",
      own: {
        organizationLogin: "acme",
        repositoryName: "app",
        issueNumber: 42,
        githubHost: "git.corp.example",
        url: "https://git.corp.example/acme/app/pull/42",
        path: "github-pr:acme/app#42",
        label: "PR #42",
        description: "Open PR",
      },
      expected: {
        contextType: "github_pull_request",
        organizationLogin: "acme",
        repositoryName: "app",
        issueNumber: 42,
        githubHost: "git.corp.example",
        url: "https://git.corp.example/acme/app/pull/42",
        path: "github-pr:acme/app#42",
        label: "PR #42",
        description: "Open PR",
      },
    },
    {
      contextType: "github_issue",
      own: {
        organizationLogin: "acme",
        repositoryName: "app",
        issueNumber: 7,
        githubHost: "github.com",
        url: "https://github.com/acme/app/issues/7",
        path: "github-issue:acme/app#7",
        label: "Issue #7",
        description: "Bug",
      },
      expected: {
        contextType: "github_issue",
        organizationLogin: "acme",
        repositoryName: "app",
        issueNumber: 7,
        githubHost: "github.com",
        url: "https://github.com/acme/app/issues/7",
        path: "github-issue:acme/app#7",
        label: "Issue #7",
        description: "Bug",
      },
    },
    {
      contextType: "epic",
      own: {
        id: "ep-1",
        epicId: "ep-1",
        path: "epic:ep-1",
        label: "Epic One",
        description: "Top epic",
        relPath: "epics/ep-1",
      },
      expected: {
        contextType: "epic",
        id: "ep-1",
        epicId: "ep-1",
        path: "epic:ep-1",
        label: "Epic One",
        description: "Top epic",
        relPath: "epics/ep-1",
      },
    },
    {
      contextType: "chat",
      own: {
        id: "chat-1",
        epicId: "ep-1",
        path: "chat:ep-1/chat-1",
        label: "Builder",
        description: "chat desc",
        chatId: "chat-1",
      },
      expected: {
        contextType: "chat",
        id: "chat-1",
        epicId: "ep-1",
        path: "chat:ep-1/chat-1",
        label: "Builder",
        description: "chat desc",
        chatId: "chat-1",
      },
    },
    {
      contextType: "terminal-agent",
      own: {
        id: "ta-1",
        epicId: "ep-1",
        path: "terminal-agent:ta-1",
        label: "Legacy agent",
        description: "legacy",
        terminalAgentId: "ta-1",
      },
      expected: {
        contextType: "terminal-agent",
        id: "ta-1",
        epicId: "ep-1",
        path: "terminal-agent:ta-1",
        label: "Legacy agent",
        description: "legacy",
        terminalAgentId: "ta-1",
      },
    },
    {
      contextType: "terminal",
      own: {
        id: "term-1",
        epicId: "ep-1",
        path: "terminal:ep-1/term-1",
        label: "zsh",
        description: "shell",
        terminalId: "term-1",
      },
      expected: {
        contextType: "terminal",
        id: "term-1",
        epicId: "ep-1",
        path: "terminal:ep-1/term-1",
        label: "zsh",
        description: "shell",
        terminalId: "term-1",
      },
    },
    {
      contextType: "bot",
      own: {
        epicId: "ep-1",
        botId: "bot-1",
        botTrunkChatId: "trunk-1",
        path: "bot:bot-1",
        label: "Reviewer",
        description: "bot desc",
      },
      expected: {
        contextType: "bot",
        epicId: "ep-1",
        botId: "bot-1",
        botTrunkChatId: "trunk-1",
        path: "bot:bot-1",
        label: "Reviewer",
        description: "bot desc",
      },
    },
    ...(["spec", "ticket", "story", "review", "html", "canvas"] as const).map(
      (kind) => ({
        contextType: kind,
        own: {
          id: `art-${kind}-1`,
          epicId: "epic-1",
          path: `${kind}:art-1`,
          label: `Art ${kind}`,
          description: `Desc ${kind}`,
          artifactId: `art-${kind}-1`,
          artifactType: kind,
        },
        expected: artifactExpected(kind, kind),
      }),
    ),
    {
      contextType: "file-artifact",
      own: {
        id: "art-file-artifact-1",
        epicId: "epic-1",
        path: "file-artifact:art-1",
        label: "Art file-artifact",
        description: "Desc file-artifact",
        artifactId: "art-file-artifact-1",
        artifactType: "file",
      },
      expected: artifactExpected("file-artifact", "file"),
    },
    {
      contextType: "weird",
      own: {},
      expected: null,
    },
  ])(
    "copies mention context $contextType keeping only its own attributes",
    ({ contextType, own, expected }) => {
      const input: JsonContent = {
        type: "doc",
        content: [
          {
            type: "mention",
            attrs: {
              ...ALL_MENTION_ATTR_EXTRAS,
              ...own,
              contextType,
            },
            text: "EXTRA-MENTION-TEXT",
            marks: STUFFED_MARKS,
            content: [{ type: "text", text: "EXTRA-MENTION-CHILD" }],
          },
        ],
      };
      const expectedNode: JsonContent =
        expected === null
          ? { type: "mention" }
          : { type: "mention", attrs: expected };
      expect(richTextCopy(input)).toEqual({
        type: "doc",
        content: [expectedNode],
      });
    },
  );
});

describe("focused-rich-text review regression probes", () => {
  it("keeps valid dropped-path facts on code and drops malformed facts while keeping code", () => {
    const validRecord = {
      ...DROPPED_PATH_RECORD,
      path: "/repo/a.ts",
      text: "a.ts",
    };
    const validDocument = droppedPathDocument(validRecord, "a.ts");
    const paragraph = validDocument.content?.[0];
    if (paragraph === undefined) throw new Error("expected path paragraph");
    const content: JsonContent = {
      ...validDocument,
      content: [
        {
          ...paragraph,
          content: [
            ...(paragraph.content ?? []),
            {
              type: "text",
              text: "b.ts",
              marks: [
                {
                  type: "code",
                  attrs: { droppedPath: { hostId: "H1" } },
                },
              ],
            },
          ],
        },
      ],
    };

    expect(richTextCopy(content).content?.[0]?.content).toEqual([
      {
        type: "text",
        text: "a.ts",
        marks: [
          {
            type: "code",
            attrs: { droppedPath: validRecord },
          },
        ],
      },
      { type: "text", text: "b.ts", marks: [{ type: "code" }] },
    ]);
  });

  it("keeps heading and projects unknown wrapper children without leaking hardBreak or attachmentGroup prose", () => {
    const sharedChildren: JsonContent[] = [
      { type: "text", text: "Title" },
      {
        type: "hardBreak",
        content: [{ type: "text", text: "PRIVATE-BREAK" }],
      },
      {
        type: "attachmentGroup",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "PRIVATE-GROUP" },
              {
                type: "imageAttachment",
                attrs: {
                  id: "img-nested",
                  fileName: "nested.png",
                  mimeType: "image/png",
                  hash: HASH_A,
                },
              },
            ],
          },
        ],
      },
      {
        type: "mention",
        attrs: {
          contextType: "file",
          id: "f-idx",
          path: "index.ts",
          relPath: "index.ts",
        },
      },
    ];

    const expectedChildren: JsonContent[] = [
      { type: "text", text: "Title" },
      { type: "hardBreak" },
      {
        type: "attachmentGroup",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "img-nested",
                  fileName: "nested.png",
                  mimeType: "image/png",
                  hash: HASH_A,
                },
              },
            ],
          },
        ],
      },
      {
        type: "mention",
        attrs: {
          contextType: "file",
          id: "f-idx",
          path: "index.ts",
          relPath: "index.ts",
        },
      },
    ];

    const headingCopy = richTextCopy({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: sharedChildren },
      ],
    });
    expect(headingCopy).toEqual({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: expectedChildren },
      ],
    });
    expect(JSON.stringify(headingCopy)).not.toContain("PRIVATE-BREAK");
    expect(JSON.stringify(headingCopy)).not.toContain("PRIVATE-GROUP");

    const calloutCopy = richTextCopy({
      type: "doc",
      content: [{ type: "callout", content: sharedChildren }],
    });
    expect(calloutCopy).toEqual({
      type: "doc",
      content: [{ type: "unknown", content: expectedChildren }],
    });
    expect(JSON.stringify(calloutCopy)).not.toContain("PRIVATE-BREAK");
    expect(JSON.stringify(calloutCopy)).not.toContain("PRIVATE-GROUP");
  });

  it("keeps one slash command spelling, drops invalid image size/eligibility, drops spec relPath, and keeps epic/file relPath", () => {
    const slashWithCommandName = richTextCopy({
      type: "doc",
      content: [
        {
          type: "slashCommand",
          attrs: {
            commandName: "review",
            name: "PRIVATE-NAME",
            id: "PRIVATE-ID",
            trigger: "PRIVATE-TRIG",
          },
        },
      ],
    });
    expect(slashWithCommandName).toEqual({
      type: "doc",
      content: [
        {
          type: "slashCommand",
          attrs: { commandName: "review" },
        },
      ],
    });
    const slashJson = JSON.stringify(slashWithCommandName);
    expect(slashJson).not.toContain("PRIVATE-NAME");
    expect(slashJson).not.toContain("PRIVATE-ID");
    expect(slashJson).not.toContain("PRIVATE-TRIG");

    const slashFallbackName = richTextCopy({
      type: "doc",
      content: [
        {
          type: "slashCommand",
          attrs: {
            commandName: "",
            name: "review",
            id: "PRIVATE-ID",
          },
        },
      ],
    });
    expect(slashFallbackName).toEqual({
      type: "doc",
      content: [
        {
          type: "slashCommand",
          attrs: { name: "review" },
        },
      ],
    });
    expect(JSON.stringify(slashFallbackName)).not.toContain("PRIVATE-ID");

    const imageCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "img-1",
            hash: HASH_A,
            size: "PRIVATE-SIZE",
            byHashEligible: "PRIVATE-ELIG",
          },
        },
      ],
    });
    expect(imageCopy).toEqual({
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: { id: "img-1", hash: HASH_A },
        },
      ],
    });
    expect(JSON.stringify(imageCopy)).not.toContain("PRIVATE-SIZE");
    expect(JSON.stringify(imageCopy)).not.toContain("PRIVATE-ELIG");

    const specCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "mention",
          attrs: {
            contextType: "spec",
            artifactId: "spec-1",
            artifactType: "spec",
            epicId: "epic-1",
            relPath: "PRIVATE-REL",
          },
        },
      ],
    });
    expect(JSON.stringify(specCopy)).not.toContain("PRIVATE-REL");

    const epicAndFileCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "mention",
          attrs: {
            contextType: "epic",
            epicId: "epic-1",
            relPath: "epics/epic-1",
          },
        },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            id: "f-1",
            relPath: "src/app.ts",
          },
        },
      ],
    });
    expect(epicAndFileCopy.content?.[0]?.attrs?.["relPath"]).toBe(
      "epics/epic-1",
    );
    expect(epicAndFileCopy.content?.[1]?.attrs?.["relPath"]).toBe("src/app.ts");
  });

  it("keeps signed and large orderedList starts and non-empty type, and drops empty type", () => {
    const negStart = richTextCopy({
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { start: -1, type: "A" },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Three" }],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(negStart.content?.[0]?.attrs).toEqual({ start: -1, type: "A" });

    const largeStart = richTextCopy({
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { start: 1_000_000, type: "" },
          content: [],
        },
      ],
    });
    expect(largeStart.content?.[0]?.attrs).toEqual({ start: 1_000_000 });
  });

  it("drops inline bytes whenever an image has a non-empty hash of any shape, and keeps bytes without a hash", () => {
    const PNG_B64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    for (const hash of ["legacy-hash", "A".repeat(64), HASH_A]) {
      const copy = richTextCopy({
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-mixed",
              fileName: "shot.png",
              mimeType: "image/png",
              hash,
              b64content: PNG_B64,
            },
          },
        ],
      });
      expect(copy.content?.[0]?.attrs?.["hash"], hash).toBe(hash);
      expect(copy.content?.[0]?.attrs?.["b64content"], hash).toBeUndefined();
      expect(JSON.stringify(copy), hash).not.toContain(PNG_B64);
    }

    const hashless = richTextCopy({
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "img-raw",
            fileName: "raw.png",
            mimeType: "image/png",
            b64content: PNG_B64,
          },
        },
      ],
    });
    expect(hashless.content?.[0]?.attrs?.["b64content"]).toBe(PNG_B64);
  });

  it("keeps fileAttachment mediaType with parameters", () => {
    const copy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "fa-param",
            hash: HASH_B,
            fileName: "notes.txt",
            mediaType: "text/plain;charset=utf-8",
            size: 128,
          },
        },
      ],
    });
    expect(copy.content?.[0]?.attrs?.["mediaType"]).toBe(
      "text/plain;charset=utf-8",
    );
  });

  it("keeps 257-character and 300-character worktree paths and 257-character git branch names", () => {
    const wt257 = `/projects/${"w".repeat(247)}`;
    const wt300 = `/projects/${"w".repeat(290)}`;
    const branch257 = `feature/${"b".repeat(249)}`;
    expect(wt257.length).toBe(257);
    expect(wt300.length).toBe(300);
    expect(branch257.length).toBe(257);

    const copy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: {
                contextType: "worktree",
                id: wt257,
                worktreePath: wt257,
                path: wt257,
              },
            },
            {
              type: "mention",
              attrs: {
                contextType: "worktree",
                id: wt300,
                worktreePath: wt300,
                path: wt300,
              },
            },
            {
              type: "mention",
              attrs: {
                contextType: "git",
                gitType: "against_branch",
                branchName: branch257,
                id: "git-257",
                path: `git:against_branch:${branch257}`,
              },
            },
          ],
        },
      ],
    });
    expect(copy.content?.[0]?.content?.[0]?.attrs?.["id"]).toBe(wt257);
    expect(copy.content?.[0]?.content?.[0]?.attrs?.["worktreePath"]).toBe(
      wt257,
    );
    expect(copy.content?.[0]?.content?.[1]?.attrs?.["id"]).toBe(wt300);
    expect(copy.content?.[0]?.content?.[2]?.attrs?.["branchName"]).toBe(
      branch257,
    );
  });

  it("keeps a digit-string size on fileAttachment", () => {
    const copy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "fa-legacy",
            hash: HASH_B,
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: "256",
          },
        },
      ],
    });
    expect(copy.content?.[0]?.attrs?.["size"]).toBe("256");
  });

  it("strips skill chip harness/path/description/argumentHint, cross-context mention attrs, misplaced text/children, and unrecognized reply quotes", () => {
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
        trigger: "/",
        kind: "skill",
      },
    });
    const skillJson = JSON.stringify(skillCopy);
    expect(skillJson).not.toContain("PRIVATE-HARNESS");
    expect(skillJson).not.toContain("PRIVATE-SKILL-PATH");
    expect(skillJson).not.toContain("PRIVATE-DESC");
    expect(skillJson).not.toContain("PRIVATE-HINT");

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
                id: "file-1",
                path: "src/app.ts",
                relPath: "src/app.ts",
                worktreePath: "PRIVATE-WT",
                sessionId: "PRIVATE-SESSION",
                botTrunkChatId: "PRIVATE-TRUNK",
              },
            },
          ],
        },
      ],
    });
    const fileMentionJson = JSON.stringify(fileMentionCopy);
    expect(fileMentionJson).not.toContain("PRIVATE-WT");
    expect(fileMentionJson).not.toContain("PRIVATE-SESSION");
    expect(fileMentionJson).not.toContain("PRIVATE-TRUNK");

    const misplacedCopy = richTextCopy({
      type: "doc",
      content: [
        {
          type: "paragraph",
          text: "PRIVATE-PARA",
          marks: [{ type: "link", attrs: { href: "https://private.example" } }],
          content: [
            { type: "text", text: "Visible" },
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
    expect(misplacedJson).not.toContain("private.example");
    expect(misplacedJson).not.toContain("PRIVATE-BR");

    const plainFirstPara = richTextCopy({
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "message", messageId: "PRIVATE-M1" },
          },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Not bold author" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Body" }],
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(plainFirstPara)).not.toContain("PRIVATE-M1");
    expect(plainFirstPara.content?.[0]?.attrs).toBeUndefined();

    const boldThenCodeBlock = richTextCopy({
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "block", blockId: "PRIVATE-B2" },
          },
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Dana Okafor",
                  marks: [{ type: "bold" }],
                },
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
    expect(JSON.stringify(boldThenCodeBlock)).not.toContain("PRIVATE-B2");
    expect(boldThenCodeBlock.content?.[0]?.attrs).toBeUndefined();

    const recognizedReply = richTextCopy({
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
                {
                  type: "text",
                  text: "Dana Okafor",
                  marks: [{ type: "bold" }],
                },
              ],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Quoted message" }],
            },
          ],
        },
      ],
    });
    expect(recognizedReply.content?.[0]?.attrs).toEqual({
      courierReplyTo: { kind: "message", messageId: "m-valid" },
    });
  });
});
