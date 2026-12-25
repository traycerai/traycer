import "./format-range";
import { artifactLinkPathRootAgnostic } from "@traycer/protocol/common/artifact-path";
import type {
  FactoryWorkItemKind,
  WorkItemReport,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import {
  historyShownNote,
  workItemNow,
  workItemTimeline,
  type TimelineActor,
  type TimelineStep,
} from "@/lib/factory-dashboard/factory-work-history";
import { producerFallback } from "@/lib/factory-dashboard/factory-work-items";
import { workRefView } from "@/lib/factory-dashboard/factory-work-refs";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import {
  AppText,
  EmptyState,
  PrimaryButton,
  SkeletonRows,
  toast,
} from "../../parts";
import { artifactAtPath, openArtifact } from "../../resources/artifacts/open";
import { useBar } from "../../shell/bar";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import { openHostLink } from "../../tools/browser/open";
import { useAgentStatuses } from "./agent-statuses";
import { useAgentName, useWorkItem, type Answer } from "./reads";
import {
  TaskScopeProvider,
  useHoldsChat,
  useOpenChat,
  usePullToRefresh,
  useTaskScope,
} from "./scope";

type History = Answer<"host.work.items.read">;

/** One work item: what happened to it, oldest first, and the ways out of it. */
export function WorkItemScreen({
  computer,
  task,
  itemId,
  title,
}: {
  computer: ComputerClient;
  task: TaskRef;
  itemId: string;
  title: string;
}) {
  return (
    <TaskScopeProvider computer={computer} task={task}>
      <WorkItem itemId={itemId} title={title} />
    </TaskScopeProvider>
  );
}

function WorkItem({ itemId, title }: { itemId: string; title: string }) {
  useBar({ title: "History" });
  const { data, error, loading, refresh } = useWorkItem(itemId);
  const pull = usePullToRefresh();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl {...pull} />}
    >
      <AppText kind="headline" accessibilityRole="header" selectable>
        {data?.item.title ?? title}
      </AppText>
      {data !== null ? (
        <HistoryBody data={data} />
      ) : error !== null && !loading ? (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="This item's history did not load."
          action={{ label: "Try again", onPress: () => void refresh() }}
        />
      ) : (
        <SkeletonRows count={4} />
      )}
    </ScrollView>
  );
}

function HistoryBody({ data }: { data: History }) {
  const { item, history, historyTotal, reports } = data;
  const steps = useMemo(() => workItemTimeline(data), [data]);
  const note = historyShownNote(history.length, historyTotal);
  const now = workItemNow(item);
  return (
    <>
      {item.purpose !== null && (
        <AppText kind="subhead" tone="muted" selectable>
          {item.purpose}
        </AppText>
      )}
      {note !== null && (
        <AppText kind="caption" tone="muted">
          {note}
        </AppText>
      )}
      <View accessibilityLabel="History, oldest first">
        {steps.map((step, index) => (
          <Step
            key={step.key}
            step={step}
            last={now === null && index === steps.length - 1}
          />
        ))}
        {now !== null && <NowStep item={item} now={now} />}
      </View>
      <View style={styles.actions}>
        <OpenResult item={item} />
        <OpenReport reports={reports ?? []} />
      </View>
    </>
  );
}

/** A time, a dot on the line down the history, and what happened. */
function TimelineRow({
  time,
  dot,
  last,
  children,
}: {
  time: string;
  dot: "change" | "defect" | "now";
  last: boolean;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        <View
          style={[
            styles.dot,
            dot === "now"
              ? { borderWidth: 2, borderColor: colors.muted }
              : {
                  backgroundColor:
                    dot === "defect" ? colors.notice : colors.muted,
                },
          ]}
        />
        {!last && (
          <View style={[styles.line, { backgroundColor: colors.border }]} />
        )}
      </View>
      <View style={[styles.told, last && styles.toldLast]}>
        <AppText kind="caption" tone="muted">
          {time}
        </AppText>
        {children}
      </View>
    </View>
  );
}

function Step({ step, last }: { step: TimelineStep; last: boolean }) {
  const { colors } = useAppearance();
  return (
    <TimelineRow
      time={step.when}
      dot={step.defect ? "defect" : "change"}
      last={last}
    >
      <AppText kind="subhead" weight={step.defect ? "600" : "400"}>
        {step.lead}
        {step.actor !== null && <ByActor actor={step.actor} />}
        {step.tail}
      </AppText>
      {step.reason !== null && (
        <View style={[styles.reason, { backgroundColor: colors.fill }]}>
          <AppText kind="subhead" selectable>
            {step.reason}
          </AppText>
        </View>
      )}
    </TimelineRow>
  );
}

function ByActor({ actor }: { actor: TimelineActor }) {
  const { task } = useTaskScope();
  const { epicId, agentId, fallback } = actor;
  const name = useAgentName(epicId, agentId);
  const held = useHoldsChat(epicId === task.id ? agentId : null);
  const openChat = useOpenChat();
  return (
    <>
      {" by "}
      {held && agentId !== null ? (
        <AppText
          kind="subhead"
          tone="accent"
          accessibilityRole="link"
          onPress={() => openChat(agentId, null)}
        >
          {name ?? fallback}
        </AppText>
      ) : (
        (name ?? fallback)
      )}
    </>
  );
}

/** Where the item stands, and whether its agent is at work on it. */
function NowStep({ item, now }: { item: WorkItemSummary; now: string }) {
  const { task } = useTaskScope();
  const { epicId, agentId } = item.producer;
  const agents = useMemo(
    () => (agentId === null || epicId !== task.id ? [] : [agentId]),
    [agentId, epicId, task.id],
  );
  const statuses = useAgentStatuses(agents);
  const name = useAgentName(epicId, agentId) ?? producerFallback(item, task.id);
  // One that is not seen working may be on a computer this app cannot reach.
  const working = agentId !== null && statuses.get(agentId)?.working === true;
  return (
    <TimelineRow time="Now" dot="now" last>
      <AppText kind="subhead">
        {now}
        {working &&
          ` ${name} ${item.status === "revising" ? "is working on it." : "is working."}`}
      </AppText>
    </TimelineRow>
  );
}

const OPEN_RESULT: Readonly<Record<FactoryWorkItemKind, string>> = {
  pull_request: "Open pull request",
  review: "Open review",
  artifact: "Open artifact",
  answer: "Open answer",
  other: "Open result",
};

function OpenResult({ item }: { item: WorkItemSummary }) {
  const { computer, remote, task } = useTaskScope();
  const navigator = useNavigator();
  const openChat = useOpenChat();
  const [opening, setOpening] = useState(false);
  const { result } = item;
  const { agentId } = item.producer;
  const holdsChat = useHoldsChat(agentId);
  if (result === null) return null;
  const label = OPEN_RESULT[item.kind];
  const { href } = workRefView(result);
  if (href !== null)
    return (
      <Action
        label={label}
        busy={false}
        onPress={() =>
          openHostLink(navigator, {
            computer,
            hostId: remote.hostId,
            taskId: task.id,
            url: href,
          })
        }
      />
    );
  if (
    result.type === "artifact" &&
    artifactLinkPathRootAgnostic(result.path, task.id) !== null
  )
    return (
      <Action
        label={label}
        busy={opening}
        onPress={() => {
          setOpening(true);
          artifactAtPath(remote, result.path)
            .then((found) => {
              if (found === null)
                toast({
                  tone: "error",
                  message: "This artifact is no longer in the task.",
                });
              else
                openArtifact(navigator, task, {
                  artifactId: found.artifactId,
                  threadId: null,
                });
            })
            .catch(() =>
              toast({ tone: "error", message: "Couldn't open the artifact." }),
            )
            .finally(() => setOpening(false));
        }}
      />
    );
  if (result.type !== "message" || agentId === null || !holdsChat) return null;
  return (
    <Action
      label={`${label} in chat`}
      busy={false}
      onPress={() =>
        openChat(agentId, { kind: "message", messageId: result.messageId })
      }
    />
  );
}

function OpenReport({ reports }: { reports: readonly WorkItemReport[] }) {
  const { task } = useTaskScope();
  const navigator = useNavigator();
  const openChat = useOpenChat();
  const reporter = reports.findLast(
    (report) => report.state !== "dismissed",
  )?.reporter;
  const { epicId, agentId } = reporter ?? { epicId: null, agentId: null };
  const here = epicId === task.id;
  const holdsChat = useHoldsChat(here ? agentId : null);
  // A reporter the viewer may not know of comes blank.
  if (!epicId || !agentId || (here && !holdsChat)) return null;
  return (
    <Action
      label="Open the report in chat"
      busy={false}
      onPress={() =>
        here
          ? openChat(agentId, null)
          : navigator.openChatId({ id: epicId, title: "" }, agentId, null)
      }
    />
  );
}

function Action({
  label,
  busy,
  onPress,
}: {
  label: string;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <PrimaryButton
      kind="secondary"
      label={label}
      busy={busy}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, paddingBottom: 40, gap: 14 },
  actions: { gap: 10, paddingTop: 6 },
  step: { flexDirection: "row", gap: 12 },
  rail: { width: 8, alignItems: "center", paddingTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  line: { flex: 1, width: 1, marginTop: 4 },
  told: { flex: 1, gap: 4, paddingBottom: 18 },
  toldLast: { paddingBottom: 0 },
  reason: {
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
