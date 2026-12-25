import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  SANDBOX_SETUP_MESSAGE_MAX_LENGTH,
  type SandboxSetupOs,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupVersion,
  type SandboxSetupVersionStatus,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  sandboxSetupAbout,
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  sandboxSetupFailingLabel,
  sandboxSetupNotRunLabel,
  sandboxSetupPastWords,
  sandboxSetupRepositoryWords,
  sandboxSetupSavedVerdict,
  sandboxSetupSentWords,
  sandboxSetupStaleNote,
  sandboxSetupVersionName,
} from "@/components/sandbox-setup/sandbox-setup-card-model";
import {
  setupErrorText,
  setupNotDoneText,
  setupRefusalReason,
} from "@/components/sandbox-setup/sandbox-setup-error-text";
import { relativeTimeInSentence } from "@/lib/relative-time";
import { sandboxSetupReviewAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useAppearance } from "../../../../appearance";
import { useNavigator } from "../../../../shell/navigator";
import {
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  useReading,
} from "../../../controls";
import { useSettings } from "../../../frame";
import { useCell, useHeld } from "../../cell";
import { useMinute } from "../model";
import { DangerButton, Refusal } from "../parts";
import { VersionContents } from "./contents";
import { More, PILL, SetupFailed, Standing, type Tone } from "./parts";
import type { Press, SetupStore } from "./store";

export interface Reviewed {
  readonly entry: SandboxSetupSettings["waiting"][number];
  readonly os: SandboxSetupOs;
}

const listOf = (repositories: readonly SandboxSetupRepository[]) =>
  repositories.map(({ owner, repo }) => `${owner}/${repo}`).join(", ");

/**
 * What the last press on this version came to. A press about an earlier Send of
 * the version says nothing of this one.
 */
function useWaitingPress(
  store: SetupStore,
  versionId: string,
  sentAt: string | undefined,
): Press | null {
  const press = useHeld(store.presses).get(versionId) ?? null;
  if (press === null) return null;
  return press.sentAt === undefined || press.sentAt === sentAt ? press : null;
}

/** What became of a press that changed nothing. */
function PressFailed({ press }: { press: Press | null }) {
  if (press === null || press.running) return null;
  if (press.refusal !== null)
    return (
      <Refusal>
        {[
          setupNotDoneText[press.action],
          setupRefusalReason(press.refusal),
          "Nothing changed.",
        ]
          .filter((part) => part !== null)
          .join(" ")}
      </Refusal>
    );
  if (!press.failed) return null;
  return (
    <Refusal>
      {press.action === "decline-version"
        ? setupErrorText.decline
        : setupErrorText.save}
    </Refusal>
  );
}

/** A version that waits for this person to save it. */
export function Waiting({
  store,
  reviewed,
  onReview,
}: {
  store: SetupStore;
  reviewed: Reviewed;
  onReview: () => void;
}) {
  const { remote } = useSettings();
  const { entry, os } = reviewed;
  const { author, sentAt, versionId } = entry;
  const press = useWaitingPress(store, versionId, sentAt);
  const own = author !== null && author.userId === remote?.userId;
  // Somebody else's is declined in its review, so its sender reads why. A
  // service without Decline leaves out when the version was sent.
  const read = useCell(own ? null : store.version(versionId)).data?.value;
  const discards =
    own || (read?.setup.enabled === true && read.version.sentAt === undefined);
  const refused = press?.answered === true ? press.refusal : null;
  const locked = press !== null && (press.running || press.answered);
  const settings = store.on(os);
  const title = `Add ${listOf(entry.repositories)}`;
  return (
    <>
      <Row
        anchor={sandboxSetupReviewAnchor(versionId)}
        label={title}
        detail={
          <Standing
            tone="warning"
            state={
              refused === null
                ? PILL.decide
                : refused === "setup_waiting"
                  ? PILL.waiting
                  : PILL.changed
            }
            about={
              author?.displayName ? `proposed by ${author.displayName}` : null
            }
          />
        }
        disabled={locked}
        busy={press?.running === true}
        onPress={onReview}
      >
        {discards && !locked && settings !== null && (
          <More
            label={`Actions for ${title}`}
            items={[
              {
                title: "Discard",
                symbol: "trash",
                destructive: true,
                onPress: () =>
                  void store.decide(
                    {
                      action: "discard",
                      versionId,
                      turnOnCount: settings.setup.turnOnCount,
                      expectedState: "sent",
                    },
                    sentAt,
                  ),
              },
            ]}
          />
        )}
      </Row>
      {press?.action === "discard" && press.failed && (
        <View style={styles.problem}>
          <Refusal>{setupErrorText.save}</Refusal>
        </View>
      )}
    </>
  );
}

/** One proposed setup: what it installs, how its checks went, and the decision. */
export function ReviewPage({
  store,
  reviewed: { entry, os },
}: {
  store: SetupStore;
  reviewed: Reviewed;
}) {
  const reading = useCell(store.version(entry.versionId));
  const answer = useCell(store.settings[os]).data?.value ?? null;
  const settings = answer?.setup.enabled === true ? answer : null;
  // The review belongs to the setup it was opened on.
  const [turnOnCount] = useState(settings?.setup.turnOnCount);
  const read = reading.data?.value ?? null;
  if (reading.data === null)
    return (
      <Page>
        {reading.failed ? (
          <SetupFailed
            error={reading.error}
            retrying={reading.loading}
            onRetry={() => void reading.refresh()}
          />
        ) : (
          <Pending label="this setup" reading={reading} />
        )}
      </Page>
    );
  if (
    read === null ||
    !read.setup.enabled ||
    read.version.state === "ready" ||
    settings === null ||
    !settings.canEdit ||
    settings.setup.turnOnCount !== turnOnCount
  )
    return (
      <Page>
        <Note>This proposal is no longer available.</Note>
      </Page>
    );
  const { version } = read;
  const evidence = "content" in version ? version : null;
  const repositories =
    evidence !== null && evidence.proposalRepositories.length > 0
      ? evidence.proposalRepositories
      : entry.repositories;
  return (
    <Page refresh={reading.refresh}>
      {reading.failed && (
        <SetupFailed
          error={reading.error}
          retrying={reading.loading}
          onRetry={() => void reading.refresh()}
        />
      )}
      {version.state === "sent" && version.replacedBy === undefined ? (
        <Proposal
          store={store}
          settings={settings}
          version={version}
          evidence={evidence}
          repositories={repositories}
          turnOnCount={read.setup.turnOnCount}
        />
      ) : (
        <Settled
          store={store}
          version={version}
          evidence={evidence}
          repositories={repositories}
        />
      )}
    </Page>
  );
}

function Heading({
  repositories,
  version,
  evidence,
  tone,
  state,
}: {
  repositories: readonly SandboxSetupRepository[];
  version: SandboxSetupVersionStatus;
  evidence: SandboxSetupVersion | null;
  tone: Tone;
  state: string | null;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.heading}>
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.text }]}
      >
        {`Setup for ${sandboxSetupRepositoryWords(repositories, evidence)}`}
      </Text>
      <Standing
        tone={state === null ? null : tone}
        state={state}
        about={sandboxSetupVersionName(version.versionNumber)}
      />
      {evidence !== null && (
        <Text style={[styles.about, { color: colors.muted }]}>
          {sandboxSetupAbout(evidence)}
        </Text>
      )}
    </View>
  );
}

/** A version that was saved, turned down or replaced while it was open here. */
function Settled({
  store,
  version,
  evidence,
  repositories,
}: {
  store: SetupStore;
  version: SandboxSetupVersionStatus;
  evidence: SandboxSetupVersion | null;
  repositories: readonly SandboxSetupRepository[];
}) {
  const viewerId = useSettings().remote?.userId ?? null;
  const now = useMinute();
  const saved =
    version.state === "approved" && version.replacedBy === undefined;
  const decider =
    version.state === "approved" ? version.approver : version.discarder;
  const mine = decider !== null && decider.userId === viewerId;
  const at =
    version.state === "approved" ? version.approvedAt : version.discardedAt;
  const past = saved
    ? null
    : sandboxSetupPastWords({
        version,
        evidence,
        repositories: listOf(repositories),
        mine,
        when:
          at === undefined ? null : relativeTimeInSentence(Date.parse(at), now),
      });
  return (
    <>
      <Heading
        repositories={repositories}
        version={version}
        evidence={evidence}
        tone={saved ? "success" : "quiet"}
        state={past?.badge ?? "Saved"}
      />
      <Note>
        {past === null
          ? sandboxSetupSavedVerdict(version, mine)
          : [`${past.verdict} ${past.subject}`.trim(), past.note]
              .filter((part) => part !== null)
              .join("\n")}
      </Note>
      {evidence !== null && (
        <VersionContents store={store} version={evidence} compact={false} />
      )}
    </>
  );
}

/** The chat a proposal was made in, where this person may open it. */
function useSourceChat(version: SandboxSetupVersion | null) {
  const { remote } = useSettings();
  const navigator = useNavigator();
  const taskId = version?.sourceTaskId ?? null;
  const chatId = version?.sourceChatId ?? null;
  const reading = useReading(
    `setup-source:${taskId}:${chatId}`,
    remote === null || taskId === null || chatId === null
      ? null
      : () => rpc(remote, "epic.getChatTitle", { taskId, chatId }),
  );
  const chat = reading.data?.chat ?? null;
  if (chat === null || taskId === null || chatId === null) return null;
  return {
    name: chat.title?.trim() || "Untitled agent",
    open: () => navigator.openChatId({ id: taskId, title: "" }, chatId, null),
  };
}

function Proposal({
  store,
  settings,
  version,
  evidence,
  repositories,
  turnOnCount,
}: {
  store: SetupStore;
  settings: SandboxSetupSettings;
  version: SandboxSetupVersionStatus;
  /** Null where this person cannot read what it holds. */
  evidence: SandboxSetupVersion | null;
  repositories: readonly SandboxSetupRepository[];
  /** The version's own generation, the one a decision is submitted at. */
  turnOnCount: number;
}) {
  const { back, remote } = useSettings();
  const viewerId = remote?.userId ?? null;
  const now = useMinute();
  const press = useWaitingPress(store, version.versionId, version.sentAt);
  const chat = useSourceChat(evidence);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const since = (at: string) => relativeTimeInSentence(Date.parse(at), now);

  const failing = useMemo(
    () =>
      evidence === null ? [] : sandboxSetupFailingChecks(evidence.content),
    [evidence],
  );
  const notRun =
    evidence === null ? 0 : sandboxSetupChecksNotRun(evidence.content).length;
  // A service that takes a reason says when the version was sent.
  const declines = version.sentAt !== undefined;
  const refusal = press?.refusal ?? null;
  const changed = !version.current || refusal === "setup_out_of_date";
  const waits = refusal === "setup_waiting" || evidence === null;
  const [tone, state]: readonly [Tone, string] = changed
    ? ["warning", PILL.changed]
    : waits
      ? ["warning", PILL.waiting]
      : failing.length > 0
        ? ["destructive", sandboxSetupFailingLabel(failing.length)]
        : notRun > 0
          ? ["warning", sandboxSetupNotRunLabel(notRun)]
          : ["warning", PILL.decide];

  const { approved } = settings;
  const name = sandboxSetupVersionName(version.versionNumber);
  const byViewer =
    approved?.approver !== undefined &&
    approved.approver !== null &&
    approved.approver.userId === viewerId;
  const stale =
    evidence === null ||
    name === null ||
    approved === null ||
    evidence.baseVersionId === approved.versionId
      ? "The setup changed since this was written, so it cannot be saved as it is."
      : sandboxSetupStaleNote({
          name,
          savedBy: byViewer
            ? "You"
            : (approved.approver?.displayName ?? "Someone"),
          when: since(approved.approvedAt),
          compares: evidence.baseScript !== null,
        });
  const sent =
    evidence === null || !declines
      ? null
      : sandboxSetupSentWords({
          version: evidence,
          mine: viewerId !== null && evidence.sender?.userId === viewerId,
          when: evidence.sentAt === undefined ? null : since(evidence.sentAt),
          chat: chat?.name ?? null,
        });

  // Each read polls on its own, so after setup is turned off and on the two
  // can disagree for a moment.
  const decidable =
    evidence !== null && settings.setup.turnOnCount === turnOnCount;
  const saves = decidable && !changed;
  const running = press?.running === true;
  const { versionId, sentAt } = version;
  const decide = async (
    decision: Parameters<SetupStore["decide"]>[0],
  ): Promise<void> => {
    if (!(await store.decide(decision, sentAt))) return;
    void notificationAsync(NotificationFeedbackType.Success);
    if (shown.current) back();
  };
  return (
    <>
      <Heading
        repositories={repositories}
        version={version}
        evidence={evidence}
        tone={tone}
        state={state}
      />
      {(changed || sent !== null) && (
        <Note>
          {[changed ? stale : null, sent]
            .filter((part) => part !== null)
            .join("\n")}
        </Note>
      )}
      {chat !== null && (
        <Group>
          <Row
            label="Open the chat"
            detail={chat.name}
            symbol="bubble.left"
            onPress={chat.open}
          />
        </Group>
      )}
      {evidence !== null && (
        <VersionContents store={store} version={evidence} compact={false} />
      )}
      <PressFailed press={press} />
      {declining && decidable ? (
        <>
          <Group
            title="Reason for declining"
            footer={`${version.sender?.displayName ?? "The sender"} will see it. You cannot undo this.`}
          >
            <Field
              label="Reason for declining"
              multiline
              autoFocus
              disabled={running}
              value={reason}
              onChange={(text) =>
                setReason(text.slice(0, SANDBOX_SETUP_MESSAGE_MAX_LENGTH))
              }
            />
          </Group>
          <DangerButton
            label="Decline"
            busy={running}
            disabled={reason.trim() === ""}
            onPress={() =>
              void decide({
                action: "decline-version",
                versionId,
                turnOnCount,
                reason: reason.trim(),
              })
            }
          />
          <Group>
            <Row
              label="Cancel"
              chevron={false}
              disabled={running}
              onPress={() => setDeclining(false)}
            />
          </Group>
        </>
      ) : (
        <>
          {saves && (
            <MainButton
              label={failing.length === 0 ? "Save" : "Save anyway"}
              busy={running && press?.action === "approve"}
              disabled={running}
              onPress={() =>
                void decide({
                  action: "approve",
                  versionId,
                  turnOnCount,
                  expectedState: "sent",
                })
              }
            />
          )}
          {decidable && (
            <Group>
              <Row
                label={declines ? "Decline" : "Discard"}
                destructive
                busy={running && press?.action !== "approve"}
                disabled={running}
                onPress={() => {
                  if (declines) setDeclining(true);
                  else
                    void decide({
                      action: "discard",
                      versionId,
                      turnOnCount,
                      expectedState: "sent",
                    });
                }}
              />
            </Group>
          )}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  problem: { paddingHorizontal: 16, paddingBottom: 12 },
  heading: { gap: 6, paddingHorizontal: 16 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  about: { fontSize: 15, lineHeight: 20 },
});
