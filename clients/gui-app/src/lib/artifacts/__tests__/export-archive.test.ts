import { MarkdownManager } from "@tiptap/markdown";
import { unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import {
  createFakeIndexExportStreamClient,
  PLAN_EPOCH,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import { createArtifactExport } from "../artifact-export";
import { readArtifactExportBodies } from "../index-artifact-export";

vi.mock(
  "@/editor-core",
  () => import("@/editor-core/artifact-document-bundle"),
);
vi.mock("@/lib/registries/epic-session-registry", () => ({}));

it.each([
  { archive: false, count: 1, fails: false, expected: "1\\. foo" },
  { archive: false, count: 1, fails: true, expected: "1. foo" },
  { archive: true, count: 1, fails: false, expected: "1. foo" },
  { archive: true, count: 2, fails: false, expected: "1. foo" },
])(
  "exports $count requested bodies with archive=$archive and reader failure=$fails",
  async ({ archive, count, fails, expected }) => {
    const sources = Array.from({ length: count }, (_, i) => ({
      id: "note" + i,
      title: "Note " + i,
      parentId: null,
    }));
    const client = createFakeIndexExportStreamClient();
    client.serveBodies((body) => {
      if (body.artifactId === "note1")
        body.emitUnavailable("bodyUnavailable", true);
      else body.emitDoc("1\\. foo");
    });
    const manager = bundle.markdownManager;
    const parse = manager.parse.bind(manager);
    const reader = vi.spyOn(MarkdownManager.prototype, "parse");
    if (fails)
      reader.mockImplementation((source) => {
        if (source === "1. foo") throw new Error("cannot verify");
        return parse(source);
      });
    try {
      const { artifacts } = await readArtifactExportBodies({
        client: client.stream,
        epicId: "e",
        sources,
        authorityEpoch: PLAN_EPOCH,
        signal: new AbortController().signal,
        format: "markdown",
        archive,
        planSkips: 0,
        beforeBody: undefined,
        rememberProgress: undefined,
      });
      const { blob } = await createArtifactExport({
        artifacts,
        archive,
        format: "markdown",
        archiveTitle: "Batch",
        skipUnreadable: true,
      });
      if (archive) {
        const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
        expect(Object.keys(entries)).toEqual(["Note 0.md"]);
        expect(new TextDecoder().decode(entries["Note 0.md"])).toBe(expected);
        expect(reader).not.toHaveBeenCalledWith("1. foo");
      } else {
        expect(await blob.text()).toBe(expected);
        expect(reader).toHaveBeenCalledWith("1. foo");
      }
    } finally {
      reader.mockRestore();
    }
  },
);
