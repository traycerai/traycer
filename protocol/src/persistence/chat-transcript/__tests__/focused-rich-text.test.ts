/**
 * Field spec — what the app's composer renderer reads per node kind
 * (`clients/gui-app/src/components/chat/composer/content-renderer/render-node.tsx`,
 * `render-marks.tsx`, and `nodes/composer-mention-decorator.tsx`), and what
 * `richTextCopy` keeps:
 *
 * - text: `text` and `marks`. `bold`, `italic`, `strike`, `underline`, and
 *   `code` are read by kind; `link` reads `href`; any other mark is ignored.
 * - paragraph, bulletList, listItem, blockquote, sourcedQuote, doc: children.
 *   `blockquote` also has `courierReplyTo` (`{kind:"block",blockId}` or
 *   `{kind:"message",messageId}`), which the reply quote strip reads.
 * - orderedList: `start`.
 * - codeBlock: `language`, plus each child's `text` joined (unmarked).
 * - hardBreak: nothing.
 * - attachmentGroup: hidden inline; the gallery reads only its images.
 * - imageAttachment: `id`, `fileName`, `mimeType`, `hash`, `b64content`,
 *   `size`, `byHashEligible`.
 * - fileAttachment: `id`, `hash`, `fileName`, `mediaType`, `size`, read
 *   through `fileAttachmentAttrsOf`; when that is null, `fileName` alone.
 * - mention, through `drawnMentionFromAttrs`, per kind:
 *   - file/folder: `path` and `absolutePath`;
 *   - worktree: `worktreePath`, `path`, `label`, `description`;
 *   - git: `path`, `gitType`, `label`, `description`;
 *   - host: `hostId`, `label`, `description`;
 *   - browser-tab: `tabId`, `sessionId`, `label`, `url`;
 *   - github (`github_pull_request` / `github_issue`): `organizationLogin`,
 *     `repositoryName`, `issueNumber`, `path`, `label`, `description`;
 *   - entity: `epicId`, `path`, `label`, `description`, `chatId`,
 *     `artifactId`, `artifactType`;
 *   - every kind: clipboard text `@path`; an undecodable mention draws `""`.
 * - slashCommand: the name (`slashCommandNameFromAttrs`) and whether the
 *   trigger is `$`.
 * - personReaction: `onMessageId`, `onBlockId`, `emoji`, children.
 * - any other kind: its children only (becomes a `doc` container). A node
 *   with no `type` is drawn as text and stays typeless.
 */

import { describe, expect, it } from "vitest";
import { drawnMentionFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import {
  extractPlainTextFromComposerJSONContent,
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
  slashCommandPlainTextFromAttrs,
} from "@traycer/protocol/common/composer-plain-text";
import { fileAttachmentAttrsOf } from "@traycer/protocol/common/file-attachment";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";

const VALID_HASH = "a".repeat(64);

describe("focused-rich-text", () => {
  it("strips private attrs, marks, non-image attachmentGroup children, and extra reply/chip fields from a schema-valid document", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { draft: "PRIVATE-DRAFT", history: ["PRIVATE-H"] },
          content: [
            { type: "text", text: "Hello " },
            {
              type: "text",
              text: "world",
              marks: [{ type: "bold", attrs: { m: "PRIVATE-MARK" } }],
            },
          ],
        },
        {
          type: "attachmentGroup",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "PRIVATE-PROSE" }],
            },
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                fileName: "shot.png",
                mimeType: "image/png",
                hash: VALID_HASH,
                b64content: "AAAA",
                size: 42,
                byHashEligible: true,
                uploadState: "PRIVATE-U",
              },
            },
          ],
        },
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: {
              kind: "block",
              blockId: "b1",
              extra: "PRIVATE-Q",
            },
          },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Quoted line" }],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: {
                contextType: "file",
                path: "src/app.ts",
                absolutePath: "/repo/src/app.ts",
                secret: "PRIVATE-M",
              },
            },
            {
              type: "fileAttachment",
              attrs: {
                id: "file-1",
                hash: VALID_HASH,
                fileName: "report.pdf",
                mediaType: "application/pdf",
                size: 512,
                uploadState: "pending",
                note: "PRIVATE-F",
              },
            },
          ],
        },
      ],
    };

    const copy = richTextCopy(doc);
    expect(extractPlainTextFromComposerJSONContent(copy)).toBe(
      extractPlainTextFromComposerJSONContent(doc),
    );

    const paragraph = copy.content?.[0];
    expect(paragraph?.attrs).toBeUndefined();
    expect(paragraph?.content?.[1]?.marks).toEqual([{ type: "bold" }]);

    const group = copy.content?.[1];
    expect(group?.type).toBe("attachmentGroup");
    expect(group?.content).toHaveLength(1);
    expect(group?.content?.[0]).toEqual({
      type: "imageAttachment",
      attrs: {
        id: "img-1",
        fileName: "shot.png",
        mimeType: "image/png",
        hash: VALID_HASH,
        b64content: "AAAA",
        size: 42,
        byHashEligible: true,
      },
    });

    const quote = copy.content?.[2];
    expect(quote?.attrs).toEqual({
      courierReplyTo: { kind: "block", blockId: "b1" },
    });

    const fileNode = copy.content?.[3]?.content?.[1];
    expect(fileAttachmentAttrsOf(fileNode?.attrs)).toEqual({
      id: "file-1",
      hash: VALID_HASH,
      fileName: "report.pdf",
      mediaType: "application/pdf",
      size: 512,
    });

    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-DRAFT",
      "PRIVATE-H",
      "PRIVATE-MARK",
      "PRIVATE-PROSE",
      "PRIVATE-Q",
      "PRIVATE-M",
      "PRIVATE-U",
      "PRIVATE-F",
      "pending",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("preserves drawn mention fields and clipboard plain text across all mention kinds while stripping extra attrs", () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly attrs: Record<string, unknown>;
      readonly marker: string;
    }> = [
      {
        name: "file",
        attrs: {
          contextType: "file",
          path: "src/index.ts",
          absolutePath: "/repo/src/index.ts",
          secret: "PRIVATE-M-FILE",
        },
        marker: "PRIVATE-M-FILE",
      },
      {
        name: "folder",
        attrs: {
          contextType: "folder",
          path: "src/utils",
          absolutePath: "/repo/src/utils",
          secret: "PRIVATE-M-FOLDER",
        },
        marker: "PRIVATE-M-FOLDER",
      },
      {
        name: "worktree",
        attrs: {
          contextType: "worktree",
          worktreePath: "/wt/feat",
          path: "wt/feat",
          label: "feat",
          description: "Feature branch",
          secret: "PRIVATE-M-WT",
        },
        marker: "PRIVATE-M-WT",
      },
      {
        name: "git",
        attrs: {
          contextType: "git",
          path: "commit:abc123",
          gitType: "commit",
          label: "abc123",
          description: "Initial commit",
          secret: "PRIVATE-M-GIT",
        },
        marker: "PRIVATE-M-GIT",
      },
      {
        name: "host",
        attrs: {
          contextType: "host",
          hostId: "host-1",
          label: "Build Box",
          description: "Linux",
          secret: "PRIVATE-M-HOST",
        },
        marker: "PRIVATE-M-HOST",
      },
      {
        name: "browser-tab",
        attrs: {
          contextType: "browser-tab",
          tabId: "tab-1",
          sessionId: "sess-1",
          label: "Docs",
          url: "https://example.com/docs",
          secret: "PRIVATE-M-TAB",
        },
        marker: "PRIVATE-M-TAB",
      },
      {
        name: "github_pull_request",
        attrs: {
          contextType: "github_pull_request",
          organizationLogin: "acme",
          repositoryName: "app",
          issueNumber: 42,
          path: "acme/app#42",
          label: "PR #42",
          description: "Fix bug",
          secret: "PRIVATE-M-GH-PR",
        },
        marker: "PRIVATE-M-GH-PR",
      },
      {
        name: "github_issue",
        attrs: {
          contextType: "github_issue",
          organizationLogin: "acme",
          repositoryName: "app",
          issueNumber: 7,
          path: "acme/app#7",
          label: "Issue #7",
          description: "Crash",
          secret: "PRIVATE-M-GH-ISSUE",
        },
        marker: "PRIVATE-M-GH-ISSUE",
      },
      {
        name: "entity",
        attrs: {
          contextType: "artifact",
          epicId: "epic-1",
          path: "artifact:epic-1/art-1",
          label: "Design Spec",
          description: "Spec doc",
          chatId: "chat-1",
          artifactId: "art-1",
          artifactType: "spec",
          secret: "PRIVATE-M-ENTITY",
        },
        marker: "PRIVATE-M-ENTITY",
      },
    ];

    for (const c of cases) {
      const orig: JsonContent = { type: "mention", attrs: c.attrs };
      const copy = richTextCopy(orig);
      expect(JSON.stringify(copy), c.name).not.toContain(c.marker);
      expect(drawnMentionFromAttrs(copy.attrs), c.name).toEqual(
        drawnMentionFromAttrs(orig.attrs),
      );
      expect(mentionPlainTextFromAttrs(copy.attrs), c.name).toBe(
        mentionPlainTextFromAttrs(orig.attrs),
      );
    }
  });

  it("normalizes legacy terminal-agent mentions to chat mentions as drawnMentionFromAttrs does", () => {
    const orig: JsonContent = {
      type: "mention",
      attrs: {
        contextType: "terminal-agent",
        epicId: "e",
        id: "c1",
        secret: "PRIVATE-LEGACY",
      },
    };
    const copy = richTextCopy(orig);
    const decoded = drawnMentionFromAttrs(copy.attrs);
    expect(decoded).toEqual(drawnMentionFromAttrs(orig.attrs));
    expect(decoded).toMatchObject({
      contextType: "chat",
      chatId: "c1",
      path: "chat:e/c1",
    });
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-LEGACY");
  });

  it("empties attrs of an unknown mention kind", () => {
    const orig: JsonContent = {
      type: "mention",
      attrs: { contextType: "weird", label: "PRIVATE-L" },
    };
    const copy = richTextCopy(orig);
    expect(copy).toEqual({ type: "mention", attrs: {} });
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-L");
  });

  it("normalizes string fileAttachment sizes and keeps only fileName when hash is invalid", () => {
    const stringSize: JsonContent = {
      type: "fileAttachment",
      attrs: {
        id: "f-1",
        hash: VALID_HASH,
        fileName: "data.csv",
        mediaType: "text/csv",
        size: "123",
        extra: "PRIVATE-SIZE",
      },
    };
    const stringSizeCopy = richTextCopy(stringSize);
    expect(fileAttachmentAttrsOf(stringSizeCopy.attrs)).toEqual({
      id: "f-1",
      hash: VALID_HASH,
      fileName: "data.csv",
      mediaType: "text/csv",
      size: 123,
    });
    expect(fileAttachmentAttrsOf(stringSizeCopy.attrs)).toEqual(
      fileAttachmentAttrsOf(stringSize.attrs),
    );
    expect(JSON.stringify(stringSizeCopy)).not.toContain("PRIVATE-SIZE");

    const badHash: JsonContent = {
      type: "fileAttachment",
      attrs: {
        id: "f-2",
        hash: "not-a-valid-hash",
        fileName: "notes.txt",
        mediaType: "text/plain",
        size: 10,
        secret: "PRIVATE-BAD-HASH",
      },
    };
    const badHashCopy = richTextCopy(badHash);
    expect(badHashCopy).toEqual({
      type: "fileAttachment",
      attrs: { fileName: "notes.txt" },
    });
    const badJson = JSON.stringify(badHashCopy);
    expect(badJson).not.toContain("PRIVATE-BAD-HASH");
    expect(badJson).not.toContain("not-a-valid-hash");
  });

  it("keeps slashCommand name and $ trigger while dropping extra attrs, and normalizes legacy name attr", () => {
    const dollarCmd: JsonContent = {
      type: "slashCommand",
      attrs: { commandName: "/review", trigger: "$", junk: "PRIVATE-S" },
    };
    const dollarCopy = richTextCopy(dollarCmd);
    expect(slashCommandLabelFromAttrs(dollarCopy.attrs)).toBe("$review");
    expect(slashCommandLabelFromAttrs(dollarCopy.attrs)).toBe(
      slashCommandLabelFromAttrs(dollarCmd.attrs),
    );
    expect(slashCommandPlainTextFromAttrs(dollarCopy.attrs)).toBe("/review");
    expect(slashCommandPlainTextFromAttrs(dollarCopy.attrs)).toBe(
      slashCommandPlainTextFromAttrs(dollarCmd.attrs),
    );
    expect(JSON.stringify(dollarCopy)).not.toContain("PRIVATE-S");

    const legacyName: JsonContent = {
      type: "slashCommand",
      attrs: { name: "x", junk: "PRIVATE-S2" },
    };
    const legacyCopy = richTextCopy(legacyName);
    expect(legacyCopy).toEqual({
      type: "slashCommand",
      attrs: { commandName: "x" },
    });
    expect(JSON.stringify(legacyCopy)).not.toContain("PRIVATE-S2");
  });

  it("keeps codeBlock language and child texts while stripping marks and extra attrs", () => {
    const orig: JsonContent = {
      type: "codeBlock",
      attrs: { language: "ts", extra: "PRIVATE-CB" },
      content: [
        {
          type: "text",
          text: "const a = 1;",
          marks: [{ type: "bold", attrs: { m: "PRIVATE-CB-MARK" } }],
        },
        { text: "\nconst b = 2;" },
      ],
    };
    const copy = richTextCopy(orig);
    expect(copy).toEqual({
      type: "codeBlock",
      attrs: { language: "ts" },
      content: [
        { type: "text", text: "const a = 1;" },
        { type: "text", text: "\nconst b = 2;" },
      ],
    });
    expect((copy.content ?? []).map((c) => c.text ?? "").join("")).toBe(
      "const a = 1;\nconst b = 2;",
    );
    const json = JSON.stringify(copy);
    expect(json).not.toContain("PRIVATE-CB");
    expect(json).not.toContain("PRIVATE-CB-MARK");
    expect(json).not.toContain("bold");
  });

  it("keeps numeric orderedList start and drops non-numeric start", () => {
    const numeric: JsonContent = {
      type: "orderedList",
      attrs: { start: 3, extra: "PRIVATE-OL" },
      content: [],
    };
    const numericCopy = richTextCopy(numeric);
    expect(numericCopy).toEqual({
      type: "orderedList",
      attrs: { start: 3 },
      content: [],
    });
    expect(JSON.stringify(numericCopy)).not.toContain("PRIVATE-OL");

    const nonNumeric: JsonContent = {
      type: "orderedList",
      attrs: { start: "PRIVATE-START" },
      content: [],
    };
    const nonNumericCopy = richTextCopy(nonNumeric);
    expect(nonNumericCopy).toEqual({
      type: "orderedList",
      content: [],
    });
    expect(JSON.stringify(nonNumericCopy)).not.toContain("PRIVATE-START");
  });

  it("keeps only href on link marks and drops unknown marks", () => {
    const orig: JsonContent = {
      type: "text",
      text: "click",
      marks: [
        { type: "link", attrs: { href: "https://x", target: "PRIVATE-T" } },
        { type: "highlight", attrs: { c: "PRIVATE-C" } },
      ],
    };
    const copy = richTextCopy(orig);
    expect(copy).toEqual({
      type: "text",
      text: "click",
      marks: [{ type: "link", attrs: { href: "https://x" } }],
    });
    const json = JSON.stringify(copy);
    expect(json).not.toContain("PRIVATE-T");
    expect(json).not.toContain("PRIVATE-C");
    expect(json).not.toContain("highlight");
  });

  it("flattens unknown node kinds into doc containers and keeps typeless nodes typeless", () => {
    const heading: JsonContent = {
      type: "heading",
      attrs: { level: 1, id: "PRIVATE-HD" },
      content: [{ type: "text", text: "Section" }],
    };
    const headingCopy = richTextCopy(heading);
    expect(headingCopy).toEqual({
      type: "doc",
      content: [{ type: "text", text: "Section" }],
    });
    expect(extractPlainTextFromComposerJSONContent(headingCopy)).toBe(
      extractPlainTextFromComposerJSONContent(heading),
    );
    expect(JSON.stringify(headingCopy)).not.toContain("PRIVATE-HD");

    const typeless: JsonContent = {
      text: "hi",
      marks: [{ type: "bold", attrs: { m: "PRIVATE-TL" } }],
    };
    const typelessCopy = richTextCopy(typeless);
    expect(typelessCopy).toEqual({
      text: "hi",
      marks: [{ type: "bold" }],
    });
    expect(typelessCopy.type).toBeUndefined();
    expect(JSON.stringify(typelessCopy)).not.toContain("PRIVATE-TL");
  });

  it("keeps personReaction attrs and children while stripping extra attrs", () => {
    const orig: JsonContent = {
      type: "personReaction",
      attrs: {
        onMessageId: "m-1",
        onBlockId: "b-1",
        emoji: "\u{1F44D}",
        extra: "PRIVATE-PR",
      },
      content: [{ type: "text", text: "nice" }],
    };
    const copy = richTextCopy(orig);
    expect(copy).toEqual({
      type: "personReaction",
      attrs: {
        onMessageId: "m-1",
        onBlockId: "b-1",
        emoji: "\u{1F44D}",
      },
      content: [{ type: "text", text: "nice" }],
    });
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-PR");
  });

  it("produces an independent copy unaffected by mutating the original", () => {
    const replyTarget: Record<string, unknown> = {
      kind: "message",
      messageId: "m-1",
    };
    const paragraph: JsonContent = {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "hello",
          marks: [{ type: "link", attrs: { href: "https://example.com" } }],
        },
      ],
    };
    const orig: JsonContent = {
      type: "blockquote",
      attrs: { courierReplyTo: replyTarget },
      content: [paragraph],
    };

    const copy = richTextCopy(orig);
    const snapshot = JSON.stringify(copy);

    replyTarget["messageId"] = "mutated";
    orig.content?.push({
      type: "paragraph",
      content: [{ type: "text", text: "extra" }],
    });
    if (paragraph.content?.[0]?.marks?.[0]?.attrs !== undefined) {
      paragraph.content[0].marks[0].attrs["href"] = "https://mutated.example";
    }

    expect(JSON.stringify(copy)).toBe(snapshot);
  });
});
