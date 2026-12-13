/**
 * The focused copy keeps the person's document as written: every node and mark
 * kind, every text and child, in order. It drops only attributes no reader
 * takes, by kind. Chips keep the attributes the prompt box's node defines,
 * which is what a paste, an edit, a resend and a selection's clipboard twin
 * carry. So Copy, Edit, Reply-quote, Find and resend read the copy exactly as
 * they read the original, and none needs the original record. A select-and-copy
 * is synchronous and reads the chip twins in the DOM, so it could not fetch
 * anything on demand.
 */

import { describe, expect, it } from "vitest";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import {
  mentionPlainTextFromAttrs,
  slashCommandPlainTextFromAttrs,
} from "@traycer/protocol/common/composer-plain-text";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";

const VALID_HASH = "a".repeat(64);
const VALID_HASH_2 = "b".repeat(64);
const VALID_HASH_3 = "c".repeat(64);

describe("focused-rich-text", () => {
  it("preserves node and mark kinds and structure while stripping unknown attributes", () => {
    const typelessRoot: JsonContent = {
      content: [
        {
          type: "paragraph",
          attrs: { draft: "PRIVATE-D" },
          content: [{ type: "text", text: "Still visible" }],
        },
      ],
    };
    const typelessCopy = richTextCopy(typelessRoot);
    expect(typelessCopy.type).toBeUndefined();
    expect(typelessCopy).toEqual({
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Still visible" }],
        },
      ],
    });
    expect(JSON.stringify(typelessCopy)).not.toContain("PRIVATE-D");

    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1, id: "PRIVATE-H" },
          content: [
            { type: "text", text: "Plain " },
            {
              type: "text",
              text: "Italic",
              marks: [{ type: "italic", attrs: { x: "PRIVATE-I" } }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { draft: "PRIVATE-D2" },
          content: [
            {
              type: "text",
              text: "Marked",
              marks: [
                { type: "highlight", attrs: { c: "PRIVATE-C" } },
                {
                  type: "link",
                  attrs: {
                    href: "https://example.com",
                    target: "PRIVATE-T",
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const copy = richTextCopy(doc);
    expect(copy).toEqual({
      type: "doc",
      content: [
        {
          type: "heading",
          content: [
            { type: "text", text: "Plain " },
            {
              type: "text",
              text: "Italic",
              marks: [{ type: "italic" }],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Marked",
              marks: [
                { type: "highlight" },
                { type: "link", attrs: { href: "https://example.com" } },
              ],
            },
          ],
        },
      ],
    });
    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-H",
      "PRIVATE-I",
      "PRIVATE-D2",
      "PRIVATE-C",
      "PRIVATE-T",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("keeps prompt-box chip attributes and decoded-only mention attributes while dropping junk, uploadState, and non-scalar values", () => {
    const mentionCases: ReadonlyArray<{
      readonly name: string;
      readonly attrs: Record<string, unknown>;
      readonly expectedAttrs: Record<string, unknown>;
      readonly absentMarkers: readonly string[];
    }> = [
      {
        name: "file mention with relPath, id, and non-scalar description",
        attrs: {
          contextType: "file",
          id: "file-1",
          path: "src/app.ts",
          relPath: "src/app.ts",
          absolutePath: "/repo/src/app.ts",
          description: { nested: "PRIVATE-NON-SCALAR" },
          junk: "PRIVATE-J-FILE",
        },
        expectedAttrs: {
          contextType: "file",
          id: "file-1",
          path: "src/app.ts",
          relPath: "src/app.ts",
          absolutePath: "/repo/src/app.ts",
        },
        absentMarkers: ["PRIVATE-J-FILE", "PRIVATE-NON-SCALAR"],
      },
      {
        name: "git against_commit mention",
        attrs: {
          contextType: "git",
          gitType: "against_commit",
          path: "git:against_commit:abc1234",
          commitHash: "abc1234",
          branchName: "main",
          label: "abc1234",
          junk: "PRIVATE-J-GIT",
        },
        expectedAttrs: {
          contextType: "git",
          gitType: "against_commit",
          path: "git:against_commit:abc1234",
          commitHash: "abc1234",
          branchName: "main",
          label: "abc1234",
        },
        absentMarkers: ["PRIVATE-J-GIT"],
      },
      {
        name: "chat mention",
        attrs: {
          contextType: "chat",
          epicId: "epic-1",
          id: "chat-1",
          chatId: "chat-1",
          path: "chat:epic-1/chat-1",
          label: "Builder",
          junk: "PRIVATE-J-CHAT",
        },
        expectedAttrs: {
          contextType: "chat",
          epicId: "epic-1",
          id: "chat-1",
          chatId: "chat-1",
          path: "chat:epic-1/chat-1",
          label: "Builder",
        },
        absentMarkers: ["PRIVATE-J-CHAT"],
      },
      {
        name: "terminal mention",
        attrs: {
          contextType: "terminal",
          epicId: "epic-1",
          terminalId: "term-9",
          path: "terminal:epic-1/term-9",
          label: "zsh",
          junk: "PRIVATE-J-TERM",
        },
        expectedAttrs: {
          contextType: "terminal",
          epicId: "epic-1",
          terminalId: "term-9",
          path: "terminal:epic-1/term-9",
          label: "zsh",
        },
        absentMarkers: ["PRIVATE-J-TERM"],
      },
      {
        name: "bot mention",
        attrs: {
          contextType: "bot",
          epicId: "epic-1",
          botId: "bot-1",
          botTrunkChatId: "trunk-42",
          path: "bot:bot-1",
          label: "Reviewer",
          junk: "PRIVATE-J-BOT",
        },
        expectedAttrs: {
          contextType: "bot",
          epicId: "epic-1",
          botId: "bot-1",
          botTrunkChatId: "trunk-42",
          path: "bot:bot-1",
          label: "Reviewer",
        },
        absentMarkers: ["PRIVATE-J-BOT"],
      },
      {
        name: "enterprise GitHub PR mention",
        attrs: {
          contextType: "github_pull_request",
          githubHost: "git.corp.example",
          organizationLogin: "acme",
          repositoryName: "app",
          issueNumber: 42,
          path: "github-pr:acme/app#42",
          url: "https://git.corp.example/acme/app/pull/42",
          label: "PR #42",
          junk: "PRIVATE-J-GH",
        },
        expectedAttrs: {
          contextType: "github_pull_request",
          githubHost: "git.corp.example",
          organizationLogin: "acme",
          repositoryName: "app",
          issueNumber: 42,
          path: "github-pr:acme/app#42",
          url: "https://git.corp.example/acme/app/pull/42",
          label: "PR #42",
        },
        absentMarkers: ["PRIVATE-J-GH"],
      },
      {
        name: "worktree mention with decoded-only attrs",
        attrs: {
          contextType: "worktree",
          worktreePath: "/wt/feat",
          branch: "feat",
          isMain: false,
          path: "wt/feat",
          label: "feat",
          junk: "PRIVATE-J-WT",
        },
        expectedAttrs: {
          contextType: "worktree",
          worktreePath: "/wt/feat",
          branch: "feat",
          isMain: false,
          path: "wt/feat",
          label: "feat",
        },
        absentMarkers: ["PRIVATE-J-WT"],
      },
    ];

    for (const c of mentionCases) {
      expect(mentionAttachmentFromAttrs(c.attrs), c.name).not.toBeNull();
      const doc: JsonContent = {
        type: "doc",
        content: [{ type: "mention", attrs: c.attrs }],
      };
      const copy = richTextCopy(doc);
      expect(copy.content?.[0]?.attrs, c.name).toEqual(c.expectedAttrs);
      const json = JSON.stringify(copy);
      for (const marker of c.absentMarkers) {
        expect(json, `${c.name}: ${marker}`).not.toContain(marker);
      }
    }

    const otherChips: JsonContent = {
      type: "doc",
      content: [
        {
          type: "slashCommand",
          attrs: {
            commandName: "review",
            kind: "skill",
            harnessId: "claude",
            junk: "PRIVATE-J-SLASH",
          },
        },
        {
          type: "fileAttachment",
          attrs: {
            id: "fa-1",
            hash: VALID_HASH,
            fileName: "report.pdf",
            mediaType: "application/pdf",
            size: 128,
            uploadState: "PRIVATE-UPLOAD-STATE",
            junk: "PRIVATE-J-FILE-ATT",
          },
        },
        {
          type: "sourcedQuote",
          attrs: {
            sourceType: "artifact",
            sourceId: "art-1",
            sourceEpicId: "epic-1",
            junk: "PRIVATE-J-QUOTE",
          },
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Quoted" }] },
          ],
        },
      ],
    };
    const otherCopy = richTextCopy(otherChips);
    expect(otherCopy.content?.[0]?.attrs).toEqual({
      commandName: "review",
      kind: "skill",
      harnessId: "claude",
    });
    expect(otherCopy.content?.[1]?.attrs).toEqual({
      id: "fa-1",
      hash: VALID_HASH,
      fileName: "report.pdf",
      mediaType: "application/pdf",
      size: 128,
    });
    expect(otherCopy.content?.[2]?.attrs).toEqual({
      sourceType: "artifact",
      sourceId: "art-1",
      sourceEpicId: "epic-1",
    });
    const otherJson = JSON.stringify(otherCopy);
    for (const marker of [
      "PRIVATE-J-SLASH",
      "PRIVATE-UPLOAD-STATE",
      "PRIVATE-J-FILE-ATT",
      "PRIVATE-J-QUOTE",
    ]) {
      expect(otherJson).not.toContain(marker);
    }
  });

  it("preserves legacy terminal-agent mention and bare-slash command spellings", () => {
    const legacyMentionAttrs = {
      contextType: "terminal-agent",
      epicId: "epic-1",
      id: "chat-1",
      label: "Legacy",
      junk: "PRIVATE-LEG-M",
    };
    const legacySlashAttrs = {
      commandName: "/",
      junk: "PRIVATE-LEG-S",
    };
    const doc: JsonContent = {
      type: "doc",
      content: [
        { type: "mention", attrs: legacyMentionAttrs },
        { type: "slashCommand", attrs: legacySlashAttrs },
      ],
    };

    const copy = richTextCopy(doc);
    const copiedMention = copy.content?.[0];
    const copiedSlash = copy.content?.[1];

    expect(copiedMention?.attrs).toEqual({
      contextType: "terminal-agent",
      epicId: "epic-1",
      id: "chat-1",
      label: "Legacy",
    });
    expect(mentionPlainTextFromAttrs(copiedMention?.attrs)).toBe(
      mentionPlainTextFromAttrs(legacyMentionAttrs),
    );
    expect(copiedSlash?.attrs).toEqual({ commandName: "/" });
    expect(slashCommandPlainTextFromAttrs(copiedSlash?.attrs)).toBe(
      slashCommandPlainTextFromAttrs(legacySlashAttrs),
    );
    const json = JSON.stringify(copy);
    expect(json).not.toContain("PRIVATE-LEG-M");
    expect(json).not.toContain("PRIVATE-LEG-S");
  });

  it("keeps courierReplyTo only on the document's leading blockquote and drops it elsewhere", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: {
              kind: "block",
              blockId: "b1",
              extra: "PRIVATE-Q-EXTRA",
            },
          },
          content: [
            { type: "paragraph", content: [{ type: "text", text: "First" }] },
          ],
        },
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: {
              kind: "block",
              blockId: "PRIVATE-Q-LATER",
            },
          },
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Second" }] },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "blockquote",
                  attrs: {
                    courierReplyTo: {
                      kind: "message",
                      messageId: "PRIVATE-Q-LIST",
                    },
                  },
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "In list" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "doc",
          content: [
            {
              type: "blockquote",
              attrs: {
                courierReplyTo: {
                  kind: "message",
                  messageId: "PRIVATE-Q-NESTED-DOC",
                },
              },
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "In nested doc" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const copy = richTextCopy(doc);
    expect(copy.content?.[0]?.attrs).toEqual({
      courierReplyTo: { kind: "block", blockId: "b1" },
    });
    expect(copy.content?.[1]?.attrs).toBeUndefined();
    expect(
      copy.content?.[2]?.content?.[0]?.content?.[0]?.attrs,
    ).toBeUndefined();
    expect(copy.content?.[3]?.content?.[0]?.attrs).toBeUndefined();

    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-Q-EXTRA",
      "PRIVATE-Q-LATER",
      "PRIVATE-Q-LIST",
      "PRIVATE-Q-NESTED-DOC",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("keeps personReaction attrs only when the whole document is a valid reaction", () => {
    const validReaction: JsonContent = {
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
                extra: "PRIVATE-RX",
              },
              content: [{ type: "text", text: "\u{1F44D}" }],
            },
          ],
        },
      ],
    };
    const validCopy = richTextCopy(validReaction);
    expect(personReactionOfContent(validReaction)).not.toBeNull();
    expect(personReactionOfContent(validCopy)).toEqual(
      personReactionOfContent(validReaction),
    );
    expect(JSON.stringify(validCopy)).not.toContain("PRIVATE-RX");

    const markedReaction: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "personReaction",
              attrs: {
                onMessageId: "PRIVATE-RX-MARKED-MSG",
                onBlockId: "b-1",
                emoji: "\u{1F44D}",
              },
              content: [
                {
                  type: "text",
                  text: "\u{1F44D}",
                  marks: [{ type: "highlight" }],
                },
              ],
            },
          ],
        },
      ],
    };
    const markedCopy = richTextCopy(markedReaction);
    expect(personReactionOfContent(markedReaction)).toBeNull();
    expect(personReactionOfContent(markedCopy)).toBeNull();
    expect(markedCopy.content?.[0]?.content?.[0]?.attrs).toBeUndefined();
    expect(JSON.stringify(markedCopy)).not.toContain("PRIVATE-RX-MARKED-MSG");

    const mixedDoc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "personReaction",
              attrs: {
                onMessageId: "PRIVATE-RX-MIX-MSG",
                onBlockId: "b-1",
                emoji: "\u{1F44D}",
              },
              content: [{ type: "text", text: "\u{1F44D}" }],
            },
            { type: "text", text: " and words" },
          ],
        },
      ],
    };
    const mixedCopy = richTextCopy(mixedDoc);
    expect(personReactionOfContent(mixedDoc)).toBeNull();
    expect(personReactionOfContent(mixedCopy)).toBeNull();
    expect(mixedCopy.content?.[0]?.content?.[0]?.attrs).toBeUndefined();
    expect(JSON.stringify(mixedCopy)).not.toContain("PRIVATE-RX-MIX-MSG");
  });

  it("extracts payload-bearing gallery images in order and strips inline bytes whenever a hash is present", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "attachmentGroup",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "imageAttachment",
                  attrs: {
                    id: "img-1",
                    fileName: "first.png",
                    mimeType: "image/png",
                    hash: VALID_HASH,
                    size: 100,
                    extra: "PRIVATE-IMG-1",
                  },
                },
              ],
            },
            {
              type: "imageAttachment",
              attrs: {
                id: "PRIVATE-IMG-2",
                fileName: "PRIVATE-EMPTY.png",
                mimeType: "image/png",
                size: 0,
              },
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "PRIVATE-PROSE" }],
            },
            {
              type: "imageAttachment",
              attrs: {
                id: "img-3",
                fileName: "third.png",
                mimeType: "image/png",
                hash: VALID_HASH_2,
                b64content: "PRIVATE-B64-3",
                size: 200,
              },
            },
          ],
        },
        {
          type: "imageAttachment",
          attrs: {
            id: "img-inline",
            fileName: "inline.png",
            mimeType: "image/png",
            hash: VALID_HASH_3,
            b64content: "PRIVATE-B64-INLINE",
            size: 300,
          },
        },
      ],
    };

    const copy = richTextCopy(doc);
    const group = copy.content?.[0];
    expect(group?.type).toBe("attachmentGroup");
    expect(group?.content).toEqual([
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "first.png",
          mimeType: "image/png",
          hash: VALID_HASH,
          size: 100,
        },
      },
      {
        type: "imageAttachment",
        attrs: {
          id: "img-3",
          fileName: "third.png",
          mimeType: "image/png",
          hash: VALID_HASH_2,
          size: 200,
        },
      },
    ]);

    const inlineImg = copy.content?.[1];
    expect(inlineImg).toEqual({
      type: "imageAttachment",
      attrs: {
        id: "img-inline",
        fileName: "inline.png",
        mimeType: "image/png",
        hash: VALID_HASH_3,
        size: 300,
      },
    });

    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-IMG-1",
      "PRIVATE-IMG-2",
      "PRIVATE-EMPTY.png",
      "PRIVATE-PROSE",
      "PRIVATE-B64-3",
      "PRIVATE-B64-INLINE",
    ]) {
      expect(json).not.toContain(marker);
    }
  });
});
