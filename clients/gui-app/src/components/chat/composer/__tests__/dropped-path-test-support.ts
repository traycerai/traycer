import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DroppedPath } from "@traycer/protocol/common/dropped-path";

export const DROPPED_PATH_RECORD: DroppedPath = {
  hostId: "H1",
  hostName: "Ava's Mac",
  path: "/Users/ava/work/app/data/orders.csv",
  text: "data/orders.csv",
};

/** Keeps its exact type, so that a test can take the path's node from it. */
export function droppedPathDocument(record: DroppedPath, text: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text,
            marks: [
              {
                type: "code",
                attrs: { droppedPath: record },
              },
            ],
          },
        ],
      },
    ],
  } satisfies JsonContent;
}

/** `abc` as inline code, a plain space, then the dropped path. */
export function droppedPathAfterCode(): JsonContent {
  const [path] = droppedPathDocument(
    DROPPED_PATH_RECORD,
    DROPPED_PATH_RECORD.text,
  ).content;
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "abc", marks: [{ type: "code" }] },
          { type: "text", text: " " },
          ...path.content,
        ],
      },
    ],
  };
}
