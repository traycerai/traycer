import type {
  CommentsListThreadsResponse,
  CommentsSetThreadStatusResponse,
} from "@traycer/protocol/host/comments";
import { describe, expect, it } from "vitest";
import {
  formatCommentsListThreadsXml,
  formatCommentsSetThreadStatusResponse,
} from "../comments-xml-formatting";

function textContent(text: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

describe("comments XML formatting", () => {
  it("formats structured list responses as escaped traycer comments XML", () => {
    const response: CommentsListThreadsResponse = {
      artifacts: [
        {
          artifactPath: "/tmp/spec-a/index.md",
          kind: "spec",
          title: "Spec & A",
          warning: null,
          threads: [
            {
              thread: {
                threadId: "thread-&",
                resolved: false,
                createdAt: Date.parse("2026-06-17T10:15:00.000Z"),
                data: {
                  createdByUserId: "user-1",
                  createdByHandle: "alice",
                  quotedText: "quote & <tag>",
                },
                comments: [
                  {
                    commentId: "comment-1",
                    content: textContent("body & <tag> \u{1F642}\u0007"),
                    createdAt: Date.parse("2026-06-17T10:16:00.000Z"),
                    updatedAt: null,
                    author: { userId: "user-1", fallbackHandle: "alice" },
                  },
                ],
              },
              anchorStatus: "present",
              anchorOrder: 4,
              anchorWarning: null,
            },
            {
              thread: {
                threadId: "thread-resolved",
                resolved: true,
                createdAt: Date.parse("2026-06-17T10:20:00.000Z"),
                data: {
                  createdByUserId: "user-2",
                  createdByHandle: null,
                  quotedText: "old wording",
                },
                comments: [
                  {
                    commentId: "comment-2",
                    content: textContent("fixed"),
                    createdAt: Date.parse("2026-06-17T10:21:00.000Z"),
                    updatedAt: Date.parse("2026-06-17T10:22:00.000Z"),
                    author: { userId: "user-2", fallbackHandle: null },
                  },
                ],
              },
              anchorStatus: "unavailable",
              anchorOrder: null,
              anchorWarning: "failed to parse anchor position",
            },
          ],
        },
      ],
    };

    const xml = formatCommentsListThreadsXml({
      response,
      platform: "POSIX",
      query: {
        artifactPaths: null,
        status: "all",
      },
    });

    expect(xml).toBe(`<traycer_comments>

<artifact path="/tmp/spec-a/index.md" kind="spec" title="Spec &amp; A">

<thread id="thread-&amp;" author="alice" created_at="2026-06-17T10:15:00.000Z" status="open">
<quoted_section anchor="present">quote &amp; &lt;tag&gt;</quoted_section>
<comment id="comment-1" n="1" author="alice" created_at="2026-06-17T10:16:00.000Z">
body &amp; &lt;tag&gt; \u{1F642}\uFFFD
</comment>
</thread>

<thread id="thread-resolved" user_id="user-2" created_at="2026-06-17T10:20:00.000Z" status="resolved">
<quoted_section anchor="unavailable" reason="failed to parse anchor position">old wording</quoted_section>
<comment id="comment-2" n="1" user_id="user-2" created_at="2026-06-17T10:21:00.000Z" edited_at="2026-06-17T10:22:00.000Z">
fixed
</comment>
</thread>

</artifact>

</traycer_comments>
`);
    expect(xml).not.toContain("generated");
    expect(xml).not.toContain("do not edit");
    expect(xml).not.toContain("total_threads");
  });

  it.each([
    {
      on: "a bare spot",
      page: "p1",
      noteId: undefined,
      spot: undefined,
      tag: '<canvas_point page="p1" x="123" y="568"/>',
    },
    {
      on: "a drawn item",
      page: "p1",
      noteId: "note-7",
      spot: undefined,
      tag: '<canvas_point note="note-7"/>',
    },
    {
      on: "an item whose key holds line breaks",
      page: "p1",
      noteId: "a\nb\tc\r",
      spot: undefined,
      tag: '<canvas_point note="a&#10;b&#9;c&#13;"/>',
    },
    {
      on: "an item whose key XML cannot carry",
      page: "p1",
      noteId: "a\u0000b\uFFFF",
      spot: undefined,
      tag: '<canvas_point note_json="&quot;a\\u0000b\\uffff&quot;"/>',
    },
    {
      on: "a page whose key XML cannot carry",
      page: "p\uFFFE",
      noteId: undefined,
      spot: undefined,
      tag: '<canvas_point page_json="&quot;p\\ufffe&quot;" x="123" y="568"/>',
    },
    {
      on: "a spot of a board",
      page: "p1",
      noteId: undefined,
      spot: { board: "boards/a.html", boardX: 12.6, boardY: 0.4 },
      tag: '<canvas_point board="boards/a.html" x="13" y="0"/>',
    },
  ])(
    "renders where a canvas-point thread on $on points, with no quoted section",
    ({ page, noteId, spot, tag }) => {
      const response: CommentsListThreadsResponse = {
        artifacts: [
          {
            artifactPath: "/tmp/canvas-a/canvas.json",
            kind: "canvas",
            title: "Canvas A",
            warning: null,
            threads: [
              {
                thread: {
                  threadId: "thread-point",
                  resolved: false,
                  createdAt: Date.parse("2026-06-17T10:15:00.000Z"),
                  data: {
                    createdByUserId: "user-1",
                    createdByHandle: "alice",
                    quotedText: "",
                    anchorKind: "canvas-point",
                    page,
                    x: 123.4,
                    y: 567.8,
                    noteId,
                    ...spot,
                  },
                  comments: [
                    {
                      commentId: "comment-1",
                      content: textContent("look here"),
                      createdAt: Date.parse("2026-06-17T10:16:00.000Z"),
                      updatedAt: null,
                      author: { userId: "user-1", fallbackHandle: "alice" },
                    },
                  ],
                },
                anchorStatus: "present",
                anchorOrder: null,
                anchorWarning: null,
              },
            ],
          },
        ],
      };

      const xml = formatCommentsListThreadsXml({
        response,
        platform: "POSIX",
        query: { artifactPaths: null, status: "all" },
      });

      expect(xml).toContain(tag);
      expect(xml).not.toContain("quoted_section");
    },
  );

  it("formats zero matching list responses as plain text", () => {
    expect(
      formatCommentsListThreadsXml({
        response: { artifacts: [] },
        platform: "POSIX",
        query: {
          artifactPaths: null,
          status: "all",
        },
      }),
    ).toBe("No comments found in the task.");

    expect(
      formatCommentsListThreadsXml({
        response: {
          artifacts: [
            {
              artifactPath: "/tmp/spec-a/index.md",
              kind: "spec",
              title: "Spec A",
              warning: null,
              threads: [],
            },
          ],
        },
        platform: "POSIX",
        query: {
          artifactPaths: ["/tmp/spec-a/index.md"],
          status: "open",
        },
      }),
    ).toBe("No open comments found in the selected artifacts.");
  });

  it("formats artifact warnings even when no matching threads exist", () => {
    expect(
      formatCommentsListThreadsXml({
        response: {
          artifacts: [
            {
              artifactPath: "/tmp/spec-a/index.md",
              kind: "spec",
              title: "Spec A",
              warning: "artifact comments are not available",
              threads: [],
            },
          ],
        },
        platform: "POSIX",
        query: {
          artifactPaths: ["/tmp/spec-a/index.md"],
          status: "all",
        },
      }),
    ).toBe(`<traycer_comments>

<artifact path="/tmp/spec-a/index.md" kind="spec" title="Spec A">
<warning>artifact comments are not available</warning>

</artifact>

</traycer_comments>
`);
  });

  it("gives a path XML cannot carry as the JSON string that names it", () => {
    const xml = formatCommentsListThreadsXml({
      response: {
        artifacts: [
          {
            artifactPath: "/tmp/spec\u0001a/index.md",
            kind: "spec",
            title: "Spec A",
            warning: "artifact comments are not available",
            threads: [],
          },
        ],
      },
      platform: "POSIX",
      query: { artifactPaths: null, status: "all" },
    });

    expect(xml).toContain(
      '<artifact path_json="&quot;/tmp/spec\\u0001a/index.md&quot;" kind="spec"',
    );
  });

  it("formats set-status responses", () => {
    const response: CommentsSetThreadStatusResponse = {
      updated: [
        {
          artifactPath: "/tmp/spec-a/index.md",
          threadId: "thread-open",
          status: "resolved",
        },
      ],
      failed: [
        {
          artifactPath: "/tmp/spec-a/index.md",
          threadId: "thread-missing",
          reason: "thread not found",
        },
      ],
    };

    expect(formatCommentsSetThreadStatusResponse(response)).toBe(
      [
        "Updated status for 1 threads.",
        "",
        "Failed to update status for 1 threads:",
        "- /tmp/spec-a/index.md thread-missing: thread not found",
      ].join("\n"),
    );
  });
});
