import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DiffWorkerPoolProvider } from "@/components/diff-worker-pool-provider";
import { useDiffClickToEdit } from "@/components/diff/use-diff-click-to-edit";
import { DiffBundleFileSectionFrame } from "@/components/epic-canvas/git-diff/diff-bundle-file-section";
import { FileDiffContent } from "@/components/epic-canvas/git-diff/file-diff-content";
import { WorkspaceFileRenderer } from "@/components/epic-canvas/workspace-file/workspace-file-renderer";
import { TraycerMarkdown } from "@/markdown";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

const params = new URLSearchParams(location.search);
const view = params.get("view");
const rows = ["", "alpha", "", "beta", "", "", "gamma", "   ", "delta", ""];
const text = rows.join("\n");
const filePath = "notes.txt";
function noop(): void {}

export function PlainCopy() {
  const [search, setSearch] = useState(false);
  const editAdapter = useDiffClickToEdit({
    clickedText: null,
    surfaceId: "plain-copy",
    enabled: false,
    active: false,
    onActivate: () => Promise.resolve({ kind: "rejected" }),
    onActivationError: noop,
    onChange: noop,
    onBlur: noop,
    onSaveShortcut: noop,
  });
  if (view === "file") {
    const active = {
      line: 9,
      column: 1,
      offset: text.indexOf("delta"),
      length: 5,
    };
    return (
      <>
        <WorkspaceFileRenderer
          content={text}
          language="text"
          fileName={filePath}
          editing={false}
          editAdapter={editAdapter}
          wordWrap={false}
          findTarget={search ? { active, matches: [active], nonce: 1 } : null}
          revealLine={null}
          revealNonce={null}
          onRevealConsumed={noop}
          fileIdentity={null}
        />
        <button
          type="button"
          className="select-none"
          onClick={() => setSearch(true)}
        >
          Find delta
        </button>
      </>
    );
  }
  if (view === "chat") {
    return (
      <TraycerMarkdown
        className="text-foreground"
        proseSize="normal"
        components={null}
        remarkPlugins={null}
        rehypePlugins={null}
        quotable={false}
        isStreaming={false}
      >{`~~~text\n${text}\n~~~`}</TraycerMarkdown>
    );
  }
  const patch = `diff --git a/notes.txt b/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,${rows.length} @@\n${rows.map((row) => `+${row}\n`).join("")}`;
  const body = (
    <FileDiffContent
      diff={{
        filePath,
        patch,
        stagedOid: null,
        worktreeOid: "new",
        headSha: "head",
        isBinary: false,
        isTruncated: false,
        truncatedAfterBytes: null,
      }}
      fileIdentity={null}
      isEmptyFile={false}
      mode="unified"
      wordWrap={view === "bundle"}
      backgrounds
      lineNumbers
      indicatorStyle="bars"
      onLoadFull={noop}
      sizing={view === "bundle" ? "content" : "fill"}
      scrollContainerRef={null}
      onScroll={null}
    />
  );
  return view === "bundle" ? (
    <DiffBundleFileSectionFrame
      collapsed={false}
      headerRow={null}
      headerStats={null}
      onOpenFileTile={noop}
      fileDragData={null}
      findFilePath={filePath}
      bundleFindFileId="local"
    >
      {body}
    </DiffBundleFileSectionFrame>
  ) : (
    body
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
const body = <PlainCopy />;
createRoot(root).render(
  <ResolvedThemeContext.Provider
    value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
  >
    {params.has("worker") ? (
      <DiffWorkerPoolProvider>{body}</DiffWorkerPoolProvider>
    ) : (
      body
    )}
  </ResolvedThemeContext.Provider>,
);
