import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ARTIFACT_RESTORE_PRECONDITION_PREFIX,
  ARTIFACT_REVIVE_RETRYABLE_PREFIX,
  type DeletedArtifactsListResponseV20,
} from "@traycer/protocol/host/epic/artifact-versions";
import { useEffect, useMemo, useState } from "react";
import { FlatList, ScrollView, StyleSheet } from "react-native";
import type { Task } from "../../../client";
import { call, type Remote } from "../../../live/directory/rpc";
import { Loading } from "../../appearance";
import { Markdown } from "../../chat/Markdown";
import { EmptyState, haptic, IconButton, Row, toast } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { KeptFiles } from "../files/KeptFiles";
import { KindSymbol } from "./kinds";
import { useTaskArtifacts } from "./live";
import type { Kind } from "./useArtifact";
import { versionTime } from "./versions";
import { ArtifactViewer } from "./viewer/ArtifactViewer";
import type { ViewerSource } from "./viewer/protocol";
import { useCanEdit } from "./writes";

const PAGE = 50;
const FAILED = "Couldn’t restore this artifact";

interface Entry {
  readonly artifactId: string;
  /** Names the deletion on a computer that keeps deleted records. */
  readonly deleteId: string | null;
  readonly deletedAt: number;
  readonly title: string;
  readonly kind: Kind | null;
  /** The saved version an older computer previews. */
  readonly observationId: string | null;
  /** Why it cannot come back, when it cannot. */
  readonly refused: string | null;
}

const REFUSED = {
  missing_scalars:
    "Cannot restore: the artifact’s title, kind, or tree position is missing.",
  missing_blob: "Cannot restore: the saved artifact body is missing.",
} as const;

const PRECONDITIONS: Readonly<Record<string, string>> = {
  "missing-blob": REFUSED.missing_blob,
  "missing-scalars": REFUSED.missing_scalars,
  "kind-mismatch": "Cannot restore this artifact.",
  "artifact-already-live": "This artifact has already been restored.",
  "artifact-not-deleted": "This artifact has already been restored.",
};

function entriesOf(page: DeletedArtifactsListResponseV20): readonly Entry[] {
  return page.source === "records"
    ? page.entries.map((entry) => ({
        ...entry,
        title: entry.title ?? "Untitled artifact",
        observationId: null,
        refused: null,
      }))
    : page.entries.map((entry) => ({
        artifactId: entry.artifactId,
        deleteId: null,
        deletedAt: entry.deletedAt,
        title: entry.title ?? "Untitled artifact",
        kind: entry.kind ?? null,
        observationId: entry.lastObservationId,
        refused:
          entry.kind === "canvas"
            ? "Canvases can’t be restored."
            : entry.unrestorable === null
              ? null
              : REFUSED[entry.unrestorable],
      }));
}

const keyOf = ({ artifactId, deleteId, deletedAt }: Entry): string =>
  `${artifactId} ${deleteId ?? deletedAt}`;

function refusalText(cause: unknown): string {
  const { message } = toHostRpcError(cause, "epic.deletedArtifacts.revive");
  if (message.startsWith(ARTIFACT_REVIVE_RETRYABLE_PREFIX))
    return "Couldn’t restore this artifact right now. Try again.";
  return message.startsWith(ARTIFACT_RESTORE_PRECONDITION_PREFIX)
    ? (PRECONDITIONS[
        message.slice(ARTIFACT_RESTORE_PRECONDITION_PREFIX.length)
      ] ?? FAILED)
    : FAILED;
}

/** Brings a deleted artifact back. `false` when it did not come back. */
async function restore(
  remote: Remote,
  epicId: string,
  { artifactId, deleteId }: Entry,
): Promise<boolean> {
  try {
    const answer = await call(
      remote,
      "epic.deletedArtifacts.revive",
      { epicId, artifactId, deleteId },
      null,
    );
    if (answer.source === "records" && answer.status === "stale") {
      toast({ message: FAILED, tone: "error" });
      return false;
    }
    haptic("success");
    return true;
  } catch (cause) {
    toast({ message: refusalText(cause), tone: "error" });
    return false;
  }
}

/** What was deleted from the task, last deleted first, each restorable. */
export function DeletedArtifacts({
  remote,
  task,
}: {
  remote: Remote;
  task: Task;
}) {
  const go = useNavigator();
  const canEdit = useCanEdit(useStage().computer, task.id);
  const { records } = useTaskArtifacts(remote, task);
  const [rows, setRows] = useState<readonly Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "idle">("loading");
  const [request, setRequest] = useState<{ readonly after: string | null }>({
    after: null,
  });
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let open = true;
    void call(
      remote,
      "epic.deletedArtifacts.list",
      { epicId: task.id, cursor: request.after, limit: PAGE },
      null,
    ).then(
      (page) => {
        if (!open) return;
        const next = entriesOf(page);
        setRows((held) => (request.after === null ? next : [...held, ...next]));
        setCursor(page.nextCursor);
        setState("idle");
      },
      () => {
        if (open) setState("failed");
      },
    );
    return () => {
      open = false;
    };
  }, [remote, request, task.id]);
  const load = (after: string | null): void => {
    setState("loading");
    setRequest({ after });
  };
  // One that is back in the task has left this list, whoever restored it.
  const shown = useMemo(() => {
    const live = new Set(records?.artifacts.map(({ id }) => id));
    return rows.filter(({ artifactId }) => !live.has(artifactId));
  }, [records, rows]);
  async function bring(entry: Entry): Promise<void> {
    const key = keyOf(entry);
    setRestoring((held) => new Set(held).add(key));
    if (await restore(remote, task.id, entry)) return;
    setRestoring((held) => {
      const next = new Set(held);
      next.delete(key);
      return next;
    });
  }

  return (
    <FlatList
      data={shown}
      extraData={restoring}
      keyExtractor={keyOf}
      contentContainerStyle={styles.list}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (state === "idle" && cursor !== null) load(cursor);
      }}
      ListEmptyComponent={
        state === "loading" ? (
          <Loading label="Loading deleted artifacts…" />
        ) : state === "failed" ? (
          <EmptyState
            symbol="trash"
            title="Couldn’t load deleted artifacts."
            action={{ label: "Retry", onPress: () => load(request.after) }}
          />
        ) : (
          <EmptyState symbol="trash" title="No deleted artifacts" />
        )
      }
      ListFooterComponent={
        <>
          {state === "failed" && shown.length > 0 && (
            <Row
              title="Couldn’t load deleted artifacts. Retry"
              onPress={() => load(request.after)}
            />
          )}
          <KeptFiles
            remote={remote}
            task={task}
            canChange={canEdit}
            revision={records?.artifacts.length ?? 0}
          />
        </>
      }
      renderItem={({ item }) => {
        const busy = restoring.has(keyOf(item));
        const time = `Deleted ${versionTime(item.deletedAt)}`;
        return (
          <Row
            title={item.title}
            subtitle={busy ? "Restoring…" : (item.refused ?? time)}
            leading={<KindSymbol kind={item.kind ?? "file"} size={19} />}
            trailing={
              canEdit && item.refused === null && !busy ? (
                <IconButton
                  label="Restore"
                  tone="accent"
                  onPress={() => void bring(item)}
                />
              ) : undefined
            }
            onPress={() =>
              go.push({
                title: item.title,
                render: () => (
                  <Preview
                    remote={remote}
                    task={task}
                    entry={item}
                    onRestore={
                      canEdit && item.refused === null
                        ? () => {
                            void bring(item);
                            go.back();
                          }
                        : null
                    }
                  />
                ),
              })
            }
          />
        );
      }}
    />
  );
}

type Content =
  | { readonly kind: "markdown"; readonly text: string }
  | {
      readonly kind: "page";
      readonly entryPath: string;
      readonly source: ViewerSource;
    }
  | { readonly kind: "none"; readonly why: string };

const NOTHING_SAVED: Content = {
  kind: "none",
  why: "No saved copy is available to preview.",
};

async function readContent(
  remote: Remote,
  epicId: string,
  { artifactId, deleteId, kind, observationId }: Entry,
): Promise<Content> {
  if (kind === "canvas" && deleteId === null)
    return { kind: "none", why: "Canvases can’t be previewed." };
  if (deleteId === null && kind !== "html" && kind !== "file") {
    if (observationId === null) return NOTHING_SAVED;
    const { markdown } = await call(
      remote,
      "epic.artifactVersions.getBlob",
      { epicId, artifactId, observationId },
      null,
    );
    return { kind: "markdown", text: markdown };
  }
  const answer = await call(
    remote,
    "epic.deletedArtifacts.read",
    { epicId, artifactId, deleteId },
    null,
  );
  switch (answer.kind) {
    case "markdown":
      return { kind: "markdown", text: answer.markdown };
    case "html":
      return {
        kind: "page",
        entryPath: answer.version.entryPath,
        source: {
          artifactId,
          treePath: "",
          manifest: answer.version.manifest,
        },
      };
    case "file":
      return { kind: "none", why: "Restore this file to open it." };
    case "unavailable":
      return NOTHING_SAVED;
  }
}

function Preview({
  remote,
  task,
  entry,
  onRestore,
}: {
  remote: Remote;
  task: Task;
  entry: Entry;
  onRestore: (() => void) | null;
}) {
  const [content, setContent] = useState<Content | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let open = true;
    void readContent(remote, task.id, entry).then(
      (next) => {
        if (open) setContent(next);
      },
      () => {
        if (open) setFailed(true);
      },
    );
    return () => {
      open = false;
    };
  }, [attempt, entry, remote, task.id]);
  useBar({
    title: entry.title,
    right: onRestore === null ? [] : [{ label: "Restore", onPress: onRestore }],
  });
  if (failed)
    return (
      <EmptyState
        symbol="doc"
        title="Couldn’t load this preview."
        action={{
          label: "Retry",
          onPress: () => {
            setFailed(false);
            setAttempt((count) => count + 1);
          },
        }}
      />
    );
  if (content === null) return <Loading label="Loading preview…" />;
  switch (content.kind) {
    case "none":
      return <EmptyState symbol="doc" title={content.why} />;
    case "page": {
      const { entryPath, source } = content;
      return (
        <ArtifactViewer
          ref={null}
          remote={remote}
          epicId={task.id}
          source={source}
          scrolls={false}
          turn="screen"
          outside={nowhere}
          view={() => ({
            kind: "html",
            entryPath,
            path: entryPath,
            scale: 1,
            pins: [],
          })}
          onEvent={(event) => {
            if (event.type === "unreachable" || event.type === "missing")
              setContent(NOTHING_SAVED);
          }}
        />
      );
    }
    case "markdown":
      return (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.page}
        >
          <Markdown text={content.text} size="document" />
        </ScrollView>
      );
  }
}

const nowhere = (): null => null;

const styles = StyleSheet.create({
  list: { paddingBottom: 32 },
  page: { padding: 20, paddingBottom: 48 },
});
