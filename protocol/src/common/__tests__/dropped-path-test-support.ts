import type { JsonContent } from "../registry";
import type { DroppedPath } from "../dropped-path";

export const DROPPED_PATH_RECORD: DroppedPath = {
  hostId: "H1",
  hostName: "Ava's Mac",
  path: "/Users/ava/work/app/data/orders.csv",
  text: "data/orders.csv",
};

export function droppedPathDocument(
  record: DroppedPath,
  text: string,
): JsonContent {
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
  };
}
