import {
  arrangeArtifactExport,
  hasNestedMarkdownArtifacts,
} from "@/lib/artifacts/artifact-export-selection";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Remote } from "../../../live/directory/rpc";
import { toast } from "../../parts";
import { storeFile } from "../files/assets";
import { shareFile } from "../files/share";
import type { Artifact, Records } from "../records";
import { documentHtml } from "./document/html";
import { documentMarkdown } from "./document/markdown";
import { readDocument, type MarkdownRecord } from "./document/source";
import { artifactsSlice, taskArtifacts, treeSlice } from "./live";
import { printPdf } from "./viewer/native";
import { storeZip } from "./stored";

export type ExportFormat = "markdown" | "pdf";

export function isMarkdownRecord(
  artifact: Artifact,
): artifact is MarkdownRecord {
  return isMarkdownArtifactKind(artifact.kind);
}

/** A build without the PDF printer offers markdown only. */
export const EXPORT_FORMATS: readonly ExportFormat[] =
  printPdf === null ? ["markdown"] : ["markdown", "pdf"];

const encoder = new TextEncoder();
const EXTENSION = { markdown: ".md", pdf: ".pdf" } as const;

async function contentsOf(
  format: ExportFormat,
  nodes: readonly JsonContent[],
): Promise<Uint8Array> {
  if (format === "pdf" && printPdf !== null)
    return printPdf(documentHtml(nodes));
  return encoder.encode(documentMarkdown(nodes));
}

/** A name every file system takes. */
function fileName(title: string): string {
  const name = title
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  return Array.from(name).slice(0, 80).join("").trim() || "artifact";
}

/**
 * Where each artifact goes in the archive: one with children is a folder that
 * holds its own file and theirs.
 */
export function archivePaths(
  entries: readonly {
    readonly id: string;
    readonly title: string;
    readonly parentId: string | null;
  }[],
  extension: string,
): ReadonlyMap<string, string> {
  const paths = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (folder: string, title: string, ending: string): string => {
    const name = fileName(title);
    for (let count = 1; ; count += 1) {
      const path = `${folder}${name}${count === 1 ? "" : ` (${count})`}`;
      const key = (path + ending).toLowerCase();
      if (taken.has(key)) continue;
      taken.add(key);
      return path;
    }
  };
  const place = (parentId: string | null, folder: string): void => {
    for (const entry of entries) {
      if (entry.parentId !== parentId || paths.has(entry.id)) continue;
      if (entries.some((child) => child.parentId === entry.id)) {
        const inside = claim(folder, entry.title, "") + "/";
        paths.set(entry.id, claim(inside, entry.title, extension) + extension);
        place(entry.id, inside);
      } else
        paths.set(entry.id, claim(folder, entry.title, extension) + extension);
    }
  };
  place(null, "");
  return paths;
}

function slices(records: Records) {
  return { artifacts: artifactsSlice(records), tree: treeSlice(records) };
}

export function hasNestedMarkdown(records: Records, id: string): boolean {
  return hasNestedMarkdownArtifacts(slices(records), id);
}

/** One artifact's document as a file. */
async function contentsOfArtifact(
  remote: Remote,
  epicId: string,
  records: Records,
  artifact: MarkdownRecord,
  format: ExportFormat,
): Promise<Uint8Array> {
  let nodes: readonly JsonContent[];
  try {
    nodes = await readDocument(remote, epicId, artifact, records.epoch);
  } catch {
    throw new ExportError(
      `“${displayTitle(artifact.title, artifact.kind)}” is still loading.`,
    );
  }
  return contentsOf(format, nodes);
}

function tellFailure(error: unknown): void {
  toast({
    message:
      error instanceof ExportError
        ? error.message
        : "Failed to export artifacts",
    tone: "error",
  });
}

/** Offers to share an artifact, alone or with what is under it. */
export async function exportArtifact(
  remote: Remote,
  epicId: string,
  records: Records,
  artifact: MarkdownRecord,
  format: ExportFormat,
  nested: boolean,
): Promise<void> {
  const title = displayTitle(artifact.title, artifact.kind);
  if (nested)
    return exportArtifacts(remote, epicId, records, {
      title,
      artifacts: [artifact],
      format,
      nested,
    });
  try {
    await shareFile(
      await storeFile(
        fileName(title) + EXTENSION[format],
        await contentsOfArtifact(remote, epicId, records, artifact, format),
      ),
    );
  } catch (error) {
    tellFailure(error);
  }
}

/** Offers to share several artifacts as one ZIP, laid out as the tree. */
export async function exportArtifacts(
  remote: Remote,
  epicId: string,
  records: Records,
  {
    title,
    artifacts,
    format,
    nested,
  }: {
    /** Names the ZIP. */
    readonly title: string;
    readonly artifacts: readonly MarkdownRecord[];
    readonly format: ExportFormat;
    /** Also takes every document under each of `artifacts`. */
    readonly nested: boolean;
  },
): Promise<void> {
  toast({ message: "Preparing the ZIP…" });
  try {
    const entries = arrangeArtifactExport(
      slices(records),
      artifacts.map((item) => ({
        id: item.id,
        title: displayTitle(item.title, item.kind),
      })),
      nested,
    );
    const paths = archivePaths(entries, EXTENSION[format]);
    const byId = new Map(records.artifacts.map((item) => [item.id, item]));
    const archive = await storeZip(
      fileName(title) + ".zip",
      entries.flatMap(({ id }) => {
        const record = byId.get(id);
        const path = paths.get(id);
        return record === undefined ||
          path === undefined ||
          !isMarkdownRecord(record)
          ? []
          : [
              {
                path,
                read: async (take) =>
                  take(
                    await contentsOfArtifact(
                      remote,
                      epicId,
                      records,
                      record,
                      format,
                    ),
                  ),
              },
            ];
      }),
    );
    await shareFile(archive);
  } catch (error) {
    tellFailure(error);
  }
}

/** Every markdown artifact of the task as one ZIP, laid out as the tree. */
export async function exportEveryArtifact(
  remote: Remote,
  epicId: string,
  title: string,
): Promise<void> {
  let records: Records;
  try {
    records = await taskArtifacts(remote, epicId).read();
  } catch (error) {
    tellFailure(error);
    return;
  }
  const artifacts = records.artifacts.filter(isMarkdownRecord);
  if (artifacts.length === 0) {
    toast({ message: "No artifacts yet." });
    return;
  }
  await exportArtifacts(remote, epicId, records, {
    title,
    artifacts,
    format: "markdown",
    nested: false,
  });
}

class ExportError extends Error {}
