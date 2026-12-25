import type {
  ArtifactVersionObservationEntry,
  ArtifactVersionProvenance,
  ArtifactVersionsRestoreResponse,
} from "@traycer/protocol/host/epic/artifact-versions";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type ReactElement,
} from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import { call, type Remote } from "../../../live/directory/rpc";
import { Loading } from "../../appearance";
import { Markdown } from "../../chat/Markdown";
import { AppText, EmptyState, Row, Segmented, toast } from "../../parts";
import { useBar } from "../../shell/bar";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import { Confirm } from "../../task/sheets";
import { Refusal } from "../../task/writes";
import { usePeople, useViewerId } from "../comments/people";
import { DiffList } from "../diff/DiffRows";
import { parsePatch } from "../diff/lines";
import { useFind } from "../files/FindBar";
import { useLoad } from "../files/load";
import { versionTime } from "./versions";

const PAGE = 200;

const UNAVAILABLE: Readonly<
  Record<
    Extract<ArtifactVersionsRestoreResponse, { kind: "unavailable" }>["reason"],
    string
  >
> = {
  storage_full: "The host has no room to create the new version.",
  journal_cap: "The host’s recovery journal is full.",
  target_not_found: "This version is no longer in history.",
  missing_blob: "The saved body for this version is missing.",
  artifact_not_live: "This artifact is no longer live.",
  kind_mismatch: "This version belongs to a different artifact kind.",
  body_unavailable: "The artifact body is currently unavailable.",
  missing_images: "Some referenced images are missing.",
};

const SOURCES: Readonly<
  Record<Exclude<ArtifactVersionProvenance["kind"], "user_session">, string>
> = {
  agent: "Agent edit",
  multiple_agents: "Several agents",
  external: "External edit",
  system: "System capture",
  remote_merge: "Remote merge",
  restore: "Restored version",
  revive: "Restored artifact",
  delete: "Deleted",
  clobber: "Recovered overwrite",
};

const RESTORED: Readonly<
  Record<
    Extract<ArtifactVersionsRestoreResponse, { kind: "outcome" }>["status"],
    string
  >
> = {
  clean: "Restored as a new version.",
  renormalized:
    "Restored. Content was re-normalized by a newer editor version — formatting may differ slightly.",
  degraded: "Restored as a new version with missing image content.",
};

interface Target {
  readonly remote: Remote;
  readonly task: TaskRef;
  readonly artifactId: string;
  readonly canEdit: boolean;
}

export function canListVersions(remote: Remote): boolean {
  return remote.unaryVersion("epic.artifactVersions.list") !== null;
}

/** The saved versions of a document, each readable and restorable. */
export function openMarkdownVersions(
  go: Pick<Navigator, "present">,
  target: Target,
): void {
  go.present({
    title: "Version history",
    detents: "half",
    render: () => <Versions {...target} />,
  });
}

function agentName(agent: { readonly chatTitle: string | null }): string {
  return agent.chatTitle?.trim() || "Untitled agent";
}

/** Which agents made a version, when it was them. */
function agentsOf(provenance: ArtifactVersionProvenance): string | null {
  switch (provenance.kind) {
    case "agent":
      return agentName(provenance);
    case "multiple_agents":
      return provenance.agents.map(agentName).join(", ") || null;
    default:
      return null;
  }
}

function useSourceName(
  taskId: string,
): (provenance: ArtifactVersionProvenance) => string {
  const viewer = useViewerId();
  const person = usePeople(taskId);
  return (provenance) => {
    if (provenance.kind !== "user_session") return SOURCES[provenance.kind];
    if (provenance.userId === viewer) return "Your edit";
    const { name } = person({
      userId: provenance.userId,
      fallbackHandle: "User",
    });
    return name === "User" ? "User edit" : `${name}’s edit`;
  };
}

function Versions(target: Target) {
  const { remote, task, artifactId } = target;
  const go = useNavigator();
  const sourceName = useSourceName(task.id);
  const [rows, setRows] = useState<readonly ArtifactVersionObservationEntry[]>(
    [],
  );
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "idle">("loading");
  const [request, setRequest] = useState<{ readonly after: string | null }>({
    after: null,
  });
  useEffect(() => {
    let open = true;
    void call(
      remote,
      "epic.artifactVersions.list",
      { epicId: task.id, artifactId, cursor: request.after, limit: PAGE },
      null,
    ).then(
      (page) => {
        if (!open) return;
        setRows((held) =>
          request.after === null ? page.entries : [...held, ...page.entries],
        );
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
  }, [artifactId, remote, request, task.id]);
  const load = (after: string | null): void => {
    setState("loading");
    setRequest({ after });
  };
  if (rows.length === 0) {
    if (state === "loading") return <Loading label="Loading history…" />;
    return state === "failed" ? (
      <EmptyState
        symbol="clock.arrow.circlepath"
        title="Couldn’t load version history."
        action={{ label: "Retry", onPress: () => load(request.after) }}
      />
    ) : (
      <EmptyState
        symbol="clock.arrow.circlepath"
        title="No versions captured yet."
      />
    );
  }
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.observationId}
      contentContainerStyle={styles.list}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (state === "idle" && cursor !== null) load(cursor);
      }}
      ListFooterComponent={
        state === "failed" ? (
          <Row
            title="Couldn’t load version history. Retry"
            onPress={() => load(request.after)}
          />
        ) : undefined
      }
      renderItem={({ item, index }) => {
        const time = versionTime(item.capturedAt);
        const details = [
          time,
          agentsOf(item.provenance),
          index === 0 ? "Latest" : null,
          item.degraded ? "Body only — images missing" : null,
        ];
        return (
          <Row
            title={sourceName(item.provenance)}
            subtitle={details.filter((detail) => detail !== null).join(" · ")}
            trailing="chevron"
            disabled={!item.available}
            onPress={() =>
              go.push({
                title: time,
                render: () => (
                  <Version
                    {...target}
                    version={item}
                    comparison={comparisonOf(rows, item)}
                    latest={index === 0}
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

type Comparison =
  | { readonly kind: "parent"; readonly observationId: string }
  | { readonly kind: "initial" | "parent_unavailable" };

/** What a version is compared with: the one it was made from. */
function comparisonOf(
  entries: readonly ArtifactVersionObservationEntry[],
  { parentContentHash }: ArtifactVersionObservationEntry,
): Comparison {
  if (parentContentHash === null) return { kind: "initial" };
  const parent = entries.find(
    (entry) => entry.available && entry.contentHash === parentContentHash,
  );
  return parent === undefined
    ? { kind: "parent_unavailable" }
    : { kind: "parent", observationId: parent.observationId };
}

const PARTS = [
  { value: "document", label: "Document" },
  { value: "changes", label: "Changes" },
] as const;
type Part = (typeof PARTS)[number]["value"];

function Version({
  remote,
  task,
  artifactId,
  canEdit,
  version,
  comparison,
  latest,
}: Target & {
  readonly version: ArtifactVersionObservationEntry;
  readonly comparison: Comparison;
  readonly latest: boolean;
}) {
  const go = useNavigator();
  const { observationId } = version;
  const place = { epicId: task.id, artifactId };
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const [part, setPart] = useState<Part>("document");
  const read = useEffectEvent(() =>
    call(
      remote,
      "epic.artifactVersions.getBlob",
      { ...place, observationId },
      null,
    ),
  );
  useEffect(() => {
    let open = true;
    void read().then(
      ({ markdown }) => {
        if (open) setText(markdown);
      },
      () => {
        if (open) setFailed(true);
      },
    );
    return () => {
      open = false;
    };
  }, [attempt]);

  async function restore(): Promise<void> {
    setChecking(true);
    try {
      const check = await call(
        remote,
        "epic.artifactVersions.restore",
        { ...place, targetObservationId: observationId, mode: "preflight" },
        null,
      );
      if (check.kind !== "preflight") {
        toast({
          message:
            check.kind === "unavailable"
              ? UNAVAILABLE[check.reason]
              : "Couldn’t check the current artifact. Try again.",
          tone: "error",
        });
        return;
      }
      const { imagesMissing, threadCount, currentHash } = check;
      const missing = imagesMissing.length;
      go.present({
        title: "Restore this version?",
        bare: true,
        detents: "fit",
        render: () => (
          <Confirm
            title="Restore this version?"
            body={[
              "It becomes a new version at the top of history. Nothing is deleted.",
              ...(threadCount === 0
                ? []
                : [
                    `${threadCount} anchored ${threadCount === 1 ? "comment" : "comments"}: comments keep their text but may lose their place.`,
                  ]),
              ...(missing === 0
                ? []
                : [
                    `${missing} image ${missing === 1 ? "pin" : "pins"} missing. You can restore the body only, or cancel.`,
                  ]),
            ].join("\n\n")}
            action={
              missing > 0 ? "Restore body only" : "Restore as new version"
            }
            destructive={false}
            refused={null}
            failure="Couldn’t restore this version."
            run={async () => {
              const outcome = await call(
                remote,
                "epic.artifactVersions.restore",
                {
                  ...place,
                  targetObservationId: observationId,
                  mode: "execute",
                  expectedCurrentHash: currentHash,
                  bodyOnly: missing > 0,
                },
                null,
              );
              if (outcome.kind === "unavailable")
                throw new Refusal(UNAVAILABLE[outcome.reason]);
              if (outcome.kind !== "outcome")
                throw new Refusal(
                  "The artifact changed since you looked. Close this, then restore again.",
                );
              toast({ message: RESTORED[outcome.status] });
            }}
          />
        ),
      });
    } catch {
      toast({
        message: "Couldn’t check the current artifact. Try again.",
        tone: "error",
      });
    } finally {
      setChecking(false);
    }
  }

  useBar({
    title: versionTime(version.capturedAt),
    right:
      canEdit &&
      !latest &&
      remote.unaryVersion("epic.artifactVersions.restore") !== null
        ? [
            {
              label: "Restore",
              disabled: checking || text === null,
              onPress: () => void restore(),
            },
          ]
        : [],
  });
  if (failed)
    return (
      <EmptyState
        symbol="doc"
        title="Couldn’t load this version."
        action={{
          label: "Retry",
          onPress: () => {
            setFailed(false);
            setAttempt((count) => count + 1);
          },
        }}
      />
    );
  if (text === null) return <Loading label="Loading version…" />;
  const parts = (
    <Segmented
      label="Show"
      options={PARTS}
      value={part}
      onChange={setPart}
      style={styles.parts}
    />
  );
  if (part === "changes")
    return (
      <Changes
        remote={remote}
        place={place}
        text={text}
        comparison={comparison}
        header={parts}
      />
    );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      {parts}
      {version.degraded && (
        <AppText kind="footnote" tone="notice" style={styles.note}>
          Body only — images missing
        </AppText>
      )}
      <Markdown text={text} size="document" />
    </ScrollView>
  );
}

const PATCH_NAME = "artifact.md";
const NOTHING_TO_FIND: readonly string[] = [];

/** What a version changed in the one it was made from. */
function Changes({
  remote,
  place,
  text,
  comparison,
  header,
}: {
  remote: Remote;
  place: { readonly epicId: string; readonly artifactId: string };
  text: string;
  comparison: Comparison;
  header: ReactElement;
}) {
  const parentId = comparison.kind === "parent" ? comparison.observationId : "";
  const { result, reload } = useLoad<string>({
    remote,
    subject: parentId,
    revision: 0,
    recent: null,
    load: async (source) => {
      if (source === null || parentId === "") return "";
      const { markdown } = await call(
        source,
        "epic.artifactVersions.getBlob",
        { ...place, observationId: parentId },
        source.signal,
      );
      return markdown;
    },
  });
  const before = result.status === "ready" ? result.data : null;
  const lines = useMemo(
    () =>
      before === null || before === text
        ? []
        : parsePatch(
            buildSnapshotUnifiedPatch({
              filePath: PATCH_NAME,
              beforeContent: before,
              afterContent: text,
              ignoreWhitespace: false,
            }),
          ),
    [before, text],
  );
  const find = useFind(NOTHING_TO_FIND);
  const said =
    comparison.kind === "parent_unavailable"
      ? "The version this was made from isn’t in the loaded history."
      : result.status === "loading"
        ? "Loading comparison…"
        : before === text
          ? "The text is the same. This version changed the title, status or kind."
          : null;
  if (said !== null || result.status === "error")
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.page}
      >
        {header}
        {said === null ? (
          <EmptyState
            symbol="doc"
            title="Couldn’t load this version."
            action={{ label: "Retry", onPress: reload }}
          />
        ) : (
          <AppText kind="subhead" tone="muted">
            {said}
          </AppText>
        )}
      </ScrollView>
    );
  return (
    <DiffList
      rows={lines}
      path={PATCH_NAME}
      find={find}
      header={<View style={styles.over}>{header}</View>}
      onOpenGap={null}
      onLine={null}
      onRefresh={null}
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 32 },
  page: { padding: 20, paddingBottom: 48 },
  note: { paddingBottom: 12 },
  parts: { marginBottom: 20 },
  over: { paddingHorizontal: 20, paddingTop: 20 },
});
