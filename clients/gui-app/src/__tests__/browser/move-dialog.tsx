import { useEffect, useState } from "react";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  THREAD_MOVE_NOTICE,
  chatTypeUnconfirmed,
} from "@/components/epic-canvas/renderers/move-thread-messages";
import {
  MoveProgress,
  ThreadPicker,
  type ThreadChoice,
  type MoveProgressRow,
} from "@/components/epic-canvas/renderers/move-threads";
import { ChatMoveFolders } from "@/components/epic-canvas/renderers/move-folder-pairs";
import {
  MoveDialog,
  type MoveDialogProps,
} from "@/components/epic-canvas/renderers/move-dialog";
import {
  moveRows,
  moveIntent,
  rowIntent,
  type MoveEdits,
  type SourceFolder,
  type Summary,
} from "@/components/epic-canvas/renderers/move-folder-model";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const source = hostScopeOptionFixture({ hostId: "mac", name: "MacBook Pro" });
const office = hostScopeOptionFixture({
  hostId: "linux",
  platform: "linux-x64",
  name: "Office Linux",
  isLocalMachine: false,
});
const other = hostScopeOptionFixture({ hostId: "home", name: "Another Mac" });
const folders: SourceFolder[] = ["web-app", "api", "docs"].map(
  (repo, index) => ({
    workspacePath: "~/work/" + repo,
    repoIdentifier: { owner: "example", repo },
    isPrimary: index === 0,
    mode: index === 0 ? "worktree" : "local",
    branch: ["feature/login", "fix/limits", "main"][index],
  }),
);
const mappings = ["web-app", "api"].map((repo) => ({
  repoIdentifier: { owner: "example", repo },
  workspacePath: "~/code/" + repo,
}));
const branches = ["main", "feature/login", "hotfix"].map((name) => ({
  name,
  isRemoteOnly: false,
  isCurrent: name === "main",
}));

export function Fixture() {
  const [edits, update] = useState<MoveEdits>(new Map());
  const [checking, finish] = useState(
    new URLSearchParams(location.search).has("late"),
  );
  useEffect(() => {
    const answer = () => finish(false);
    window.addEventListener("other-computer-ready", answer);
    return () => window.removeEventListener("other-computer-ready", answer);
  }, []);
  const [selected, choose] = useState(checking ? "" : office.hostId);
  const hosts = checking ? [office] : [other, office];
  const target = hosts.find((h) => h.hostId === selected) ?? null;
  const needsUpdate =
    selected === office.hostId &&
    new URLSearchParams(location.search).has("older");
  const summaries = new Map<string, Summary>();
  for (const mapping of mappings) {
    summaries.set(mapping.workspacePath, {
      ...mapping,
      isGitRepo: true,
      mainBranch: "main",
      worktrees: [
        {
          worktreePath: mapping.workspacePath,
          isMain: true,
          branch: "main",
          head: null,
          isLocked: false,
        },
      ],
      scripts: null,
      repoBranchPrefix: { status: "absent" },
      resolvedAt: 1,
      presence: "present",
    });
  }
  const pairs = moveRows(
    folders,
    { entries: [], mappings, summaries },
    edits,
  ).map((row) => {
    const summary =
      row.folder === null
        ? null
        : (summaries.get(row.folder.workspacePath) ?? null);
    return {
      row,
      summary,
      branches,
      intent: summary === null ? null : rowIntent(row, summary, branches),
    };
  });
  const intent = needsUpdate ? undefined : moveIntent(pairs, edits);
  return (
    <Preview
      title="Move bot"
      description="Commands this chat is running on the current computer will stop. If that computer doesn’t respond, they may keep running and only saved messages will move."
      source={source}
      target={target}
      hosts={hosts}
      showPicker
      checking={checking}
      note={null}
      onChoose={choose}
      workspace={
        target === null
          ? null
          : {
              pairs: needsUpdate ? null : pairs,
              needsUpdate,
              update: (changes) =>
                update((old) => new Map([...old, ...changes])),
              checking: false,
              preparing: false,
              blocked: !needsUpdate && intent === undefined,
              prepare: () => Promise.resolve(),
              retry: null,
              target: null,
              intent,
            }
      }
      rejectedFolders={false}
      moving={false}
      busy={false}
      onClose={() => {
        document.body.dataset.closed = "yes";
      }}
      move={
        target === null
          ? null
          : () => {
              document.body.dataset.moved = JSON.stringify({
                target: selected,
                intent,
              });
            }
      }
      actions={null}
    />
  );
}
const threads: ThreadChoice[] = [
  "Release checklist",
  "Build notes",
  "Support questions",
  "Website updates",
  "Documentation",
  ...Array.from(
    { length: 40 },
    (_, i) => "Archived discussion " + (i + 1) + " " + "long".repeat(24),
  ),
].map((title, i) => {
  const host = [source, source, source, office, other][i] ?? source;
  return {
    id: String(i),
    title,
    hostId: host.hostId,
    computer: host.name,
    working: i === 0,
    archived: i >= 5,
    service: i === 2 ? "Slack" : null,
    reason: null,
  };
});
function BotFixture({ options }: { options: MoveDialogProps }) {
  const [selected, select] = useState(new Set<string>());
  const [progress, setProgress] = useState<MoveProgressRow[]>([]);
  const { target, workspace } = options;
  useEffect(() => {
    const finish = (event: Event) =>
      setProgress((rows) =>
        rows.map((row) => {
          if (event.type === "move-complete")
            return { ...row, status: "moved" };
          if (row.status !== "moving") return row;
          if (event.type === "move-lost")
            return {
              ...row,
              status: "unconfirmed",
              reason: "Couldn’t reach the new computer or confirm the move.",
            };
          return {
            ...row,
            status: "failed",
            reason: chatTypeUnconfirmed(source.name),
          };
        }),
      );
    const events = ["move-finished", "move-lost", "move-complete"];
    for (const name of events) window.addEventListener(name, finish);
    return () => {
      for (const name of events) window.removeEventListener(name, finish);
    };
  }, []);
  if (!target || !workspace) return <MoveDialog {...options} />;
  const chosen = threads.filter((row) => selected.has(row.id));
  const names = ["Release assistant", ...chosen.map((row) => row.title)];
  if (progress.length)
    return (
      <MoveProgress
        rows={progress}
        target={target.name}
        changes={null}
        close={options.onClose}
        restart={() => {
          select(
            new Set(
              progress
                .filter((row) => row.id !== "bot" && row.status !== "moved")
                .map((row) => row.id),
            ),
          );
          setProgress([]);
        }}
      />
    );
  return (
    <MoveDialog
      {...options}
      description={THREAD_MOVE_NOTICE}
      workspace={null}
      moveLabel={
        chosen.length
          ? `Move bot and ${chosen.length} thread${chosen.length === 1 ? "" : "s"}`
          : "Move bot only"
      }
      move={() =>
        setProgress(
          names.map((title, i) => ({
            id: i === 0 ? "bot" : chosen[i - 1].id,
            title,
            status:
              names.length === 1
                ? "moving"
                : ((["moved", "moving"] as const)[i] ?? "queued"),
          })),
        )
      }
      renderPreview={(boundary) => (
        <ThreadPicker
          rows={threads}
          targetId={target.hostId}
          selected={selected}
          toggle={(id) =>
            select((old) => {
              const next = new Set(old);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
        >
          <div className="mt-2 font-medium">Folders on {target.name}</div>
          <div className="min-w-0 divide-y rounded-lg border">
            {names.map((name, i) => (
              <ChatMoveFolders
                key={name}
                sourceName={i === 0 ? source.name : chosen[i - 1].computer}
                name={name}
                target={target}
                boundary={boundary}
                workspace={{
                  ...workspace,
                  pairs: workspace.pairs?.slice(i % 2, (i % 2) + 1) ?? null,
                }}
              />
            ))}
          </div>
        </ThreadPicker>
      )}
    />
  );
}
function Preview(options: MoveDialogProps) {
  return new URLSearchParams(location.search).has("threads") ? (
    <BotFixture options={options} />
  ) : (
    <MoveDialog {...options} />
  );
}
__setAgentActivityPlaneAnsweringForTests();
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </QueryClientProvider>,
);
