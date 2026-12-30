import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import {
  createFakeIndexExportStreamClient,
  type FakeIndexExportStreamClient,
  PLAN_EPOCH,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import { createArtifactExport } from "../artifact-export";
import { readArtifactExportBodies } from "../index-artifact-export";
import { paragraph, text } from "./export-fixtures";

vi.mock(
  "@/editor-core",
  () => import("@/editor-core/artifact-document-bundle"),
);
vi.mock("@/lib/registries/epic-session-registry", () => ({}));

it.each(["hidden labels", "a throwing reader"])(
  "keeps every readable file with %s",
  async (scenario) => {
    const content = scenario === "hidden labels" ? "ok" : "1. foo";
    const baseline = "@dir/file.md\n\n" + content;
    const client = createFakeIndexExportStreamClient();
    const labels = new Map<string, string | bigint>([
      ["normal", "ok"],
      ["large", "x".repeat(1048576)],
      ["nonjson", 1n],
    ]);
    const sources = Array.from(labels.keys(), (id) => ({
      id,
      title: id,
      parentId: null,
    }));
    const manager = bundle.markdownManager;
    const parse = manager.parse.bind(manager);
    const reader = vi.spyOn(manager, "parse");
    if (scenario === "a throwing reader") {
      reader.mockImplementation((source) => {
        if (source === baseline) throw new Error("cannot verify");
        return parse(source);
      });
    }
    try {
      client.serveBodies((body) => {
        const doc = new Y.Doc();
        try {
          body.emitSync("syncing");
          Y.applyUpdate(doc, body.emitDoc("seed"));
          const vector = Y.encodeStateVector(doc);
          const label =
            scenario === "hidden labels" ? labels.get(body.artifactId) : "ok";
          prosemirrorJSONToYXmlFragment(
            bundle.schema,
            {
              type: "doc",
              content: [
                paragraph({
                  type: "mention",
                  attrs: {
                    contextType: "spec",
                    epicId: "e",
                    id: "s",
                    label,
                    relPath: "dir/file.md",
                  },
                }),
                paragraph(text(content)),
              ],
            },
            doc.getXmlFragment(artifactBodyFragmentName(body.artifactId)),
          );
          body.emitUpdate(Y.encodeStateAsUpdate(doc, vector));
          body.emitSync("synced");
        } finally {
          doc.destroy();
        }
      });
      const { artifacts, decoded } = await exportArchive(client, sources);
      expect(decoded).toEqual({
        "normal.md": baseline,
        "large.md": baseline,
        "nonjson.md": baseline,
      });
      if (scenario === "a throwing reader")
        expect(reader).toHaveBeenCalledWith(baseline);
      expect(artifacts).toStrictEqual(
        sources.map((source) => ({ ...source, markdown: baseline })),
      );
    } finally {
      reader.mockRestore();
    }
  },
);

async function exportArchive(
  client: FakeIndexExportStreamClient,
  sources: { id: string; title: string; parentId: null }[],
) {
  const { artifacts } = await readArtifactExportBodies({
    client: client.stream,
    epicId: "e",
    sources,
    authorityEpoch: PLAN_EPOCH,
    signal: new AbortController().signal,
    format: "markdown",
    planSkips: 0,
    beforeBody: undefined,
    rememberProgress: undefined,
  });
  const { blob } = await createArtifactExport({
    artifacts,
    archive: true,
    format: "markdown",
    archiveTitle: "Batch",
    skipUnreadable: true,
  });
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const decoded = Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [
      name,
      new TextDecoder().decode(bytes),
    ]),
  );

  return { artifacts, decoded };
}

it.each([100, 101])(
  "selects the Markdown spelling before reading %i requested bodies",
  async (count) => {
    const sources = Array.from({ length: count }, (_, i) => ({
      id: "note" + i,
      title: "Note " + i,
      parentId: null,
    }));
    const client = createFakeIndexExportStreamClient();
    client.serveBodies((body) => {
      if (count === 101 && body.artifactId === "note0")
        body.emitUnavailable("bodyUnavailable", true);
      else body.emitDoc("1\\. foo");
    });
    const { decoded } = await exportArchive(client, sources);
    expect(Object.keys(decoded)).toHaveLength(100);
    expect(new Set(Object.values(decoded))).toEqual(
      new Set([count === 100 ? "1\\. foo" : "1. foo"]),
    );
  },
);
