import Feather from "@expo/vector-icons/Feather";
import type {
  GitChangedFile,
  GitStage,
} from "@traycer/protocol/host/git-schemas";
import type { WorkspaceListFileTreeResponse } from "@traycer/protocol/host/workspace/unary-schemas";
import { useMemo, useState } from "react";
import { FlatList, ScrollView, SectionList, Text, View } from "react-native";
import { common, useAppearance } from "../appearance";
import {
  Bar,
  Code,
  Counts,
  Detail,
  Empty,
  Note,
  Prose,
  Read,
  Row,
  Search,
  Tool,
} from "./controls";
import { read, type Source } from "./read";
import { fileRows, taskRoots, type Root } from "./tree";

const sampleFiles = new Map([
  [
    "README.md",
    "# Storefront\n\nUse the guest checkout or a saved address.\n\n## Mobile checks\n- Keep the total visible.\n- Show the payment button above the keyboard.",
  ],
  [
    "src/checkout/Address.tsx",
    "export function Address({ street, unit }) {\n  return <Text>{street} {unit}</Text>;\n}",
  ],
  [
    "src/checkout/Payment.tsx",
    'export function Payment() {\n  return <Button title="Pay now" />;\n}',
  ],
  [
    "src/search.ts",
    "export function search(items, query) {\n  return items.filter(item => item.includes(query));\n}",
  ],
]);
export const samplePatch =
  "@@ -1,3 +1,3 @@\n export function Address({ street, unit }) {\n-  return <Text>{street}</Text>;\n+  return <Text>{street} {unit}</Text>;\n }";

export function WorkspaceFiles({
  remote,
  task,
  git,
}: Source & { git: boolean }) {
  const { colors } = useAppearance();
  const [selected, setSelected] = useState("");
  const [picker, setPicker] = useState(false);
  const [option, setOption] = useState(false);
  return (
    <Read
      remote={remote}
      load={async (source) =>
        source
          ? taskRoots(
              await read(source, "worktree.listBindingsForEpic", {
                epicId: task.id,
                purpose: git ? "git" : "directory",
              }),
              source.hostId,
              git,
            )
          : [{ path: "storefront", branch: "checkout" }]
      }
    >
      {(roots, refresh) => {
        const root = roots.find((r) => r.path === selected) ?? roots[0];
        if (!root)
          return (
            <Empty
              text={
                git
                  ? "No Git worktrees on this computer."
                  : "No folders on this computer."
              }
              retry={refresh}
            />
          );
        return (
          <>
            <Bar>
              <View style={common.fill}>
                <Row
                  icon={git ? "git-branch" : "folder"}
                  label={root.path.split(/[\\/]/).pop() || root.path}
                  description={root.branch ?? undefined}
                  onPress={() => setPicker(!picker)}
                  tail={
                    <Feather
                      name={picker ? "chevron-up" : "chevron-down"}
                      size={16}
                      color={colors.muted}
                    />
                  }
                />
              </View>
              <Tool
                icon={git ? "align-left" : option ? "eye" : "eye-off"}
                label={git ? "Ignore whitespace" : "Show ignored files"}
                active={option}
                onPress={() => setOption(!option)}
              />
              <Tool icon="refresh-cw" label="Refresh" onPress={refresh} />
            </Bar>
            {picker ? (
              <FlatList
                data={roots}
                keyExtractor={(item) => item.path}
                renderItem={({ item }) => (
                  <Row
                    icon="folder"
                    label={item.path}
                    description={item.branch ?? undefined}
                    active={root === item}
                    onPress={() => {
                      setSelected(item.path);
                      setPicker(false);
                    }}
                  />
                )}
              />
            ) : git ? (
              <Changes
                key={JSON.stringify([root.path, option])}
                remote={remote}
                root={root}
                ignore={option}
              />
            ) : (
              <Files
                key={JSON.stringify([root.path, option])}
                remote={remote}
                root={root}
                ignored={option}
              />
            )}
          </>
        );
      }}
    </Read>
  );
}

type WorkspaceProps = { remote: Source["remote"]; root: Root };

function Files({
  remote,
  root,
  ignored,
}: WorkspaceProps & { ignored: boolean }) {
  const workspacePath = root.path;
  return (
    <Read<WorkspaceListFileTreeResponse>
      remote={remote}
      load={async (source) =>
        source
          ? read(source, "workspace.listFileTree", {
              workspacePath,
              maxFiles: 50000,
              includeIgnored: ignored,
            })
          : {
              workspacePath,
              files: [...sampleFiles.keys()].map((path) => ({
                path,
                name: path.split("/").pop() || path,
              })),
              truncated: false,
              gitStatus: [
                { path: "src/checkout/Address.tsx", status: "modified" },
              ],
            }
      }
    >
      {(tree) => <FileList tree={tree} remote={remote} />}
    </Read>
  );
}

function FileList({
  tree,
  remote,
}: {
  tree: WorkspaceListFileTreeResponse;
  remote: Source["remote"];
}) {
  const { colors } = useAppearance();
  const [expanded, setExpanded] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const [path, setPath] = useState("");
  const [sourceMode, setSourceMode] = useState(false);
  const rows = useMemo(
    () => fileRows(tree.files, expanded, query),
    [tree, expanded, query],
  );
  const status = useMemo(
    () => new Map(tree.gitStatus.map((item) => [item.path, item.status])),
    [tree],
  );
  const markdown = /\.md(x|own|arkdown)?$/i.test(path);
  if (path)
    return (
      <Detail
        title={path}
        back={() => {
          setPath("");
          setSourceMode(false);
        }}
        actions={
          markdown ? (
            <Tool
              icon={sourceMode ? "eye" : "code"}
              label={sourceMode ? "Preview" : "Source"}
              onPress={() => setSourceMode(!sourceMode)}
            />
          ) : null
        }
      >
        <Read
          remote={remote}
          load={async (source) =>
            source
              ? read(source, "workspace.readFile", {
                  workspacePath: tree.workspacePath,
                  filePath: path,
                  maxBytes: 500000,
                })
              : {
                  content: sampleFiles.get(path) ?? null,
                  truncated: false,
                  error: null,
                }
          }
        >
          {(file, retry) =>
            file.error || file.content === null ? (
              <Empty text="Couldn’t preview this file." retry={retry} />
            ) : markdown && !sourceMode ? (
              <ScrollView>
                {file.truncated && <Note>Partial preview</Note>}
                <Prose text={file.content} />
              </ScrollView>
            ) : (
              <Code
                content={file.content}
                diff={false}
                truncated={file.truncated}
              />
            )
          }
        </Read>
      </Detail>
    );
  return (
    <>
      <Bar>
        <Search placeholder="Search files" value={query} set={setQuery} />
        <Tool
          icon="chevrons-up"
          label="Collapse all"
          onPress={() => setExpanded(new Set())}
        />
      </Bar>
      {tree.truncated && (
        <Note>Only the first {tree.files.length} files are shown.</Note>
      )}
      <FlatList
        data={rows}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.path}
        ListEmptyComponent={
          <Empty
            text={
              query ? "No files match your search." : "No files in this folder."
            }
          />
        }
        renderItem={({ item }) => {
          const open = expanded.has(item.path);
          const change = status.get(item.path);
          return (
            <Row
              icon={
                item.folder ? (open ? "chevron-down" : "chevron-right") : "file"
              }
              label={item.name}
              depth={item.depth}
              description={query.trim() ? item.path : undefined}
              tail={
                change ? (
                  <Text style={{ color: colors.muted }}>{change}</Text>
                ) : null
              }
              onPress={() => {
                if (!item.folder) {
                  setPath(item.path);
                  return;
                }
                const next = new Set(expanded);
                if (open) next.delete(item.path);
                else next.add(item.path);
                setExpanded(next);
              }}
            />
          );
        }}
      />
    </>
  );
}

type Change = Pick<
  GitChangedFile,
  | "path"
  | "previousPath"
  | "stage"
  | "status"
  | "insertions"
  | "deletions"
  | "isBinary"
>;
type Repo = {
  path: string;
  label: string;
  files: Change[];
  unavailable: boolean;
};
const stages: Record<GitStage, string> = {
  conflicted: "Conflicts",
  staged: "Staged changes",
  unstaged: "Changes",
  untracked: "Untracked files",
};
function Changes({
  remote,
  root,
  ignore,
}: WorkspaceProps & { ignore: boolean }) {
  const [selection, setSelection] = useState<{
    file: Change;
    dir: string;
  } | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  return (
    <Read<Repo[]>
      remote={remote}
      load={async (source) => {
        if (!source)
          return [
            {
              label: root.path,
              path: root.path,
              unavailable: false,
              files: [
                {
                  path: "src/checkout/Address.tsx",
                  status: "modified",
                  previousPath: null,
                  stage: "unstaged",
                  insertions: 1,
                  deletions: 1,
                  isBinary: false,
                },
              ],
            },
          ];
        const result = await read(source, "git.listChangedFiles", {
          runningDir: root.path,
          hostId: source.hostId,
          ignoreWhitespace: ignore,
          includeSubmodules: true,
        });
        return [
          {
            path: result.runningDir,
            label: result.branch || root.path,
            files: result.files,
            unavailable: result.repoMode === "refused",
          },
          ...result.submodules.map((m) => ({
            path: m.repoRoot,
            label: m.parentPath,
            files: m.files,
            unavailable: m.availability.state === "unavailable",
          })),
        ];
      }}
    >
      {(repos) => {
        if (selection) {
          const { file, dir } = selection;
          return (
            <Detail title={file.path} back={() => setSelection(null)}>
              <Read
                remote={remote}
                load={async (source) =>
                  source
                    ? read(source, "git.getFileDiff", {
                        runningDir: dir,
                        hostId: source.hostId,
                        filePath: file.path,
                        previousPath: file.previousPath,
                        stage: file.stage,
                        ignoreWhitespace: ignore,
                        byteBudget: 500000,
                      })
                    : {
                        patch: samplePatch,
                        isBinary: false,
                        isTruncated: false,
                      }
                }
              >
                {(diff) =>
                  diff.isBinary ? (
                    <Empty text="Binary file" />
                  ) : diff.patch ? (
                    <Code
                      content={diff.patch}
                      diff
                      truncated={diff.isTruncated}
                    />
                  ) : (
                    <Empty text="No text changes." />
                  )
                }
              </Read>
            </Detail>
          );
        }
        const sections = repos.flatMap((repo) =>
          Object.entries(stages).flatMap(([stage, label]) => {
            const files = repo.files.filter((f) => f.stage === stage);
            if (!files.length) return [];
            const key = JSON.stringify([repo.path, stage]);
            return [
              {
                key,
                dir: repo.path,
                title:
                  (repos.length > 1 ? repo.label + " · " : "") +
                  label +
                  " (" +
                  files.length +
                  ")",
                data: collapsed.has(key) ? [] : files,
              },
            ];
          }),
        );
        return (
          <>
            {repos
              .filter((repo) => repo.unavailable)
              .map((repo) => (
                <Note key={repo.path}>{repo.label} · Changes unavailable</Note>
              ))}
            {ignore && <Note>Ignoring whitespace</Note>}
            {sections.length === 0 ? (
              <Empty
                text={
                  repos.some((repo) => repo.unavailable)
                    ? "Couldn’t load all changes."
                    : "No changes"
                }
              />
            ) : (
              <SectionList
                sections={sections}
                stickySectionHeadersEnabled={false}
                keyExtractor={(item) => item.path}
                renderSectionHeader={({ section }) => (
                  <Row
                    label={section.title}
                    icon={
                      collapsed.has(section.key)
                        ? "chevron-right"
                        : "chevron-down"
                    }
                    onPress={() => {
                      const next = new Set(collapsed);
                      if (!next.delete(section.key)) next.add(section.key);
                      setCollapsed(next);
                    }}
                  />
                )}
                renderItem={({ item, section }) => (
                  <Row
                    icon="file"
                    label={item.path}
                    description={
                      item.previousPath
                        ? item.previousPath + " → " + item.path
                        : item.status
                    }
                    tail={
                      item.isBinary ? (
                        <Note>Binary</Note>
                      ) : (
                        <Counts
                          added={item.insertions}
                          removed={item.deletions}
                        />
                      )
                    }
                    onPress={() =>
                      setSelection({ file: item, dir: section.dir })
                    }
                  />
                )}
              />
            )}
          </>
        );
      }}
    </Read>
  );
}
