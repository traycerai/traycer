import {
  KEPT_FILE_PREVIEW_MAX_BYTES,
  type KeptFileEntry,
  type KeptFileRefusal,
  type KeptFilesListResponse,
} from "@traycer/protocol/host/epic/kept-files";
import { getBasename } from "@/lib/path/cross-platform-path";
import { useMemo, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { call } from "../../../live/directory/rpc";
import { common } from "../../appearance";
import {
  AppText,
  EmptyState,
  Group,
  IconButton,
  MenuButton,
  Row,
  SkeletonRows,
  toast,
} from "../../parts";
import { useBar, type MenuItem } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import type { Live, Source } from "../read";
import { CodeView, displayText, useHighlight } from "./CodeView";
import type { Match } from "./find";
import { useLoad } from "./load";
import { useFileWrap } from "./preferences";
import { copyText, shareText } from "./share";

const PAGE = 50;
const PREVIEW_LIMIT = `${KEPT_FILE_PREVIEW_MAX_BYTES / (1024 * 1024)} MB`;

type Kept = Extract<KeptFileEntry, { status: "kept" | "kept-with-conflict" }>;
type Page = Extract<KeptFilesListResponse, { state: "listed" }>;

const noMatches: ReadonlyMap<number, readonly Match[]> = new Map();
const shownPath = (path: string) => path.split("/").join(" / ");

function reasonText({ size, reason }: Kept): string {
  if (size === null) return "Nothing was kept: the file stayed where it was";
  switch (reason) {
    case "parent-deleted":
      return "Kept after its folder was deleted";
    case "replaced-during-move":
      return "Kept because it changed while its folder was deleted";
    case "interrupted":
      return "Kept when deleting its folder was interrupted";
  }
}

const REFUSED = {
  restore: "Couldn't restore this file.",
  remove: "Couldn't remove this file.",
  open: "Couldn't open this copy.",
} as const;

function refusalText(
  reason: KeptFileRefusal,
  action: keyof typeof REFUSED,
): string {
  switch (reason) {
    case "stale":
      return "This file changed. Refresh and try again.";
    case "gone":
      return "This file is no longer kept.";
    case "no-content":
      return "Nothing was kept for this file.";
    case "unresolved":
      return "This file is still being kept. Try again shortly.";
    case "cross-device":
      return "Couldn't restore: the kept copy is on a different disk from the task's folder.";
    case "name-unavailable":
      return "Couldn't restore: no free name for this file.";
    case "platform":
    case "not-held":
    case "refused":
      return REFUSED[action];
  }
}

/**
 * Files the computer kept when a folder deletion reached them, as a group for
 * the end of another list. Draws nothing while there are none.
 */
export function KeptFiles({
  remote,
  task,
  canChange,
  revision,
}: Source & {
  /** The person can edit the task. */
  canChange: boolean;
  /** Changes when something in the task is deleted, which is what keeps files. */
  revision: number | string;
}) {
  if (remote === null || remote.unaryVersion("epic.keptFiles.list") === null)
    return null;
  return (
    <Listed
      remote={remote}
      epicId={task.id}
      canChange={canChange}
      revision={revision}
    />
  );
}

function Listed({
  remote,
  epicId,
  canChange,
  revision,
}: {
  remote: Live;
  epicId: string;
  canChange: boolean;
  revision: number | string;
}) {
  const navigator = useNavigator();
  const { result, reload } = useLoad<KeptFilesListResponse>({
    remote,
    subject: epicId,
    revision,
    recent: null,
    load: (source) =>
      call(
        source ?? remote,
        "epic.keptFiles.list",
        { epicId, cursor: null, limit: PAGE },
        source?.signal ?? null,
      ),
  });
  const first = result.status === "ready" ? result.data : null;
  /** Pages after `first`. They belong to the read they continue. */
  const [later, setLater] = useState<{
    after: KeptFilesListResponse | null;
    pages: readonly Page[];
  }>({ after: null, pages: [] });
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const pages = [
    ...(first?.state === "listed" ? [first] : []),
    ...(later.after === first ? later.pages : []),
  ];
  const entries = pages.flatMap((page) => page.entries);
  const incomplete = pages.some((page) => page.incomplete !== null);
  const nextCursor = pages.at(-1)?.nextCursor ?? null;
  const failed = result.status === "error";
  const notHeld = first?.state === "unavailable" && first.reason === "not-held";

  async function more(cursor: string) {
    setLoading(true);
    try {
      const page = await call(
        remote,
        "epic.keptFiles.list",
        { epicId, cursor, limit: PAGE },
        null,
      );
      if (page.state !== "listed") throw new Error();
      setLater((held) => ({
        after: first,
        pages: held.after === first ? [...held.pages, page] : [page],
      }));
    } catch {
      toast({ message: "Couldn't load kept files.", tone: "error" });
    } finally {
      setLoading(false);
    }
  }
  async function restore({ keptId }: Kept) {
    setRestoring(keptId);
    try {
      const answer = await call(
        remote,
        "epic.keptFiles.restore",
        { epicId, keptId },
        null,
      );
      if (answer.status === "restored") {
        toast({
          message: `Restored to ${shownPath(answer.path)}`,
          tone: "success",
        });
        reload();
      } else
        toast({
          message: refusalText(answer.reason, "restore"),
          tone: "error",
        });
    } catch {
      toast({ message: REFUSED.restore, tone: "error" });
    } finally {
      setRestoring(null);
    }
  }
  async function remove({ keptId }: Kept) {
    try {
      const answer = await call(
        remote,
        "epic.keptFiles.remove",
        { epicId, keptId },
        null,
      );
      if (answer.status === "removed") reload();
      else
        toast({ message: refusalText(answer.reason, "remove"), tone: "error" });
    } catch {
      toast({ message: REFUSED.remove, tone: "error" });
    }
  }
  function open(entry: Kept) {
    navigator.push({
      title: getBasename(entry.path),
      render: () => <Copy remote={remote} epicId={epicId} entry={entry} />,
    });
  }
  function menu(entry: Kept): readonly MenuItem[] {
    if (entry.size === null)
      return [
        {
          title: "Dismiss",
          symbol: "xmark",
          disabled: !canChange,
          onPress: () => void remove(entry),
        },
      ];
    return [
      { title: "Open Copy", symbol: "doc", onPress: () => open(entry) },
      {
        title: "Restore",
        symbol: "arrow.uturn.backward",
        disabled: !canChange || restoring !== null,
        onPress: () => void restore(entry),
      },
      {
        title: "Remove for Good…",
        symbol: "trash",
        destructive: true,
        disabled: !canChange,
        onPress: () =>
          Alert.alert(
            "Remove this kept file?",
            `The kept copy of ${shownPath(entry.path)} will be permanently removed.`,
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Remove for good",
                style: "destructive",
                onPress: () => void remove(entry),
              },
            ],
          ),
      },
    ];
  }

  if (entries.length === 0 && !incomplete && !failed && !notHeld) return null;
  return (
    <Group
      title="Kept files"
      footer="Files that may have changed when their parent was deleted. They stay until you remove them."
    >
      {(failed || notHeld) && (
        <Row
          key="failed"
          title={
            notHeld
              ? "Kept files can't be checked right now."
              : "Couldn't load kept files."
          }
          tone="error"
          value="Retry"
          onPress={reload}
        />
      )}
      {incomplete && (
        <Row
          key="incomplete"
          title="This list may be missing files that changed while it loaded."
          tone="muted"
          value="Refresh"
          onPress={reload}
        />
      )}
      {entries.map((entry) =>
        entry.status === "unresolved" ? (
          <Row key={entry.keptId} title="Still being kept…" tone="muted" />
        ) : (
          <Row
            key={entry.keptId}
            symbol="doc"
            title={shownPath(entry.path)}
            subtitle={reasonText(entry)}
            onPress={entry.size === null ? undefined : () => open(entry)}
            trailing={
              restoring === entry.keptId ? (
                <ActivityIndicator />
              ) : (
                <MenuButton items={menu(entry)}>
                  <IconButton
                    symbol="ellipsis"
                    label={`Options for ${getBasename(entry.path)}`}
                    onPress={null}
                  />
                </MenuButton>
              )
            }
          />
        ),
      )}
      {nextCursor !== null && (
        <Row
          key="more"
          title="Load more"
          tone="accent"
          disabled={loading}
          onPress={() => void more(nextCursor)}
        />
      )}
    </Group>
  );
}

/** The kept copy itself, to read or share. */
function Copy({
  remote,
  epicId,
  entry,
}: {
  remote: Live;
  epicId: string;
  entry: Kept;
}) {
  const [wrap] = useFileWrap();
  const { result, reload } = useLoad({
    remote,
    subject: entry.keptId,
    revision: 0,
    recent: null,
    load: (source) =>
      call(
        source ?? remote,
        "epic.keptFiles.read",
        { epicId, keptId: entry.keptId },
        source?.signal ?? null,
      ),
  });
  const answer = result.status === "ready" ? result.data : null;
  const text = answer?.kind === "text" ? answer.text : null;
  const cut = answer?.kind === "text" && answer.truncated;
  const lines = useMemo(
    () =>
      text === null
        ? []
        : text.replaceAll("\r\n", "\n").split("\n").map(displayText),
    [text],
  );
  const highlighted = useHighlight(text, entry.path);
  const name = getBasename(entry.path);
  useBar({
    title: name,
    right: [
      {
        label: "File options",
        symbol: "ellipsis",
        menu: [
          {
            title: "Copy Contents",
            symbol: "doc.on.clipboard",
            disabled: text === null,
            onPress: () => {
              if (text !== null)
                void copyText(text, cut ? "Copied the loaded part" : "Copied");
            },
          },
          {
            title: "Share or Save…",
            symbol: "square.and.arrow.up",
            disabled: text === null || cut,
            onPress: () => {
              if (text !== null) void shareText(name, text);
            },
          },
        ],
      },
    ],
  });
  if (result.status === "loading") return <SkeletonRows count={12} />;
  if (result.status === "error" || result.data.kind === "unavailable")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title={REFUSED.open}
        detail={
          result.status === "ready" && result.data.kind === "unavailable"
            ? refusalText(result.data.reason, "open")
            : undefined
        }
        action={{ label: "Retry", onPress: reload }}
      />
    );
  if (text === null)
    return <EmptyState symbol="doc" title="This file can't be previewed." />;
  return (
    <View style={common.fill}>
      {cut && (
        <AppText kind="footnote" tone="notice" style={styles.banner}>
          Showing the start of this file: the first {PREVIEW_LIMIT}.
        </AppText>
      )}
      <CodeView
        lines={lines}
        highlighted={highlighted}
        wrap={wrap}
        matches={noMatches}
        current={null}
        focus={null}
        header={null}
        onRefresh={reload}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { paddingHorizontal: 16, paddingVertical: 8 },
});
