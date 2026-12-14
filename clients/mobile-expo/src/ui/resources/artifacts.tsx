import { EpicStateStreamClient } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicCommentThreadRecord } from "@traycer/protocol/host/epic/state-subscribe";
import { useEffect, useState } from "react";
import { FlatList, ScrollView, Text, View } from "react-native";
import { common, useAppearance } from "../appearance";
import { age, type Icon } from "../parts";
import {
  Bar,
  Choices,
  Detail,
  Empty,
  Heading,
  Note,
  Read,
  Row,
  Search,
  Tool,
} from "./controls";
import { Feed } from "./feed";
import { read, type Source } from "./read";
import {
  RecordIndex,
  commentText,
  sampleRecords,
  type Artifact,
  type Records,
} from "./records";
import { ArtifactBody, Deleted, Versions, sampleBody } from "./reader";
import { nestedRows } from "./tree";

const icons: Record<Artifact["kind"], Icon> = {
  spec: "file-text",
  ticket: "check-square",
  story: "book-open",
  review: "clipboard",
  file: "file",
  html: "globe",
  canvas: "layout",
};
const filters = [
  "All",
  "Spec",
  "Ticket",
  "Story",
  "Review",
  "HTML",
  "Canvas",
  "File",
] as const;
const statuses = ["To do", "In progress", "Complete", "Cancelled"];
const threads = ["Open", "Resolved", "All"] as const;

export function Artifacts({
  task,
  remote,
  comments,
  initialId,
}: Source & { comments: boolean; initialId?: string }) {
  return (
    <Feed<Records>
      remote={remote}
      sample={() => sampleRecords(task.title)}
      start={(source, listener) => {
        let index: RecordIndex | null = null;
        return new EpicStateStreamClient({
          wsStreamClient: source.streamClient,
          epicId: task.id,
          resumeProvider: () => null,
          callbacks: {
            onSnapshot(frame) {
              index = new RecordIndex(frame);
              listener.receive(index.view());
            },
            onDelta(frame) {
              if (index?.apply(frame)) listener.receive(index.view());
              else listener.failed();
            },
            onTrustChanged(frame) {
              if (index && index.epoch === frame.authorityEpoch) {
                index.synced = frame.reconciledWithCloud;
                listener.receive(index.view());
              }
            },
            onResumed: listener.failed,
            onConnectionStatus: listener.status,
          },
        });
      }}
    >
      {(data, refresh) => (
        <Catalog
          key={data.epoch}
          initialId={initialId}
          remote={remote}
          task={task}
          data={data}
          comments={comments}
          refresh={refresh}
        />
      )}
    </Feed>
  );
}

type CatalogProps = Source & {
  initialId?: string;
  comments: boolean;
  data: Records;
  refresh: () => void;
};
function Catalog({
  initialId,
  task,
  remote,
  data,
  comments,
  refresh,
}: CatalogProps) {
  const [selected, select] = useState<string | null>(initialId ?? null);
  const [deleted, setDeleted] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState(false);
  const [filter, setFilter] = useState<(typeof filters)[number]>("All");
  const [order, setOrder] = useState<"Updated" | "Created" | "Name">("Updated");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const item = data.artifacts.find((a) => a.id === selected);
  if (deleted)
    return (
      <Detail title="Deleted artifacts" back={() => setDeleted(false)}>
        <Deleted remote={remote} task={task} />
      </Detail>
    );
  if (item)
    return (
      <ArtifactDetail
        key={item.id}
        item={item}
        task={task}
        remote={remote}
        comments={comments}
        back={() => select(null)}
        rows={data.threads.filter((thread) => thread.artifactId === item.id)}
      />
    );
  const available = data.artifacts.filter(
    (a) =>
      (!comments || a.kind !== "file") &&
      (filter === "All" || a.kind === filter.toLowerCase()),
  );
  function list(items: Artifact[], flat: boolean) {
    const rows = flat
      ? items.map((item) => ({ item, depth: 0 }))
      : nestedRows(
          items.sort((a, b) =>
            order === "Updated"
              ? b.updatedAt - a.updatedAt
              : order === "Created"
                ? b.createdAt - a.createdAt
                : a.title.localeCompare(b.title),
          ),
        );
    return (
      <FlatList
        data={rows}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(row) => row.item.id}
        ListEmptyComponent={
          <Empty
            text={
              flat
                ? "No artifacts match your search."
                : filter !== "All"
                  ? "No artifacts match your filter."
                  : "No artifacts yet."
            }
          />
        }
        renderItem={({ item: { item: a, depth } }) => {
          const count = comments
            ? data.threads.filter((t) => t.artifactId === a.id).length
            : 0;
          return (
            <Row
              label={a.title || a.folderName}
              depth={depth}
              icon={icons[a.kind]}
              onPress={() => select(a.id)}
              tail={
                comments ? (
                  <Note>{count}</Note>
                ) : "status" in a ? (
                  <Note>{statuses[a.status]}</Note>
                ) : null
              }
            />
          );
        }}
      />
    );
  }
  return (
    <>
      {comments && <Note>Open an artifact to read its comments.</Note>}
      <Bar>
        <Search value={query} set={setQuery} placeholder="Search artifacts" />
        <Tool
          icon="filter"
          label="Filter artifacts"
          active={options || filter !== "All"}
          onPress={() => setOptions(!options)}
        />
        {!comments && (
          <Tool
            icon="trash-2"
            label="Deleted artifacts"
            onPress={() => setDeleted(true)}
          />
        )}
        <Tool icon="refresh-cw" label="Refresh artifacts" onPress={refresh} />
      </Bar>
      {options && (
        <>
          <Choices items={filters} value={filter} onSelect={setFilter} />
          <Choices
            items={["Updated", "Created", "Name"] as const}
            value={order}
            onSelect={setOrder}
          />
        </>
      )}
      {!data.synced && <Note>Syncing artifacts…</Note>}
      {!search ? (
        list(available, false)
      ) : remote === null ? (
        list(
          available.filter((a) =>
            sampleBody(a).toLowerCase().includes(search.toLowerCase()),
          ),
          true,
        )
      ) : (
        <Read
          remote={remote}
          key={search}
          load={async (source) => {
            if (!source) throw new Error();
            return read(source, "epic.searchArtifacts", {
              epicId: task.id,
              query: search,
              fields: { title: true, path: true, body: true },
              filters: { kinds: null, statuses: null, subtreePath: null },
              limit: 200,
            });
          }}
        >
          {(result, retry) => {
            if (result.outcome === "mirror-unavailable")
              return (
                <Empty text="Artifact search isn’t ready yet." retry={retry} />
              );
            const byId = new Map(available.map((a) => [a.id, a]));
            return (
              <>
                {result.truncated && (
                  <Note>More results exist. Refine your search.</Note>
                )}
                {list(
                  result.results.flatMap(
                    (hit) => byId.get(hit.artifactId) ?? [],
                  ),
                  true,
                )}
              </>
            );
          }}
        </Read>
      )}
    </>
  );
}

function ArtifactDetail({
  remote,
  task,
  item,
  comments,
  back,
  rows,
}: Source & {
  item: Artifact;
  comments: boolean;
  back: () => void;
  rows: EpicCommentThreadRecord[];
}) {
  const [page, setPage] = useState<"body" | "comments" | "history">(
    comments ? "comments" : "body",
  );
  function goBack() {
    if (page !== (comments ? "comments" : "body"))
      setPage(comments ? "comments" : "body");
    else back();
  }
  return (
    <Detail
      title={item.title || item.folderName}
      back={goBack}
      actions={
        <>
          {page === "body" && item.kind !== "canvas" && (
            <Tool
              icon="clock"
              label="Version history"
              onPress={() => setPage("history")}
            />
          )}
          {page === "body" && item.kind !== "file" && (
            <Tool
              icon="message-circle"
              label="Comments"
              onPress={() => setPage("comments")}
            />
          )}
          {page === "comments" && (
            <Tool
              icon="file-text"
              label="Open artifact"
              onPress={() => setPage("body")}
            />
          )}
        </>
      }
    >
      {page === "comments" ? (
        <Comments rows={rows} userId={remote?.userId} />
      ) : page === "history" ? (
        <Versions
          task={task}
          remote={remote}
          artifactId={item.id}
          kind={item.kind}
        />
      ) : (
        <ArtifactBody
          key={item.revision}
          task={task}
          remote={remote}
          item={item}
        />
      )}
    </Detail>
  );
}

function Comments({
  rows,
  userId,
}: {
  rows: EpicCommentThreadRecord[];
  userId: string | undefined;
}) {
  const { colors } = useAppearance();
  const [status, setStatus] = useState<(typeof threads)[number]>("Open");
  const [selected, select] = useState("");
  const filtered = rows
    .filter((t) => status === "All" || t.resolved === (status === "Resolved"))
    .sort((a, b) => b.createdAt - a.createdAt);
  const thread = rows.find((t) => t.threadId === selected);
  if (thread)
    return (
      <Detail
        title={thread.resolved ? "Resolved" : "Comments"}
        back={() => select("")}
      >
        <ScrollView>
          {(thread.data.quotedText || thread.data.label) && (
            <Note>{thread.data.quotedText || thread.data.label}</Note>
          )}
          {thread.comments.map((c) => (
            <View key={c.commentId}>
              <Heading>
                {c.author.userId === userId
                  ? "You"
                  : c.author.fallbackHandle || "Unknown author"}{" "}
                · {age(c.createdAt)}
              </Heading>
              <Text
                selectable
                style={{
                  fontSize: 16,
                  lineHeight: 23,
                  paddingHorizontal: 14,
                  color: colors.text,
                }}
              >
                {commentText(c.content)}
              </Text>
            </View>
          ))}
        </ScrollView>
      </Detail>
    );
  return (
    <View style={common.fill}>
      <Choices items={threads} value={status} onSelect={setStatus} />
      <FlatList
        data={filtered}
        keyExtractor={(t) => t.threadId}
        ListEmptyComponent={
          <Empty
            text={
              status === "Resolved"
                ? "No resolved comments yet."
                : status === "Open"
                  ? "No open comments."
                  : "No comments on this artifact yet."
            }
          />
        }
        renderItem={({ item: t }) => {
          const first = t.comments[0];
          return (
            <Row
              icon={t.resolved ? "check-circle" : "message-circle"}
              label={
                first
                  ? commentText(first.content)
                  : t.data.quotedText || "Comment"
              }
              description={[
                first?.author.fallbackHandle,
                age(t.createdAt),
                t.comments.length === 2
                  ? "1 reply"
                  : t.comments.length > 2
                    ? t.comments.length - 1 + " replies"
                    : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() => select(t.threadId)}
            />
          );
        }}
      />
    </View>
  );
}
