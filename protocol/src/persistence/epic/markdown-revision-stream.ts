import {
  commonRecordRegistry,
  type JsonContent,
} from "@traycer/protocol/common/registry";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import {
  isJsonValue,
  type JsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import {
  MarkdownRevisionSizeError,
  MAX_MARKDOWN_REVISION_BYTES,
} from "./markdown-revision-limits";
import {
  InvalidMarkdownRevisionError,
  markdownRevisionManifestSchema,
  markdownRevisionScalarsAsStoredSchema,
  markdownRevisionScalarsSchema,
  withoutStoredAssignee,
  type MarkdownRevisionManifest,
  type MarkdownRevisionScalars,
} from "./markdown-revision";
import {
  escapedText,
  jsonReader,
  preserved,
  utf8Writer,
  writeJson,
  type WriteText,
} from "./markdown-revision-json";

const blockSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

type WriteBytes = (bytes: Uint8Array) => void;

export interface MarkdownProjectionSink {
  block(node: JsonContent): void;
  /** A single text child with an empty text placeholder, preserving its marks. */
  textBlock(node: JsonContent, chunks: Iterable<string>): void;
  paragraph(chunks: Iterable<string>): void;
  /** Exact rendering, including block separators, before JSON escaping. */
  markdown: WriteText;
}

export type MarkdownProjection = (sink: MarkdownProjectionSink) => void;

function checked<T>(
  value: unknown,
  schema: { parse(raw: unknown): T },
): T & JsonValue {
  if (!isJsonValue(value))
    throw new InvalidMarkdownRevisionError("not a JSON value");
  const parsed = schema.parse(value);
  if (!isJsonValue(parsed) || !preserved(value, parsed))
    throw new InvalidMarkdownRevisionError(
      "the schema does not keep every field",
    );
  return parsed;
}

export function writeProjectedDocument(
  project: MarkdownProjection,
  emit: WriteBytes,
  markdown: WriteText,
): void {
  const { write, flush } = utf8Writer(emit);
  write('{"content":[');
  let comma = false;
  function block(node: JsonContent, chunks: Iterable<string> | null) {
    const checkedNode = checked(node, blockSchema);
    if (comma) write(",");
    comma = true;
    if (chunks === null) {
      writeJson(checkedNode, write, null);
      return;
    }
    const child = checkedNode.content?.[0];
    if (
      checkedNode.content?.length !== 1 ||
      child?.type !== "text" ||
      child.text !== ""
    )
      throw new InvalidMarkdownRevisionError(
        "expected a single text placeholder",
      );
    writeJson(checkedNode, write, { node: child, chunks });
  }
  project({
    block: (node) => block(node, null),
    textBlock: block,
    paragraph: (chunks) =>
      block(
        { type: "paragraph", content: [{ type: "text", text: "" }] },
        chunks,
      ),
    markdown,
  });
  write('],"type":"doc"}');
  flush();
}

type Metadata = {
  manifest: MarkdownRevisionManifest;
  scalars: MarkdownRevisionScalars;
};

/** Canonical order places the entire document before the rendering. The
 * caller can spool the escaped rendering to disk during one projection.
 * readMarkdown must replay exactly the bytes accepted by stageMarkdown. */
export function writeMarkdownRevisionProjection(
  input: Metadata & {
    project: MarkdownProjection;
    write: WriteBytes;
    stageMarkdown: WriteBytes;
    readMarkdown(): Iterable<Uint8Array>;
    documentBytes: WriteBytes;
  },
): void {
  const manifest = checked(input.manifest, markdownRevisionManifestSchema);
  const scalars = checked(input.scalars, markdownRevisionScalarsSchema);
  let byteLength = 0;
  function write(bytes: Uint8Array) {
    byteLength += bytes.byteLength;
    if (byteLength > MAX_MARKDOWN_REVISION_BYTES)
      throw new MarkdownRevisionSizeError();
    input.write(bytes);
  }
  const out = utf8Writer(write);
  const staging = utf8Writer(input.stageMarkdown);
  const escaped = escapedText(staging.write);
  out.write('{"document":');
  out.flush();
  writeProjectedDocument(
    input.project,
    (bytes) => {
      input.documentBytes(bytes);
      write(bytes);
    },
    escaped.append,
  );
  escaped.finish();
  staging.flush();
  out.write(',"format":1,"kind":"markdown","manifest":');
  writeJson(manifest, out.write, null);
  out.write(',"markdown":"');
  out.flush();
  for (const bytes of input.readMarkdown()) write(bytes);
  out.write('","scalars":');
  writeJson(scalars, out.write, null);
  out.write("}");
  out.flush();
}

/** Provisional until EOF and the caller's length and digest checks. The
 * projected doc has only content and type. Every node, mark and metadata
 * field still passes through the same schemas as a materialized envelope. */
export function readMarkdownRevisionProjection(
  input: Iterable<Uint8Array>,
  visitor: {
    markdown: WriteText;
    documentJson?: WriteText;
  } & ({ block(node: JsonContent): void } | { image(node: JsonContent): void }),
): Metadata {
  function* checkedBytes() {
    let length = 0;
    for (const chunk of input) {
      length += chunk.byteLength;
      if (length > MAX_MARKDOWN_REVISION_BYTES)
        throw new MarkdownRevisionSizeError();
      yield chunk;
    }
  }
  const reader = jsonReader(checkedBytes());
  try {
    reader.take('{"document":');
    reader.documentBytes(visitor.documentJson);
    reader.take('{"content":');
    if ("block" in visitor) {
      reader.arrayTo(
        (entry) => visitor.block(checked(entry, blockSchema)),
        false,
      );
    } else {
      const image = visitor.image;
      function collect(node: JsonContent) {
        if (node.type === "image") image(node);
        node.content?.forEach(collect);
      }
      reader.arrayTo((entry) => collect(checked(entry, blockSchema)), true);
    }
    reader.take(',"type":"doc"}');
    reader.documentBytes(undefined);
    reader.take(',"format":1,"kind":"markdown","manifest":');
    const manifest = checked(reader.value(), markdownRevisionManifestSchema);
    reader.take(',"markdown":');
    reader.stringTo(visitor.markdown);
    reader.take(',"scalars":');
    const scalars = checked(
      reader.value(),
      markdownRevisionScalarsAsStoredSchema,
    );
    reader.take("}");
    if (!reader.end() || !reader.ordered())
      throw new InvalidMarkdownRevisionError("not canonically encoded");
    return { manifest, scalars: withoutStoredAssignee(scalars) };
  } finally {
    reader.close();
  }
}
