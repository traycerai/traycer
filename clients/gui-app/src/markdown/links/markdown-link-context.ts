import { createContext } from "react";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";

/**
 * A file the user clicked inside rendered markdown.
 *
 * `path` is the raw href the link carried; the host surface decides how to
 * resolve it against its own workspace roots.
 *
 * Links may also carry a trailing `:line[:col]` target parsed off the href
 * (`/path/file.ts:1177` / `:1177:5`); `line`/`col` are `null` when the href has
 * no such suffix. The host surface decides whether to act on them.
 */
export interface MarkdownFileLink {
  /** The raw href for the link. */
  readonly path: string;
  /** 1-based line parsed off a trailing `:line` suffix, else `null`. */
  readonly line: number | null;
  /** 1-based column parsed off a trailing `:line:col` suffix, else `null`. */
  readonly col: number | null;
  /** Directory refs have no workspace-file preview; surfaces may ignore them. */
  readonly isDirectory: boolean;
  /**
   * Opens only a file the surface finds there, never a preview of a path it
   * could not check: a mention names one file, which may since be gone.
   */
  readonly mustExist: boolean;
}

/**
 * Host-surface policy for file-like markdown links. Global markdown rendering
 * does not guess how to resolve local paths; chat, file previews, and future
 * surfaces each provide their own path semantics here.
 */
export type MarkdownFileLinkHandler = (link: MarkdownFileLink) => boolean;

/** The files of the task a surface is in, for a reference that acts on one. */
export interface MarkdownTaskArtifactFiles {
  readonly taskId: string;
  /**
   * The file the task shows at an artifact path as it is when asked, or
   * `null` when the task shows no file there.
   */
  readonly find: (path: string) => ProjectedArtifactFile | null;
}

export interface MarkdownLinkPolicy {
  readonly openFileLink: MarkdownFileLinkHandler;
  readonly supersedePendingFileLink: () => void;
  /** Absent on a surface that is in no task, or reads no task files. */
  readonly taskArtifactFiles?: MarkdownTaskArtifactFiles | null;
}

export const MarkdownLinkContext = createContext<MarkdownLinkPolicy | null>(
  null,
);
