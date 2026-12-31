import type { DiffEditorOptions } from "@/components/diff/use-diff-click-to-edit";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type UIEvent,
} from "react";
import { File, FileDiff } from "@pierre/diffs/react";
import {
  hydratePartialDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type DiffsThemeNames,
  type FileContents,
  type FileDiffContentsLoader,
  type FileDiffMetadata,
} from "@pierre/diffs";

import {
  useResolvedTheme,
  type ResolvedTheme,
} from "@/providers/use-resolved-theme";
import { contentFingerprint } from "@/lib/text-hash";
import { buildPatchCacheKey, useDiffThemeName } from "@/lib/git/diff-rendering";
import { DIFF_PANEL_UNSAFE_CSS } from "@/lib/git/diff-tokens-css";
import { cn } from "@/lib/utils";
import { DiffEditProvider } from "@/components/diff/diff-edit-provider";
import { DiffHighlightLoading } from "@/components/diff/diff-highlight-loading";
import {
  useDiffsDiffEditHighlightReady,
  useDiffsDiffHighlightReady,
} from "@/components/diff/use-diff-highlight-ready";
import type {
  DiffClickToEditAdapter,
  DiffEditInteractions,
} from "@/components/diff/use-diff-click-to-edit";
import { EmptyOriginEditAffordance } from "@/components/diff/empty-origin-edit-affordance";

const DIFF_FIND_UNSAFE_CSS = `
  [data-traycer-diff-find-match] {
    --diffs-line-bg: color-mix(in srgb, var(--primary) 22%, var(--diffs-computed-diff-line-bg));
  }
  [data-traycer-diff-find-active] {
    --diffs-line-bg: color-mix(in srgb, var(--primary) 52%, var(--diffs-computed-diff-line-bg));
    outline: 1px solid color-mix(in srgb, var(--primary) 70%, transparent);
    outline-offset: -1px;
  }
`;

const DIFF_PANEL_WITH_FIND_UNSAFE_CSS = `${DIFF_PANEL_UNSAFE_CSS}\n${DIFF_FIND_UNSAFE_CSS}`;

export interface DiffContentPrimitiveProps {
  readonly patch: string;
  readonly cacheScope: string;
  readonly mode: "split" | "unified";
  readonly wordWrap: boolean;
  readonly backgrounds: boolean;
  readonly lineNumbers: boolean;
  readonly indicatorStyle: "bars" | "classic" | "none";
  readonly fileHeaders: boolean;
  readonly loadDiffFiles?: FileDiffContentsLoader;
  readonly editAdapter?: DiffClickToEditAdapter;
  readonly editSession?: {
    readonly editorOptions: DiffEditorOptions;
    readonly ignoreWhitespace?: boolean;
    /**
     * Full baseline file contents, already fetched before this prop is ever
     * set. Hydrated into the parsed diff synchronously (see
     * `hydrateFileDiffForEdit`) so `<FileDiff>` never receives a partial
     * `FileDiffMetadata` while `edit` is true - `@pierre/diffs` treats a
     * fresh partial object for the same file as an unrelated render model
     * and never re-attempts hydration for it (see FileDiffMetadata.isPartial
     * in @pierre/diffs' types), which otherwise permanently strands the
     * editor without ever attaching a contentEditable surface.
     */
    readonly oldFile: FileContents | null;
    readonly newFile: FileContents;
  };
  /**
   * Host metadata hint that the target file has zero bytes on disk. The
   * renderer always verifies this against the parsed diff before exposing
   * the empty-origin path: a stale or placeholder size must never replace a
   * real `<FileDiff>` with the whole-file `<File>` editor.
   */
  readonly isEmptyFile: boolean;
  /**
   * Told once the diff is on screen: the first paint, held back until it can
   * be highlighted, has been drawn. For a caller that offers a choice about
   * the diff only after the person has seen it.
   */
  readonly onDrawn?: () => void;
}

export interface DiffContentFrameFileIdentity {
  /** Repo/workspace-relative path this host renders - `data-diff-find-file`. */
  readonly findFilePath: string;
  /**
   * Disambiguates same-path hosts (e.g. staged vs. unstaged) -
   * `data-bundle-diff-file-id`. Reuse a shared builder (e.g.
   * `gitBundleDiffFindFileId`) rather than hand-formatting this per surface.
   */
  readonly bundleFindFileId: string;
}

export interface DiffContentFrameProps {
  readonly sizing: "fill" | "content";
  readonly banner: ReactNode | null;
  readonly scrollContainerRef:
    | ((element: HTMLDivElement | null) => void)
    | null;
  readonly onScroll: ((event: UIEvent<HTMLDivElement>) => void) | null;
  readonly onKeyDownCapture?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onPointerDownCapture?: (event: PointerEvent<HTMLDivElement>) => void;
  readonly editorBoundary?: boolean;
  /**
   * Stable file identity for cross-surface find/navigation and exact-host
   * resolution (parity with `DiffBundleFileSectionFrame`, which stamps the
   * same attributes on its own outer wrapper for the aggregate view). `null`
   * while this host's file isn't resolvable yet. Every caller of this frame
   * should supply one instead of leaving single-file/workspace hosts with
   * only the generic `data-diffs-host` marker - see ADR on Diffs host
   * identity for why an ambiguous host is unsafe for both automation and the
   * app's own find/focus/ownership logic.
   */
  readonly fileIdentity: DiffContentFrameFileIdentity | null;
  readonly children: ReactNode;
}

export function DiffContentFrame(props: DiffContentFrameProps): ReactNode {
  const { banner, children, onScroll, scrollContainerRef, sizing } = props;
  const fillsContainer = sizing === "fill";

  return (
    <div
      className={cn(
        "flex w-full flex-col",
        fillsContainer ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 shrink-0",
      )}
      data-diffs-host
      data-diffs-editor-boundary={
        props.editorBoundary === true ? "" : undefined
      }
      data-diff-find-file={props.fileIdentity?.findFilePath}
      data-bundle-diff-file-id={props.fileIdentity?.bundleFindFileId}
      onKeyDownCapture={props.onKeyDownCapture}
      onPointerDownCapture={props.onPointerDownCapture}
    >
      {banner}
      <div
        ref={scrollContainerRef}
        onScroll={onScroll ?? undefined}
        className={cn(
          fillsContainer ? "min-h-0 flex-1 overflow-auto" : "overflow-x-auto",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Source-agnostic diff renderer. Owns the `@pierre/diffs` pipeline
 * (`parsePatchFiles` -> `<FileDiff>`) so live Git diffs, chat snapshot tiles,
 * and inline file-change blocks share rendering, theming, and view options
 * without coupling callers to the epic-canvas package.
 */
export function DiffContentPrimitive(
  props: DiffContentPrimitiveProps,
): ReactNode {
  const { resolvedTheme } = useResolvedTheme();
  const themeName = useDiffThemeName(resolvedTheme);
  const surface = useId();
  const readKey = useMemo(
    () => buildPatchCacheKey(props.patch, `${themeName}:${props.cacheScope}`),
    [props.patch, themeName, props.cacheScope],
  );
  const privateKey = `${readKey}:${surface}`;
  // Expansion hydrates the parsed object in place. Reparse before editing
  // so an earlier expansion cannot supply the wrong full file.
  const parseKey = props.editSession === undefined ? readKey : privateKey;
  const parsed = useMemo(
    () => parsePatchFiles(props.patch, { cacheKeyPrefix: parseKey }),
    [props.patch, parseKey],
  );
  const load = props.loadDiffFiles;
  const loadDiffFiles = useMemo<FileDiffContentsLoader | undefined>(() => {
    if (load === undefined) return undefined;
    return async (diff) => {
      const files = await load(diff);
      // Diffs derives its hydrated worker key from this field on return.
      diff.cacheKey = hydrationKey(privateKey, files.oldFile, files.newFile);
      return files;
    };
  }, [load, privateKey]);
  const parsedFileDiffs = useMemo(
    () => parsed.flatMap((patchGroup) => patchGroup.files),
    [parsed],
  );
  const editOldFile = props.editSession?.oldFile;
  const editNewFile = props.editSession?.newFile;
  const ignoreWhitespace = props.editSession?.ignoreWhitespace === true;
  const fileDiffs = useMemo(() => {
    if (editNewFile === undefined) return parsedFileDiffs;
    return parsedFileDiffs.map((fileDiff) =>
      hydrateFileDiffForEdit(
        {
          ...fileDiff,
          cacheKey: hydrationKey(privateKey, editOldFile ?? null, editNewFile),
        },
        editOldFile ?? null,
        editNewFile,
        ignoreWhitespace,
      ),
    );
  }, [parsedFileDiffs, privateKey, editOldFile, editNewFile, ignoreWhitespace]);
  // Pierre forces a redraw when a callback changes. Bind clicks once to the
  // exact patch being displayed, including while a new file read is pending.
  const diffOptions = props.editAdapter?.diffOptions;
  const interactiveFiles = useMemo(
    () =>
      fileDiffs.map((fileDiff) => ({
        fileDiff,
        options: diffOptions?.(fileDiff),
      })),
    [fileDiffs, diffOptions],
  );
  const highlightReady = useDiffsDiffHighlightReady({
    fileDiffs,
    theme: themeName,
    enabled: props.editSession === undefined,
  });
  const reportDrawn = useEffectEvent(() => props.onDrawn?.());
  useEffect(() => {
    if (highlightReady) reportDrawn();
  }, [highlightReady]);
  const editHighlightReady = useDiffsDiffEditHighlightReady({
    fileDiffs,
    theme: themeName,
    enabled: props.editSession !== undefined,
  });
  const nonEmptyEditorReady =
    props.editSession !== undefined && editHighlightReady;

  const pierreOverflow = resolvePierreOverflow(props.wordWrap);
  const confirmedEmptyNewFile = isConfirmedEmptyNewFileDiff(
    props.isEmptyFile,
    fileDiffs,
  );
  // An empty file's `FileDiffMetadata` carries zero hunks, so it never
  // renders a clickable line/token - `emptyOriginAdapter` is the adapter to
  // activate through when that's true, or `null` when the affordance
  // shouldn't show (not empty, no adapter, or a real editor already
  // attached). Narrowing this way (rather than a separate boolean) lets
  // TypeScript track that the adapter is defined everywhere it's used below.
  const emptyOriginAdapter =
    confirmedEmptyNewFile &&
    props.editAdapter !== undefined &&
    !props.editAdapter.attached
      ? props.editAdapter
      : null;
  // FileDiff needs a rendered row to attach. A worktree restored to the
  // index has no hunks either. Choose File from the pinned edit seed so
  // the first keystroke creating a difference keeps the same editor.
  const plainFileEditSession =
    props.editSession !== undefined &&
    (confirmedEmptyNewFile ||
      (fileDiffs.length === 1 &&
        !fileDiffs[0].isPartial &&
        fileDiffs[0].hunks.length === 0))
      ? props.editSession
      : null;

  return (
    <DiffEditProvider>
      <div className="grid">
        <div className="col-start-1 row-start-1">
          {renderDiffContentBody({
            loadDiffFiles,
            plainFileEditSession,
            interactiveFiles,
            highlightReady,
            nonEmptyEditorReady,
            props,
            pierreOverflow,
            themeName,
            resolvedTheme,
          })}
        </div>
        {emptyOriginAdapter !== null ? (
          <EmptyOriginEditAffordance
            onActivate={emptyOriginAdapter.activateEmptyOrigin}
          />
        ) : null}
      </div>
    </DiffEditProvider>
  );
}

// A cached patch can outlive a worktree write. Reuse its expanded colours
// only for the same surface, comparison and complete pair of files.
function hydrationKey(
  scope: string,
  oldFile: FileContents | null,
  newFile: FileContents,
): string {
  return `${scope}:${oldFile === null ? "-" : contentFingerprint(oldFile.contents)}:${contentFingerprint(newFile.contents)}`;
}

function resolvePierreOverflow(wordWrap: boolean): "wrap" | "scroll" {
  return wordWrap ? "wrap" : "scroll";
}

// Only offer an empty-file click target if the model confirms the host's size hint.
function isConfirmedEmptyNewFileDiff(
  isEmptyFile: boolean,
  fileDiffs: ReadonlyArray<FileDiffMetadata>,
): boolean {
  if (!isEmptyFile || fileDiffs.length !== 1) return false;
  const fileDiff = fileDiffs[0];
  return (
    fileDiff.type === "new" &&
    fileDiff.hunks.length === 0 &&
    fileDiff.additionLines.length === 0 &&
    fileDiff.deletionLines.length === 0
  );
}

/** Extracted to avoid a nested ternary across the plain-file/diff/loading three-way branch. */
function renderDiffContentBody(args: {
  readonly loadDiffFiles: FileDiffContentsLoader | undefined;
  readonly plainFileEditSession: NonNullable<
    DiffContentPrimitiveProps["editSession"]
  > | null;
  readonly interactiveFiles: ReadonlyArray<{
    fileDiff: FileDiffMetadata;
    options: DiffEditInteractions | undefined;
  }>;
  readonly highlightReady: boolean;
  readonly nonEmptyEditorReady: boolean;
  readonly props: DiffContentPrimitiveProps;
  readonly pierreOverflow: "wrap" | "scroll";
  readonly themeName: DiffsThemeNames;
  readonly resolvedTheme: ResolvedTheme;
}): ReactNode {
  const { plainFileEditSession, props } = args;
  // Changing this inert comment when the edit cache becomes ready makes
  // @pierre/diffs force one render of the hydrated model before its sibling
  // edit-attach layout effect runs. The host node stays mounted; only the
  // library's internal render cache is refreshed.
  const diffUnsafeCSS = args.nonEmptyEditorReady
    ? `${DIFF_PANEL_WITH_FIND_UNSAFE_CSS}\n/* traycer-edit-cache-ready */`
    : DIFF_PANEL_WITH_FIND_UNSAFE_CSS;
  // Ahead of every branch below, including the empty-file editor: the gate is
  // what holds a `@pierre/diffs` component back until the worker pool is in
  // context, and a component that mounts without one highlights on the main
  // thread for the rest of its life (see `use-diff-highlight-ready.ts`). An
  // empty new file is the one surface where that lifetime is spent growing -
  // the person is typing into it - so it is the last place to skip the wait.
  if (!args.highlightReady) {
    return <DiffHighlightLoading testId="diff-highlighting" />;
  }
  if (plainFileEditSession !== null) {
    return (
      <File
        file={plainFileEditSession.newFile}
        edit
        editStateKey={props.editAdapter?.editStateKey}
        editorOptions={plainFileEditSession.editorOptions}
        options={{
          disableFileHeader: !props.fileHeaders,
          overflow: args.pierreOverflow,
          useTokenTransformer: true,
          theme: args.themeName,
          themeType: args.resolvedTheme,
          unsafeCSS: DIFF_PANEL_WITH_FIND_UNSAFE_CSS,
          ...props.editAdapter?.fileOptions,
        }}
      />
    );
  }
  return args.interactiveFiles.map(({ fileDiff, options }) => (
    <FileDiff
      key={fileDiff.name}
      fileDiff={fileDiff}
      // `hydrateFileDiffForEdit` can leave a file still partial (a
      // legitimately missing required side for change/rename-changed).
      // `@pierre/diffs` never re-attempts hydration for a partial diff once
      // `edit` flips true, so claiming a working editor here would silently
      // strand it the same way an unhydrated diff always did - render
      // read-only instead and let the caller's own validation (see
      // `validateGitEditContents`) surface the unavailable state.
      edit={args.nonEmptyEditorReady ? !fileDiff.isPartial : false}
      editStateKey={props.editAdapter?.editStateKey}
      editorOptions={
        !args.nonEmptyEditorReady || fileDiff.isPartial
          ? undefined
          : props.editSession?.editorOptions
      }
      options={{
        disableFileHeader: !props.fileHeaders,
        collapsed: false,
        diffStyle: props.mode === "split" ? "split" : "unified",
        diffIndicators: props.indicatorStyle,
        disableBackground: !props.backgrounds,
        disableLineNumbers: !props.lineNumbers,
        lineDiffType: "none",
        useTokenTransformer: true,
        overflow: args.pierreOverflow,
        theme: args.themeName,
        themeType: args.resolvedTheme,
        unsafeCSS: diffUnsafeCSS,
        loadDiffFiles: args.loadDiffFiles,
        ...options,
      }}
    />
  ));
}

/**
 * Synchronously upgrades a patch-parsed (always partial) `FileDiffMetadata`
 * to a fully loaded one before it ever reaches `<FileDiff edit={true}>`.
 *
 * `@pierre/diffs` only attempts to hydrate a partial diff once, at the
 * moment an editor first attaches to it (`FileDiff.attachEditor` ->
 * `loadFilesIfNecessary`), and only for `change`/`rename-changed`/
 * `rename-pure` types. A later render that hands it a *different* partial
 * `FileDiffMetadata` object for the same file - which is exactly what a
 * fresh `parsePatchFiles()` call produces - is "treated as a new partial
 * render model" per the library's own `FileDiffMetadata.isPartial` docs,
 * permanently stranding the editor without a hydration attempt. Doing the
 * hydration ourselves, before `edit` ever flips true, sidesteps that
 * async race entirely.
 */
function hydrateFileDiffForEdit(
  fileDiff: FileDiffMetadata,
  oldFile: FileContents | null,
  newFile: FileContents,
  ignoreWhitespace: boolean,
): FileDiffMetadata {
  if (!fileDiff.isPartial) return fileDiff;
  if (
    fileDiff.type === "rename-pure" &&
    (oldFile === null || oldFile.contents === newFile.contents)
  ) {
    return hydratePartialDiff("clone", fileDiff, { oldFile: null, newFile });
  }
  if (fileDiff.type === "change" || fileDiff.type === "rename-changed") {
    if (oldFile === null) return fileDiff;
    const hydrated = hydratePartialDiff("clone", fileDiff, {
      oldFile,
      newFile,
    });
    if (patchMatchesFiles(fileDiff, hydrated, ignoreWhitespace))
      return hydrated;
  }
  // New files and stale patches need fresh hunks. Scope the highlight cache
  // to the actual pair of files, even when the path and Git patch are unchanged.
  // Compare actual text here. A custom comparator disables jsdiff's fast
  // path for lines unique to one file and stalls clicks on large rewrites.
  return parseDiffFromFile(
    oldFile,
    {
      ...newFile,
      cacheKey: `${fileDiff.cacheKey}:edit`,
    },
    { stripTrailingCr: true },
  );
}

function equalIgnoringGitWhitespace(a: string, b: string): boolean {
  return (
    a === b || a.replace(/[ \t\v\f\r]/g, "") === b.replace(/[ \t\v\f\r]/g, "")
  );
}

// The patch predates the click's file read. Hydration retains its hunk
// coordinates, so check both the recorded lines and the gaps Git omitted.
function patchMatchesFiles(
  patch: FileDiffMetadata,
  full: FileDiffMetadata,
  ignoreWhitespace: boolean,
): boolean {
  function sameLine(a: string, b: string): boolean {
    return ignoreWhitespace
      ? equalIgnoringGitWhitespace(a, b)
      : a === b || a.replace(/\r\n$/, "\n") === b.replace(/\r\n$/, "\n");
  }
  let oldIndex = 0;
  let newIndex = 0;
  function matchesGap(oldEnd: number, newEnd: number): boolean {
    if (
      oldEnd > full.deletionLines.length ||
      newEnd > full.additionLines.length ||
      oldEnd < oldIndex ||
      oldEnd - oldIndex !== newEnd - newIndex
    )
      return false;
    while (oldIndex < oldEnd) {
      if (
        !sameLine(
          full.deletionLines[oldIndex++],
          full.additionLines[newIndex++],
        )
      )
        return false;
    }
    return true;
  }
  for (const hunk of patch.hunks) {
    // A zero-length side names the line before the insertion point.
    if (
      !matchesGap(
        hunk.deletionStart - (hunk.deletionCount === 0 ? 0 : 1),
        hunk.additionStart - (hunk.additionCount === 0 ? 0 : 1),
      )
    )
      return false;
    if (
      oldIndex + hunk.deletionCount > full.deletionLines.length ||
      newIndex + hunk.additionCount > full.additionLines.length
    )
      return false;
    for (let i = 0; i < hunk.deletionCount; i++) {
      if (
        !sameLine(
          patch.deletionLines[hunk.deletionLineIndex + i],
          full.deletionLines[oldIndex++],
        )
      )
        return false;
    }
    for (let i = 0; i < hunk.additionCount; i++) {
      if (
        !sameLine(
          patch.additionLines[hunk.additionLineIndex + i],
          full.additionLines[newIndex++],
        )
      )
        return false;
    }
  }
  return matchesGap(full.deletionLines.length, full.additionLines.length);
}
