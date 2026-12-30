import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { MoveDialog } from "@/components/epic-canvas/renderers/move-dialog";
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
    <MoveDialog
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
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </QueryClientProvider>,
);
