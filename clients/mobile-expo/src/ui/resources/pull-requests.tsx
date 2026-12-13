import {
  prSubscribeDetailServerFrameSchema,
  prSubscribeListForEpicServerFrameSchema,
  type PrDetailCore,
  type PrLightItem,
  type PrSourceStatus,
  type PrSourceNotice,
  type PrSubscribeDetailOpenRequest,
  type PrSubscribeDetailServerFrame,
  type PrSubscribeListForEpicServerFrame,
} from "@traycer/protocol/host/pr-schemas";
import { useState } from "react";
import { ScrollView, SectionList, Text, View } from "react-native";
import { common, useAppearance } from "../appearance";
import { Choices as Menu } from "../parts";
import {
  Bar,
  Code,
  Counts,
  Detail,
  Empty,
  Heading,
  Note,
  Prose,
  Read,
  Row,
  Search,
  Tool,
} from "./controls";
import { Feed } from "./feed";
import { read, type Source } from "./read";
import { sampleDetail, samplePullRequest } from "./sample-pr";
import { samplePatch } from "./workspace";

type ListData = Exclude<PrSubscribeListForEpicServerFrame, { kind: "error" }>;
type DetailData = Exclude<PrSubscribeDetailServerFrame, { kind: "error" }>;
const tabs = ["Overview", "Commits", "Feedback", "Checks", "Files"] as const;
const states = ["All", "Open", "Merged", "Closed"] as const;
function Freshness({
  sourceStatus,
  notice,
}: {
  sourceStatus: PrSourceStatus;
  notice: PrSourceNotice | null;
}) {
  if (notice)
    return (
      <Note>
        {notice.kind === "rate-limited"
          ? "GitHub rate limit reached."
          : "Refresh paused."}{" "}
        {notice.retryAt
          ? "Try again at " + new Date(notice.retryAt).toLocaleTimeString()
          : ""}
      </Note>
    );
  if (sourceStatus === "ok") return null;
  return (
    <Note>
      {
        {
          cached: "Showing cached results.",
          partial: "Some pull requests couldn’t be refreshed.",
          error: "Could not refresh pull requests",
          "gh-unavailable": "GitHub CLI unavailable",
        }[sourceStatus]
      }
    </Note>
  );
}

function groupRows(
  items: PrLightItem[],
  query: string,
  state: string,
  folded: Set<string>,
) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const repos = new Map<string, PrLightItem[]>();
  for (const item of items) {
    if (state !== "All" && item.state !== state.toLowerCase()) continue;
    const { owner, repo } = item.repoIdentifier;
    const title = [owner, repo].filter(Boolean).join("/") || "Repository";
    const text = [
      title,
      item.title,
      item.headRefName,
      item.baseRefName,
      item.base ? "#" + item.base.prNumber : "",
    ]
      .join(" ")
      .toLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const group = repos.get(title);
    if (group) group.push(item);
    else repos.set(title, [item]);
  }
  return [...repos].map(([name, rows]) => {
    const closed = !query && folded.has(name);
    return {
      key: name,
      name,
      closed,
      count: rows.length,
      data: closed ? [] : rows,
    };
  });
}

export function PullRequests({ remote, task }: Source) {
  const [selected, select] = useState<PrSubscribeDetailOpenRequest | null>(
    null,
  );
  const [query, setQuery] = useState("");
  const [state, setState] = useState<(typeof states)[number]>("Open");
  const [menu, setMenu] = useState(false);
  const [folded, setFolded] = useState(new Set<string>());
  const epicId = task.id;
  if (selected)
    return (
      <Detail
        title={selected.owner + "/" + selected.repo + " #" + selected.prNumber}
        back={() => select(null)}
      >
        <Feed<DetailData>
          remote={remote}
          sample={() => sampleDetail(task.title)}
          start={(source, listener) => {
            const stream = source.streamClient.subscribe(
              "pr.subscribeDetail",
              selected,
            );
            stream.onStatusChange(listener.status);
            stream.onServerFrame((envelope, bytes) => {
              const result =
                prSubscribeDetailServerFrameSchema.safeParse(envelope);
              if (
                bytes !== null ||
                !result.success ||
                result.data.kind === "error"
              ) {
                listener.failed();
                return;
              }
              const { base, githubHost } = result.data.core;
              if (
                githubHost !== selected.githubHost ||
                base.owner !== selected.owner ||
                base.repo !== selected.repo ||
                base.prNumber !== selected.prNumber
              ) {
                listener.failed();
                return;
              }
              listener.receive(result.data);
            });
            return stream;
          }}
        >
          {(data, refresh) => (
            <PrDetail
              data={data}
              refresh={refresh}
              remote={remote}
              task={task}
            />
          )}
        </Feed>
      </Detail>
    );
  return (
    <Feed<ListData>
      remote={remote}
      sample={() => ({
        kind: "snapshot",
        hasBinaryPayload: false,
        sourceStatus: "ok",
        notice: null,
        items: [samplePullRequest(task.title)],
      })}
      start={(source, listener) => {
        const stream = source.streamClient.subscribe(
          "pr.subscribeListForEpic",
          { epicId, mode: "foreground" },
        );
        stream.onStatusChange(listener.status);
        stream.onServerFrame((envelope, bytes) => {
          const result =
            prSubscribeListForEpicServerFrameSchema.safeParse(envelope);
          if (
            bytes !== null ||
            !result.success ||
            result.data.kind === "error"
          ) {
            listener.failed();
            return;
          }
          listener.receive(result.data);
        });
        return stream;
      }}
    >
      {(data, refresh) => {
        const sections = groupRows(data.items, query, state, folded);
        return (
          <>
            <Bar>
              <Search
                value={query}
                set={setQuery}
                placeholder="Search pull requests"
              />
              <View style={{ width: 108 }}>
                <Row
                  icon="chevron-down"
                  label={state}
                  onPress={() => setMenu(true)}
                />
              </View>
              <Tool
                icon="refresh-cw"
                label="Refresh pull requests"
                onPress={refresh}
              />
            </Bar>
            {menu && (
              <Menu
                title="Pull requests"
                close={() => setMenu(false)}
                options={states.map((title) => ({
                  title,
                  icon: state === title ? "check" : "git-pull-request",
                  action: () => setState(title),
                }))}
              />
            )}
            <Freshness {...data} />
            {!sections.length ? (
              data.items.length ? (
                <Empty text="No matching pull requests." />
              ) : data.sourceStatus === "ok" ? (
                <Empty text="No pull requests found for this task’s agents yet." />
              ) : null
            ) : (
              <SectionList
                sections={sections}
                keyboardShouldPersistTaps="handled"
                stickySectionHeadersEnabled={false}
                keyExtractor={(item, i) =>
                  item.prUrl ?? JSON.stringify([item.githubHost, item.base, i])
                }
                renderSectionHeader={({ section }) => (
                  <Row
                    label={section.name + " · " + section.count}
                    icon={section.closed ? "chevron-right" : "chevron-down"}
                    onPress={() => {
                      const next = new Set(folded);
                      if (!next.delete(section.name)) next.add(section.name);
                      setFolded(next);
                    }}
                  />
                )}
                renderItem={({ item }) => {
                  const { base, githubHost } = item;
                  const stack = item.stack;
                  return (
                    <Row
                      icon={
                        item.state === "merged"
                          ? "git-merge"
                          : "git-pull-request"
                      }
                      depth={item.repoRole === "submodule" ? 1 : 0}
                      label={item.title || item.headRefName || "Pull request"}
                      description={[
                        base ? "#" + base.prNumber : null,
                        item.isDraft ? "Draft" : item.state,
                        item.headRefName,
                        stack ? stack.position + " of " + stack.size : null,
                        item.liveness === "cache-only" ? "Cached" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      tail={
                        <Counts
                          added={item.additions}
                          removed={item.deletions}
                        />
                      }
                      onPress={
                        base && githubHost
                          ? () => select({ epicId, githubHost, ...base })
                          : undefined
                      }
                    />
                  );
                }}
              />
            )}
          </>
        );
      }}
    </Feed>
  );
}

function PrDetail({
  remote,
  task,
  data,
  refresh,
}: Source & { data: DetailData; refresh: () => void }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Overview");
  const [menu, setMenu] = useState(false);
  const [diff, setDiff] = useState(false);
  const { colors } = useAppearance();
  const { core, commits, activity, checks, reviewThreads, files } = data;
  if (diff)
    return (
      <Detail title="Pull request diff" back={() => setDiff(false)}>
        <PrDiff
          remote={remote}
          task={task}
          core={core}
          key={JSON.stringify([
            core.linkGroupKey,
            core.baseRefName,
            core.headRefName,
            core.headRefOid,
          ])}
        />
      </Detail>
    );
  return (
    <>
      <Bar>
        <View style={common.fill}>
          <Row icon="chevron-down" label={tab} onPress={() => setMenu(true)} />
        </View>
        <Counts added={core.additions} removed={core.deletions} />
        <Tool
          icon="refresh-cw"
          label="Refresh pull request"
          onPress={refresh}
        />
      </Bar>
      {menu && (
        <Menu
          title="Pull request"
          close={() => setMenu(false)}
          options={tabs.map((title) => ({
            title,
            icon: tab === title ? "check" : "circle",
            action: () => setTab(title),
          }))}
        />
      )}
      <ScrollView key={tab}>
        <Freshness {...data} />
        <Text
          selectable
          style={{
            color: colors.text,
            fontSize: 19,
            fontWeight: "600",
            margin: 14,
          }}
        >
          {core.title ?? "Pull request"}
        </Text>
        <Note>
          {[
            core.isDraft ? "Draft" : core.state,
            core.author?.login,
            core.headRefName && core.baseRefName
              ? core.headRefName + " → " + core.baseRefName
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Note>
        {tab === "Overview" && (
          <>
            <Prose text={core.body ?? "No description available."} />
            {core.reviewDecision && (
              <Row
                icon="users"
                label={core.reviewDecision.replaceAll("_", " ")}
                description={core.reviewRequests.map((a) => a.login).join(", ")}
              />
            )}
            {core.checksRollup && (
              <Row
                icon="check-circle"
                label={
                  core.checksRollup.success +
                  " of " +
                  core.checksRollup.total +
                  " checks passed"
                }
                onPress={() => setTab("Checks")}
              />
            )}
            <Row
              icon="message-circle"
              label="Feedback"
              onPress={() => setTab("Feedback")}
            />
          </>
        )}
        {tab === "Commits" && (
          <>
            {commits.commits.map((commit) => (
              <Row
                key={commit.oid}
                icon="git-commit"
                label={commit.messageHeadline || commit.oid}
                description={[
                  commit.oid.slice(0, 7),
                  commit.author?.login || commit.authorName,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
            {!commits.commits.length && <Note>No commits to show.</Note>}
            {commits.isTruncated && <Note>Showing recent commits.</Note>}
          </>
        )}
        {tab === "Checks" && (
          <>
            {checks.contexts.map((c, i) => (
              <Row
                key={i}
                icon={
                  c.conclusion === "success"
                    ? "check-circle"
                    : c.conclusion === "failure"
                      ? "x-circle"
                      : "clock"
                }
                label={[c.workflowName, c.name].filter(Boolean).join(" / ")}
                description={[c.conclusion || c.status, c.description]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
            {!checks.contexts.length && <Note>No checks to show.</Note>}
            {checks.isTruncated && <Note>Only some checks are shown.</Note>}
          </>
        )}
        {tab === "Feedback" && (
          <>
            {activity.items.map((item) => (
              <View key={item.id}>
                <Heading>
                  {item.author?.login || "Unknown author"} ·{" "}
                  {item.kind === "review"
                    ? item.state.replaceAll("_", " ")
                    : "Comment"}
                </Heading>
                <Prose text={item.body} />
              </View>
            ))}
            {reviewThreads.threads.map((thread) => (
              <View key={thread.id}>
                <Heading>
                  {thread.path}
                  {thread.line ? " · " + thread.line : ""}{" "}
                  {thread.isResolved
                    ? "· Resolved"
                    : thread.isOutdated
                      ? "· Outdated"
                      : ""}
                </Heading>
                {thread.diffHunk && <Note>{thread.diffHunk}</Note>}
                {thread.comments.map((c) => (
                  <View key={c.id}>
                    <Note>{c.author?.login}</Note>
                    <Prose text={c.body} />
                  </View>
                ))}
                {thread.totalCommentCount > thread.comments.length && (
                  <Note>Some replies are hidden.</Note>
                )}
              </View>
            ))}
            {!activity.items.length && !reviewThreads.threads.length && (
              <Note>No feedback to show.</Note>
            )}
            {(activity.isTruncated || reviewThreads.isTruncated) && (
              <Note>Only some feedback is shown.</Note>
            )}
          </>
        )}
        {tab === "Files" && (
          <>
            <Row
              icon="git-branch"
              label="Open diff"
              onPress={() => setDiff(true)}
            />
            {files.files.map((f) => (
              <Row
                key={f.path}
                icon="file"
                label={f.path}
                description={f.changeType ?? undefined}
                tail={<Counts added={f.additions} removed={f.deletions} />}
              />
            ))}
            {!files.files.length && <Note>No files to show.</Note>}
            {files.isTruncated && <Note>Only some files are shown.</Note>}
          </>
        )}
      </ScrollView>
    </>
  );
}

function PrDiff({ remote, task, core }: Source & { core: PrDetailCore }) {
  const [index, setIndex] = useState<number | null>(null);
  const {
    linkGroupKey,
    repoIdentifier,
    repoRole,
    baseRefName,
    headRefName,
    headRefOid,
  } = core;
  if (!remote) return <Code content={samplePatch} diff truncated={false} />;
  if (!linkGroupKey || !baseRefName || !headRefName)
    return <Empty text="No local checkout available for this pull request." />;
  const target = {
    epicId: task.id,
    linkGroupKey,
    repoIdentifier,
    repoRole,
    ignoreWhitespace: false,
  };
  return (
    <Read
      remote={remote}
      load={async (source) => {
        if (!source) throw new Error();
        return read(source, "pr.getLocalDiffSummary", {
          ...target,
          baseRefName,
          headRefName,
          expectedHeadOid: headRefOid,
        });
      }}
    >
      {(summary, retry) => {
        if (summary.kind === "unavailable")
          return <Empty text="The local diff is unavailable." retry={retry} />;
        const file = index === null ? null : summary.files[index];
        return (
          <>
            {summary.isStale && (
              <Note>This checkout differs from the pull request head.</Note>
            )}
            {file ? (
              <Detail title={file.path} back={() => setIndex(null)}>
                <Read
                  remote={remote}
                  load={async (source) => {
                    if (!source) throw new Error();
                    return read(source, "pr.getLocalFileDiff", {
                      ...target,
                      mergeBaseOid: summary.mergeBaseOid,
                      headOid: summary.localHeadOid,
                      path: file.path,
                      previousPath: file.previousPath,
                      pathBytes: file.pathBytes,
                      previousPathBytes: file.previousPathBytes,
                      byteBudget: 262144,
                    });
                  }}
                >
                  {(diff) =>
                    diff.kind === "unavailable" ? (
                      <Empty
                        text="This diff is unavailable."
                        retry={() => {
                          setIndex(null);
                          retry();
                        }}
                      />
                    ) : diff.isBinary ? (
                      <Empty text="Binary file" />
                    ) : (
                      <Code
                        content={diff.patch}
                        diff
                        truncated={diff.isTruncated}
                      />
                    )
                  }
                </Read>
              </Detail>
            ) : (
              <ScrollView>
                {!summary.files.length && <Note>No changes</Note>}
                {summary.files.map((f, i) => (
                  <Row
                    key={f.pathBytes ?? f.path}
                    icon="file"
                    label={f.path}
                    tail={<Counts added={f.insertions} removed={f.deletions} />}
                    onPress={() => setIndex(i)}
                  />
                ))}
              </ScrollView>
            )}
          </>
        );
      }}
    </Read>
  );
}
