import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { attachedFragmentOf } from "@/editor-core/__tests__/artifact-ingest-readers";
import { markdownSerializerForExport } from "../export-markdown";

export function text(value: string, ...marks: string[]): JsonContent {
  return { type: "text", text: value, marks: marks.map((type) => ({ type })) };
}

export function paragraph(...content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

export function exported(...blocks: JsonContent[]) {
  const fragment = attachedFragmentOf(bundle.schema, {
    type: "doc",
    content: blocks,
  });
  try {
    return markdownSerializerForExport("markdown", false, 1)(fragment);
  } finally {
    fragment.doc?.destroy();
  }
}
