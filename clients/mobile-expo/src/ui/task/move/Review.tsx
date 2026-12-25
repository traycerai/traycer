import type { TaskMoveRefusalCode } from "@traycer/protocol/host/epic/task-move-cloud";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  formatRelativeTimestamp,
  useSampledNowWhen,
} from "@/lib/relative-time";
import {
  taskMoveRefusalSentence,
  type MoveChoices,
  type MoveOverview,
  type OfflineChoiceItem,
  type TargetOption,
} from "@/lib/task-move/task-move-overview";
import { requestTimeLeftLabel } from "@/lib/task-move/task-move-progress";
import { useAppearance } from "../../appearance";
import { haptic, AppText, PrimaryButton } from "../../shell/controls";
import { MenuButton } from "../../shell/menu";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { toast } from "../../shell/toast";
import { useTaskLive } from "../live";
import { failureText } from "../writes";
import { changeMove, moveIn } from "./calls";
import { MoveDetails } from "./Details";
import { Moving } from "./Moving";
import { Busy, Line, Lines, MovePage, Note } from "./parts";
import { useSurroundings } from "./progress";
import type { Review } from "./reads";
import { keepSetup } from "./setup-state";
import { useReview, type ReviewView } from "./use-review";

const NOT_STARTED = "The move didn't start. Check it, then press Move again.";

/** What the person asked to take the task over is shown besides the review. */
export interface Asked {
  /** The team that owns the task now, or null while its name is unknown. */
  readonly fromTeam: string | null;
  readonly by: string | null;
  readonly expiresAt: number | null;
  readonly declining: boolean;
  readonly decline: () => void;
  /** Whether the refusal ends the request, which its own screen then says. */
  readonly refused: (code: TaskMoveRefusalCode) => boolean;
}

function headingOf(
  title: string,
  destination: Review["destination"],
  asked: Asked | null,
  direction: ReviewView["direction"],
  now: number,
): { readonly title: string; readonly body: string } {
  if (asked !== null) {
    const facts = [
      asked.by === null ? null : `Asked by ${asked.by}`,
      requestTimeLeftLabel(asked.expiresAt, now),
    ].filter((part) => part !== null);
    const owning = `You’ll own and pay for this task; ${asked.fromTeam ?? "the team"} loses access.`;
    return {
      title: `Take over “${title}”?`,
      body: facts.length > 0 ? `${facts.join(" · ")}. ${owning}` : owning,
    };
  }
  const where =
    direction === "team-to-team" ? "their computers" : "your computer";
  return {
    title: `Move “${title}” to ${destination.name}?`,
    body: `${destination.name} will own and pay for this task. Local folders stay on ${where}.`,
  };
}

/** The one-screen review of a move, which then follows it once it starts. */
export function MoveReview({
  review,
  asked,
}: {
  review: Review;
  asked: Asked | null;
}) {
  const { computer, task, destination, moveId, choices } = review;
  const go = useNavigator();
  const view = useReview(review);
  const { overview, current } = view;
  const { live } = useTaskLive(computer, task.id);
  const move = moveIn(current);
  const started =
    move !== null && move.moveId === moveId && move.state !== "requested"
      ? move
      : null;
  const surroundings = useSurroundings(computer, task.id, live, started);
  const now = useSampledNowWhen(asked !== null && asked.expiresAt !== null);
  const [starting, setStarting] = useState(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const ended =
    started !== null &&
    (started.state === "done" || started.state === "cancelled");
  useEffect(() => {
    if (ended) go.dismissAll();
  }, [ended, go]);

  function choose(change: (held: MoveChoices) => MoveChoices) {
    choices.set(change(choices.get()));
  }
  async function start(plan: NonNullable<MoveOverview["plan"]>) {
    setStarting(true);
    if (overview !== null) keepSetup(review, overview);
    try {
      const answer = await changeMove(computer, {
        op: "start",
        body: { taskId: task.id, moveId, plan },
      });
      if (answer.kind === "refused") {
        if (shown.current && asked?.refused(answer.code)) return;
        haptic("error");
        const { code } = answer;
        if (code === "CHAT_NOT_MOVABLE" || code === "UNKNOWN")
          view.checkAgain();
        if (code === "CHAT_NOT_MOVABLE") return;
        toast({
          message:
            code === "UNKNOWN"
              ? NOT_STARTED
              : taskMoveRefusalSentence(code, destination.name),
        });
        return;
      }
      if (answer.move?.state === "requested") {
        toast({ message: NOT_STARTED });
        return;
      }
      haptic("success");
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn't start the move. Try again."),
      });
    } finally {
      setStarting(false);
    }
  }

  if (ended) return null;
  if (started !== null && surroundings !== null)
    return (
      <Moving
        computer={computer}
        task={task}
        move={started}
        surroundings={surroundings}
        hide={() => go.dismissAll()}
      />
    );
  const heading = headingOf(
    task.title,
    destination,
    asked,
    view.direction,
    now,
  );
  const busy = starting || asked?.declining === true;
  const plan = overview?.plan ?? null;
  const left = overview?.choicesLeft ?? 0;
  const note =
    left > 0
      ? `${left} ${left === 1 ? "choice" : "choices"} left`
      : asked === null && overview?.setup.hasGaps
        ? "Configure missing items anytime after moving."
        : null;
  return (
    <MovePage
      title={heading.title}
      body={heading.body}
      buttons={
        <>
          {note !== null && (
            <AppText
              kind="footnote"
              tone="muted"
              accessibilityLiveRegion="polite"
              style={styles.center}
            >
              {note}
            </AppText>
          )}
          <PrimaryButton
            label={
              asked === null
                ? (overview?.moveLabel ?? `Move to ${destination.name}`)
                : "Accept and move"
            }
            busy={starting}
            disabled={plan === null || busy}
            onPress={() => plan !== null && void start(plan)}
          />
          {asked !== null && (
            <PrimaryButton
              label="Decline"
              kind="destructive"
              busy={asked.declining}
              disabled={busy}
              onPress={asked.decline}
            />
          )}
        </>
      }
    >
      {overview === null ? (
        <Busy
          label={
            asked === null
              ? "Checking bots and setup"
              : "Checking your computers and setup"
          }
        />
      ) : (
        <Overview
          overview={overview}
          view={view}
          accepting={asked !== null}
          choose={choose}
          openDetails={() =>
            go.push({
              title: "Integrations & secrets",
              render: () => <MoveDetails review={review} />,
            })
          }
        />
      )}
    </MovePage>
  );
}

function Overview({
  overview,
  view,
  accepting,
  choose,
  openDetails,
}: {
  overview: MoveOverview;
  view: ReviewView;
  accepting: boolean;
  choose: (change: (held: MoveChoices) => MoveChoices) => void;
  openDetails: () => void;
}) {
  const { access, bots, localGit, privateSection, setup } = overview;
  const [sharing, setSharing] = useState(false);
  const showsSetup =
    setup.hasRows || (accepting && setup.alreadyConfiguredSummary !== null);
  return (
    <>
      {overview.blockers.map((blocker) => (
        <View key={blocker} style={styles.words}>
          <AppText kind="subhead" tone="error" accessibilityRole="alert">
            {blocker}
          </AppText>
        </View>
      ))}
      {overview.blockers.length > 0 && !view.rechecking && (
        <Group>
          <Row title="Check again" tone="accent" onPress={view.checkAgain} />
        </Group>
      )}
      <Group title="Computer" footer={overview.computerSub ?? undefined}>
        <TargetRow
          overview={overview}
          pick={(targetHostId) => choose((held) => ({ ...held, targetHostId }))}
        />
      </Group>
      {!accepting && (
        <Group title="Access">
          <Lines>
            <Line>{access.lossLine ?? access.readersLine}</Line>
            <Note tone={undefined}>
              {access.lossLine === null
                ? access.governanceLine
                : `${access.readersLine} ${access.governanceLine}`}
            </Note>
          </Lines>
        </Group>
      )}
      {localGit !== null && (
        <Group title="Local Git" footer={localGit.subLine}>
          {localGit.dirtyWorkspaces.map((workspace) => (
            <Row
              key={workspace.key}
              symbol="arrow.triangle.branch"
              title={workspace.name}
              subtitle={workspace.detailLine}
            />
          ))}
          <Row
            title={view.rechecking ? "Checking…" : "Check again"}
            tone="accent"
            disabled={view.rechecking}
            onPress={view.checkAgain}
          />
        </Group>
      )}
      <Group title="Bots">
        <Lines>
          <Line>{bots.countLine}</Line>
          {[
            ...bots.offlineNotes,
            ...(bots.freezeStopNote === null ? [] : [bots.freezeStopNote]),
            ...bots.extraNotes,
          ].map((note) => (
            <Note key={note} tone={undefined}>
              {note}
            </Note>
          ))}
        </Lines>
      </Group>
      {bots.offlineChoices.map((choice) => (
        <OfflineChoice
          key={choice.chatId}
          choice={choice}
          pick={(answer) =>
            choose((held) => ({
              ...held,
              offline: { ...held.offline, [choice.chatId]: answer },
            }))
          }
        />
      ))}
      {privateSection !== null && (
        <Group title="Private">
          <Lines>
            <Line>{privateSection.summaryLine}</Line>
            {privateSection.privateUnderSharedWarning !== null && (
              <Note tone="notice">
                {privateSection.privateUnderSharedWarning}
              </Note>
            )}
          </Lines>
          {privateSection.privateBots.length > 0 && (
            <Row
              title={sharing ? "Hide" : "Share some"}
              tone="accent"
              onPress={() => setSharing(!sharing)}
            />
          )}
          {sharing &&
            privateSection.privateBots.map((bot, index) => (
              <Row
                key={bot.chatId}
                title={bot.title}
                subtitle={
                  bot.refusal ??
                  (index === 0 ? privateSection.tickSub : undefined)
                }
                disabled={bot.refusal !== null}
                toggle={{
                  on: bot.ticked,
                  onChange: (on) =>
                    choose((held) => {
                      const privateTicked = new Set(held.privateTicked);
                      if (on) privateTicked.add(bot.chatId);
                      else privateTicked.delete(bot.chatId);
                      return { ...held, privateTicked };
                    }),
                }}
              />
            ))}
        </Group>
      )}
      {showsSetup && (
        <Group title="Setup">
          <Lines>
            {setup.summaryLine !== null && <Line>{setup.summaryLine}</Line>}
            {setup.slackWarningLine !== null && (
              <Note tone="notice">{setup.slackWarningLine}</Note>
            )}
            {setup.slackWarningLine === null &&
              setup.alreadyConfiguredSummary !== null && (
                <Note tone={undefined}>{setup.alreadyConfiguredSummary}</Note>
              )}
          </Lines>
          {setup.hasRows && (
            <Row title="Details" trailing="chevron" onPress={openDetails} />
          )}
        </Group>
      )}
    </>
  );
}

/** Where the chats go, chosen from the native menu under the row. */
function TargetRow({
  overview,
  pick,
}: {
  overview: MoveOverview;
  pick: (hostId: string) => void;
}) {
  const { targetOptions, target } = overview;
  const option = targetOptions.find((item) => item.hostId === target?.hostId);
  if (option === undefined)
    return (
      <Lines>
        <Line>{overview.noTargetLabel}</Line>
      </Lines>
    );
  const row = (
    <Row
      title={option.label}
      subtitle={option.statusLabel}
      leading={<StatusDot kind={option.dotKind} />}
      value={targetOptions.length > 1 ? "Change" : undefined}
    />
  );
  if (targetOptions.length < 2) return row;
  return (
    <MenuButton
      items={targetOptions.map((item) => ({
        title: `${item.label} · ${item.statusLabel}`,
        symbol: item.sandbox ? "cube" : "desktopcomputer",
        selected: item.hostId === option.hostId,
        onPress: () => pick(item.hostId),
      }))}
    >
      {row}
    </MenuButton>
  );
}

function StatusDot({ kind }: { kind: TargetOption["dotKind"] }) {
  const { colors } = useAppearance();
  return (
    <View
      style={[
        styles.dot,
        kind === "offline"
          ? { borderWidth: 1.5, borderColor: colors.muted }
          : {
              backgroundColor:
                kind === "online" ? colors.success : colors.notice,
            },
      ]}
    />
  );
}

/** What happens to a bot whose computer cannot be reached. */
function OfflineChoice({
  choice,
  pick,
}: {
  choice: OfflineChoiceItem;
  pick: (answer: "sync" | "leave") => void;
}) {
  const now = useSampledNowWhen(choice.publishedAt !== null);
  return (
    <Group title={`${choice.title} is on ${choice.computerLabel} (offline)`}>
      <Row
        title="Move last synced copy"
        subtitle={
          choice.syncDisabledReason ??
          (choice.publishedAt === null
            ? `Newer work on ${choice.computerLabel} stays there.`
            : `Synced ${formatRelativeTimestamp(choice.publishedAt, now)}`)
        }
        trailing={choice.answer === "sync" ? "check" : undefined}
        disabled={choice.syncDisabledReason !== null}
        onPress={() => pick("sync")}
      />
      <Row
        title="Leave with me"
        subtitle={`Stays private on ${choice.computerLabel}`}
        trailing={choice.answer === "leave" ? "check" : undefined}
        onPress={() => pick("leave")}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  center: { textAlign: "center" },
  words: { paddingHorizontal: 20 },
  dot: { width: 9, height: 9, borderRadius: 5 },
});
