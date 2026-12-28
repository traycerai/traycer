import { indexedDbFileEditRecoveryJournal as journal } from "@/lib/workspace/file-edit-recovery-store";
import { fileEditIdentityKey } from "@/lib/workspace/file-edit-runtime";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTwoFilesPatch } from "diff";
import type { EditorOptions } from "@pierre/diffs/edit";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type GitChangedFile,
  type GitGetFileDiffResponse,
} from "@traycer/protocol/host";
import { File as FileView, getSharedHighlighter } from "@pierre/diffs";
import { useDiffClickToEdit } from "@/components/diff/use-diff-click-to-edit";
import { WorkspaceFileRenderer } from "@/components/epic-canvas/workspace-file/workspace-file-renderer";
import { useFileEditSession } from "@/hooks/workspace/use-file-edit-session";
import { GitDiffEditStatusContent } from "@/components/epic-canvas/git-diff/git-diff-edit-status";
import { FileDiffContent } from "@/components/epic-canvas/git-diff/file-diff-content";
import {
  displayedGitDiff,
  useGitDiffEditing,
  type GitDiffEditingModel,
} from "@/components/epic-canvas/git-diff/git-diff-editing";
import { DiffWorkerPoolProvider } from "@/components/diff-worker-pool-provider";
import { getRegisteredDiffEditor } from "@/components/diff/diff-click-to-edit";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";

const params = new URLSearchParams(location.search);
const untracked = params.has("untracked");
const blankLineFixture = params.has("blank");
const FILE_NAME = blankLineFixture ? "notes.txt" : "src/wrapped-lines.ts";
const RUNNING_DIR = "/work/repo";
const long = params.has("long");
const NEW_CONTENT = params.has("empty") ? "" : createFileContents(true);
const OLD_CONTENT = params.has("insertion")
  ? NEW_CONTENT.replace("const editedValue = 'new value';\n", "")
  : createFileContents(false);
const context = long ? 1770 : 115;
const PATCH = createTwoFilesPatch(
  FILE_NAME,
  FILE_NAME,
  OLD_CONTENT,
  NEW_CONTENT,
  "",
  "",
  { context: params.has("scroll") ? context : 3 },
);
const DIFF: GitGetFileDiffResponse = {
  filePath: FILE_NAME,
  headSha: "head",
  stagedOid: "staged",
  worktreeOid: "worktree",
  patch: untracked
    ? `diff --git a/${FILE_NAME} b/${FILE_NAME}\nnew file mode 100644\n` +
      createTwoFilesPatch("/dev/null", `b/${FILE_NAME}`, "", NEW_CONTENT)
    : PATCH,
  isTruncated: false,
  truncatedAfterBytes: null,
  isBinary: false,
};
const FILE: GitChangedFile = {
  path: FILE_NAME,
  previousPath: null,
  status: untracked ? "untracked" : "modified",
  stage: untracked ? "untracked" : "unstaged",
  insertions: 1,
  deletions: params.has("insertion") ? 0 : 1,
  isBinary: false,
  sizeBytes: NEW_CONTENT.length,
  stagedOid: "staged",
  worktreeOid: "worktree",
};

function createFileContents(changed: boolean): string {
  if (blankLineFixture) return changed ? "alpha\n\nbeta" : "alpha\nold\nbeta";
  return Array.from({ length: long ? 3000 : 220 }, (_, index) => {
    const lineNumber = index + 1;
    if (params.has("moved") && lineNumber === 138 && changed)
      return "const edited138 = 138;";
    if (params.has("duplicate") && lineNumber === 23)
      return "const editedValue = 'new value';";
    if (params.has("progress") && lineNumber === 24 && changed)
      return "Progress 5%\rProgress 20%";
    if (params.has("crlf") && lineNumber === 24 && changed)
      return "\tconst 日本語 = 24;  ";
    if (lineNumber === 24) {
      return changed
        ? "const editedValue = 'new value';"
        : "const editedValue = 'old value';";
    }
    if (lineNumber >= 16 && lineNumber <= 23) {
      return `const wrappedValue${lineNumber} = '${"wrapped segment ".repeat(12)}';`;
    }
    return `const value${lineNumber} = ${lineNumber};`;
  }).join(params.has("crlf") ? "\r\n" : "\n");
}

let conflictGate: Promise<void> | undefined;

async function stageRecovery() {
  await journal.save(fileEditIdentityKey(identity), {
    version: 2,
    identity,
    baselineRevision: await fileContentRevision(
      params.has("conflict") ? NEW_CONTENT : OLD_CONTENT,
    ),
    contentRevision: 1,
    draftContent: NEW_CONTENT.replace("value30", "restored30").replace(
      "value50",
      "restored50",
    ),
  });
  document
    .querySelector("#test-state")
    ?.setAttribute("data-recovery-ready", "true");
}

if (params.has("recover")) {
  // Hold the real journal read until the recovering render has committed.
  const load = journal.load;
  const gate = new Promise<void>((resolve) =>
    window.addEventListener("read-recovery", () => resolve(), { once: true }),
  );
  Object.assign(journal, {
    load: async (key: string) => {
      await gate;
      return load(key);
    },
  });
  window.addEventListener("inspect-journal", () => {
    void journal.load(fileEditIdentityKey(identity)).then((entry) => {
      document
        .querySelector("#test-state")
        ?.setAttribute("data-journal", entry?.draftContent ?? "");
    });
  });
}

// Keep the recovery entry available until the test has read it back.
const writeGate =
  params.has("recover") && params.has("insertion")
    ? new Promise<void>((resolve) =>
        window.addEventListener("release-write", () => resolve(), {
          once: true,
        }),
      )
    : undefined;

const harness = {
  active: true,
  version: 0,
  comparisonIdentity: "cmp-1",
  diff: DIFF,
  worktreeContent: NEW_CONTENT,
  contentsSettledCount: 0,
  writeCount: 0,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  },
  notify(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  },
};

window.addEventListener("replace-worktree", (event) => {
  if (!(event instanceof CustomEvent) || typeof event.detail !== "string")
    return;
  harness.worktreeContent = event.detail;
  harness.notify();
});

window.addEventListener("refresh-comparison", () => {
  harness.comparisonIdentity = "refreshed";
  harness.diff = {
    ...DIFF,
    worktreeOid: harness.comparisonIdentity,
    patch: createTwoFilesPatch(
      FILE_NAME,
      FILE_NAME,
      OLD_CONTENT,
      harness.worktreeContent,
    ),
  };
  harness.notify();
});

let requestSeq = 0;
const queryClient = createAppQueryClient();
const spine = new HostClient({
  registry: hostRpcRegistry,
  invalidator: createHostQueryInvalidator(queryClient),
  messenger: new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => `diff-edit-browser-${++requestSeq}`,
    handlers: {
      "git.getFileContents": async () => {
        const response = {
          runningDir: RUNNING_DIR,
          filePath: FILE_NAME,
          oldFile: untracked
            ? null
            : { name: FILE_NAME, contents: OLD_CONTENT },
          newFile: { name: FILE_NAME, contents: harness.worktreeContent },
          worktreeFile: { name: FILE_NAME, contents: harness.worktreeContent },
          error: null,
        };
        await Promise.resolve();
        harness.contentsSettledCount += 1;
        harness.notify();
        return response;
      },
      "workspace.writeFile": async (params) => {
        if (writeGate) await writeGate;
        const currentRevision = await fileContentRevision(
          harness.worktreeContent,
        );
        if (params.expectedRevision !== currentRevision) {
          await conflictGate;
          return {
            status: "conflict" as const,
            workspacePath: params.workspacePath,
            filePath: params.filePath,
            currentRevision,
            error: "File changed on disk",
          };
        }
        harness.worktreeContent = params.content;
        harness.comparisonIdentity = "cmp-2";
        harness.writeCount += 1;
        harness.notify();
        return {
          status: "saved" as const,
          workspacePath: params.workspacePath,
          filePath: params.filePath,
          revision: await fileContentRevision(params.content),
        };
      },
    },
  }),
  findHostById: (hostId) =>
    hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
});
// `bind()` died with the active slot (D17): address via a requester.
const hostClient = spine.createRequester(mockLocalHostEntry);
hostClient.setRequestContext(
  createRendererContextFixture({ bearerToken: "token" }),
);
recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
  "git.getFileContents",
  "workspace.writeFile",
]);

if (blankLineFixture)
  Object.assign(window, {
    readPlainEdit: () => ({
      saved: harness.worktreeContent,
      model: getRegisteredDiffEditor("diff-edit-browser-regression")?.getText(),
    }),
  });

function useFixtureEditing(surfaceId: string) {
  return useGitDiffEditing({
    client: hostClient,
    hostId: mockLocalHostEntry.hostId,
    runningDir: RUNNING_DIR,
    file: FILE,
    surfaceId,
    isActive: harness.active,
    interactionEnabled: true,
    currentDiff: harness.diff,
    currentComparisonIdentity: harness.comparisonIdentity,
    resumeDetachedDraft: false,
  });
}

function Peer() {
  const editing = useFixtureEditing("peer");
  return (
    <section id="second">
      <GitDiffEditStatusContent editing={editing} appearance="pill" />
      <GitView id="peer" editing={editing} editSession={editing.editSession} />
    </section>
  );
}

function GitView({
  id,
  editing,
  editSession,
}: {
  readonly id: string;
  readonly editing: GitDiffEditingModel;
  readonly editSession: GitDiffEditingModel["editSession"];
}) {
  const diff = displayedGitDiff(
    editing.active,
    editing.pinnedDiff,
    harness.diff,
  );
  if (!diff) throw new Error("Missing comparison");
  return (
    <div
      id={id}
      style={
        params.has("tab") && !harness.active ? { display: "none" } : undefined
      }
    >
      <FileDiffContent
        diff={diff}
        fileIdentity={null}
        isEmptyFile={FILE.sizeBytes === 0}
        mode={params.has("unified") ? "unified" : "split"}
        wordWrap
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        loadDiffFiles={editing.loadDiffFiles}
        onLoadFull={() => undefined}
        sizing="fill"
        scrollContainerRef={null}
        onScroll={null}
        editState={editing.state}
        editAdapter={editing.editAdapter}
        editSession={editSession}
      />
    </div>
  );
}

export function DiffEditFocusFixture() {
  const [generation, reopen] = useState(0);
  const [peer, setPeer] = useState(false);
  const harnessVersion = useSyncExternalStore(
    (listener) => harness.subscribe(listener),
    () => harness.version,
  );
  void harnessVersion;
  const testStateRef = useRef<HTMLOutputElement | null>(null);
  const changeCountRef = useRef(0);
  const blurCountRef = useRef(0);
  const attachCountRef = useRef(0);
  const writeTestState = (): void => {
    const state = testStateRef.current;
    if (state === null) return;
    state.setAttribute("data-change-count", String(changeCountRef.current));
    state.setAttribute("data-blur-count", String(blurCountRef.current));
    state.setAttribute("data-attach-count", String(attachCountRef.current));
    state.setAttribute(
      "data-contents-settled-count",
      String(harness.contentsSettledCount),
    );
    state.setAttribute("data-write-count", String(harness.writeCount));
    state.setAttribute("data-comparison-identity", harness.comparisonIdentity);
  };
  const editing = useFixtureEditing("diff-edit-browser-regression");
  const editorOptions = useMemo<EditorOptions<undefined>>(
    () => ({
      ...editing.editAdapter.editorOptions,
      onAttach: (editor, fileInstance) => {
        attachCountRef.current += 1;
        writeTestState();
        editing.editAdapter.editorOptions.onAttach?.(editor, fileInstance);
      },
      onChange: (file, lineAnnotations, event) => {
        testStateRef.current?.setAttribute(
          "data-line",
          file.contents.split("\n")[29],
        );
        changeCountRef.current += 1;
        writeTestState();
        editing.editAdapter.editorOptions.onChange?.(
          file,
          lineAnnotations,
          event,
        );
      },
      onBlur: () => {
        blurCountRef.current += 1;
        writeTestState();
        editing.editAdapter.editorOptions.onBlur?.();
      },
    }),
    [editing.editAdapter.editorOptions],
  );
  const hookSession = editing.editSession;
  const editSession = useMemo(
    () =>
      hookSession === undefined ? undefined : { ...hookSession, editorOptions },
    [editorOptions, hookSession],
  );
  useLayoutEffect(() => {
    writeTestState();
    if (harness.contentsSettledCount < 2 || harness.writeCount < 1) return;
    let cancelled = false;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        const host = document.querySelector("diffs-container");
        const editable =
          host?.shadowRoot?.querySelector('[contenteditable="true"]') ?? null;
        const state = testStateRef.current;
        if (
          state !== null &&
          attachCountRef.current === 1 &&
          editable !== null
        ) {
          state.setAttribute("data-worker-quiet", "true");
        }
      });
    });
    return () => {
      cancelled = true;
    };
  });

  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <DiffWorkerPoolProvider>
        <output
          ref={testStateRef}
          id="test-state"
          data-change-count="0"
          data-blur-count="0"
          data-attach-count="0"
          data-contents-settled-count="0"
          data-worker-quiet="false"
          data-write-count="0"
          data-comparison-identity={harness.comparisonIdentity}
          data-status={editing.state?.status}
          data-recovery-status={editing.state?.recoveryStatus}
          data-model={editing.state?.draftContent}
          data-live-patch={
            harness.diff === DIFF ? undefined : harness.diff.patch
          }
          data-saved={harness.worktreeContent}
          data-saved-line={harness.worktreeContent.split("\n")[29]}
          data-stale={editing.stale ? "true" : "false"}
          data-activation-error={editing.notice ?? ""}
        />
        {params.has("recover") && (
          <>
            <GitDiffEditStatusContent editing={editing} appearance="pill" />
            <button id="recover" onClick={() => void stageRecovery()}>
              Stage recovery
            </button>
          </>
        )}
        <button
          id="insert-above"
          onClick={() => {
            // Let the user finish selecting text before the write replies.
            conflictGate = new Promise<void>((resolve) => {
              window.addEventListener("release-conflict", () => resolve(), {
                once: true,
              });
            });
            harness.worktreeContent =
              "const outside = 1;\n" + harness.worktreeContent;
            harness.notify();
          }}
        >
          Insert a line above
        </button>
        <button
          id="rewrite"
          onClick={() => {
            harness.worktreeContent = params.has("scroll")
              ? harness.worktreeContent.replace(
                  /value145|outside145/,
                  (name) => (name === "value145" ? "outside145" : "value145"),
                )
              : "agent-" +
                harness.worktreeContent.replace("value30", "outside30");
            harness.notify();
          }}
        >
          Rewrite file
        </button>
        <button id="keep-mine" onClick={editing.keepMine}>
          Keep mine
        </button>
        <button id="use-disk" onClick={editing.useDisk}>
          Use disk
        </button>
        {params.has("cache") && (
          <>
            <button id="reopen" onClick={() => reopen((n) => n + 1)}>
              Reopen
            </button>
            <button id="peer-open" onClick={() => setPeer(true)}>
              Open second tile
            </button>
          </>
        )}
        {params.has("scroll") && (
          <button
            id="switch"
            onClick={() => {
              harness.active = !harness.active;
              harness.notify();
            }}
          >
            Switch focus
          </button>
        )}
        <GitView
          key={generation}
          id="tile"
          editing={editing}
          editSession={editSession}
        />
        {peer ? <Peer /> : null}
      </DiffWorkerPoolProvider>
    </ResolvedThemeContext.Provider>
  );
}

const plain = params.has("plain");
const identity = {
  userId: null,
  hostId: mockLocalHostEntry.hostId,
  workspacePath: RUNNING_DIR,
  filePath: plain ? "example.txt" : FILE_NAME,
};
const initialText = "const first = 1;\nconst second = 2;";

if (params.has("file")) harness.worktreeContent = initialText;

// Leave the formatted rows in the cache and interrupt rollback before it can replace them.
function interruptCacheUpdates() {
  const prototype = FileView.prototype;
  const method = "updateRenderCache";
  const original = Object.getOwnPropertyDescriptor(prototype, method);
  if (!original) throw new Error("Missing file render cache updater");
  prototype.updateRenderCache = function (...args) {
    Object.defineProperty(prototype, method, original);
    this.updateRenderCache(...args);
    prototype.updateRenderCache = function () {
      Object.defineProperty(prototype, method, original);
      throw new Error("interrupted cache rollback");
    };
    throw new Error("interrupted file refresh");
  };
}

function FileEditorFixture() {
  const [wrap, setWrap] = useState(false);
  const [disk, setDisk] = useState(initialText);
  const surfaceId = "file-editor";
  const session = useFileEditSession({
    identity,
    surfaceId,
    client: hostClient,
    diskContent: disk,
    autoAttach: true,
  });
  const editing = session.state?.ownerSurfaceId === surfaceId;
  const content = session.state?.draftContent ?? initialText;
  const adapter = useDiffClickToEdit({
    surfaceId,
    active: editing,
    enabled: true,
    onActivate: async (request) => {
      await request.editorReady;
      return session.activate(request, disk);
    },
    onChange: session.setDraft,
    onBlur: session.flush,
    onSaveShortcut: session.flush,
    onActivationError: (error) => {
      throw error;
    },
  });
  const saved = useSyncExternalStore(
    (listener) => harness.subscribe(listener),
    () => (harness.writeCount === 0 ? "" : harness.worktreeContent),
  );
  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <DiffWorkerPoolProvider>
        <output
          id="test-state"
          data-status={session.state?.status}
          data-model={content}
          data-revision={session.state?.baselineRevision}
          data-saved={saved}
          data-read={disk}
          data-attached={String(adapter.attached)}
        />
        <button id="wrap" onClick={() => setWrap(true)}>
          Wrap lines
        </button>
        <button
          id="format"
          onClick={() => {
            if (params.has("interrupt-cache")) interruptCacheUpdates();
            const prefix = params.has("multiline") ? "header\n" : "agent-";
            harness.worktreeContent =
              params.get("rewrite") ?? prefix + harness.worktreeContent;
            harness.notify();
            setDisk(harness.worktreeContent);
          }}
        >
          Format and reread
        </button>
        <button
          id="revert-format"
          onClick={() => {
            harness.worktreeContent = harness.worktreeContent.slice(
              "agent-".length,
            );
            harness.notify();
            setDisk(harness.worktreeContent);
          }}
        >
          Revert format and reread
        </button>
        <div id="tile">
          <WorkspaceFileRenderer
            content={content}
            fileName={identity.filePath}
            language={plain ? "text" : "typescript"}
            editing={editing}
            editAdapter={adapter}
            wordWrap={wrap}
            revealLine={null}
            revealNonce={null}
            findTarget={null}
            onRevealConsumed={() => undefined}
            fileIdentity={null}
          />
        </div>
      </DiffWorkerPoolProvider>
    </ResolvedThemeContext.Provider>
  );
}

if (params.has("missing") || params.has("cold")) {
  // The worker can colour the read view even when the editor's own
  // highlighter cannot load a grammar. Hold the editor cold through autosave.
  const highlighter = await getSharedHighlighter({ themes: [], langs: [] });
  const load = highlighter.loadLanguage.bind(highlighter);
  const loaded = highlighter.getLoadedLanguages.bind(highlighter);
  const grammarReady = new Promise<void>((resolve) => {
    window.addEventListener("release-grammar", () => resolve(), { once: true });
  });
  if (params.has("cold")) {
    // Full renders use the shared highlighter independently of the editor.
    const render = highlighter.codeToHast.bind(highlighter);
    highlighter.codeToHast = (text, options) =>
      render(text, { ...options, lang: "text" });
    void grammarReady.then(() => {
      highlighter.codeToHast = render;
    });
  }
  highlighter.getLoadedLanguages = () => [];
  highlighter.loadLanguage = async (...languages) => {
    if (params.has("missing")) throw new Error("test grammar unavailable");
    await grammarReady;
    await load(...languages);
    highlighter.getLoadedLanguages = loaded;
    document.documentElement.dataset.grammarLoaded = "true";
  };
}

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("Missing browser regression root");
createRoot(rootElement).render(
  <QueryClientProvider client={queryClient}>
    {params.has("file") ? <FileEditorFixture /> : <DiffEditFocusFixture />}
  </QueryClientProvider>,
);
