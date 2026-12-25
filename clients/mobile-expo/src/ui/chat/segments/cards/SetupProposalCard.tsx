import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ToolCallSandboxSetupProposalStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  type SandboxSetupBuild,
  sandboxSetupVersionBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  SANDBOX_SETUP_MESSAGE_MAX_LENGTH,
  type SandboxSetupProposalRead,
  type SandboxSetupSettings,
  type SandboxSetupVersion,
  type SandboxSetupVersionDecision,
  type SandboxSetupVersionStatus,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  sandboxSetupAbout,
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  sandboxSetupFailingLabel,
  sandboxSetupLineRepositories,
  sandboxSetupNotRunLabel,
  sandboxSetupPastWords,
  sandboxSetupRepositoryWords,
  sandboxSetupSavedVerdict,
  sandboxSetupSaverWords,
  sandboxSetupSentLine,
  sandboxSetupSentWords,
  sandboxSetupStaleNote,
  sandboxSetupVersionName,
} from "@/components/sandbox-setup/sandbox-setup-card-model";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import {
  type SandboxSetupImageStatus,
  sandboxSetupImageStatus,
} from "@/components/sandbox-setup/sandbox-setup-image-status";
import { sandboxSetupCardBlockId } from "@/components/sandbox-setup/sandbox-setup-transcript-model";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import {
  requestSandboxesPageConfiguration,
  sandboxSetupReviewAnchor,
} from "@/stores/sandboxes/sandboxes-page-store";
import { ServerUnavailableError } from "../../../settings/accountReads";
import { useCell, useHeld } from "../../../settings/machine/cell";
import { fleetOf } from "../../../settings/machine/fleet";
import { sandboxServiceOf } from "../../../settings/machine/sandboxes/service";
import {
  type OpenSetupDraft,
  useSetupDraft,
} from "../../../settings/machine/sandboxes/setup/agent";
import { VersionContents } from "../../../settings/machine/sandboxes/setup/contents";
import { useVersionImage } from "../../../settings/machine/sandboxes/setup/image";
import { ImageActions } from "../../../settings/machine/sandboxes/setup/image-actions";
import {
  type Press,
  type SetupStore,
  setupStoreOf,
} from "../../../settings/machine/sandboxes/setup/store";
import { useNavigator } from "../../../shell/navigator";
import { useTranscript, useTranscriptState } from "../context";
import { Field } from "./choices";
import {
  Alert,
  Ask,
  Buttons,
  CardButton,
  commit,
  OpenCard,
  refused,
  SettledCard,
  type Tone,
  toneColor,
  useCardColors,
  type Verdict,
  Why,
} from "./kit";
import { useViewerId } from "./people";
import { useChatState, useSession } from "./session";
import { askInNewTask, askToFixBuild } from "./setup-fix";
import {
  imageLine,
  noSetupActions,
  pressFailure,
  type SendingPart,
  sendingPart,
  type SetupAction,
  setupActions,
} from "./setup-proposal";

const label = "Proposed sandbox setup";
const kind = "Sandbox setup";

/** What every state of the card reads. */
interface Shown {
  readonly store: SetupStore;
  readonly stamp: ToolCallSandboxSetupProposalStamp;
  readonly settings: SandboxSetupSettings;
  readonly version: SandboxSetupVersionStatus;
  /** Null where this person cannot read what the version holds. */
  readonly evidence: SandboxSetupVersion | null;
  readonly turnOnCount: number;
  /** The settings and the version were read on the same turn-on. */
  readonly decidable: boolean;
}

/** The setup for new sandboxes that an agent wrote, for the person to save. */
export function SetupProposalCard({
  stamp,
}: {
  stamp: ToolCallSandboxSetupProposalStamp;
}) {
  const { computer } = useTranscript();
  const store = setupStoreOf(sandboxServiceOf(computer), stamp.environmentId);
  return store === null ? null : <Reading store={store} stamp={stamp} />;
}

function Reading({
  store,
  stamp,
}: {
  store: SetupStore;
  stamp: ToolCallSandboxSetupProposalStamp;
}) {
  const reading = useCell(store.version(stamp.versionId));
  const read = reading.data?.value ?? null;
  const on = read?.setup.enabled === true ? read : null;
  const setting = useCell(on === null ? null : store.settings[on.version.os]);
  const failing = reading.failed ? reading : setting.failed ? setting : null;
  const problem =
    failing === null ? null : (
      <Alert>
        {failing.error instanceof ServerUnavailableError
          ? failing.error.message
          : setupErrorText.load}
      </Alert>
    );
  const settings = setting.data?.value ?? null;
  if (on !== null && settings?.setup.enabled === true)
    return (
      <View style={styles.stack}>
        <Version store={store} stamp={stamp} settings={settings} read={on} />
        {problem}
      </View>
    );
  // Setup that is off, or that this service has not, draws nothing.
  const unread =
    reading.data === null || (on !== null && setting.data === null);
  if (!unread || failing === null) return null;
  return (
    <OpenCard
      label={label}
      kind={kind}
      waiting={false}
      at={null}
      aside={null}
      footer={
        <CardButton
          label="Try again"
          look="secondary"
          symbol={null}
          busy={failing.loading}
          disabled={false}
          press={() => void failing.refresh()}
        />
      }
    >
      <Ask>
        {`Setup for ${sandboxSetupRepositoryWords(stamp.repositories, null)}`}
      </Ask>
      {problem}
    </OpenCard>
  );
}

function Version({
  store,
  stamp,
  settings,
  read,
}: {
  store: SetupStore;
  stamp: ToolCallSandboxSetupProposalStamp;
  settings: SandboxSetupSettings;
  read: SandboxSetupProposalRead;
}) {
  const { version, setup } = read;
  const shown: Shown = {
    store,
    stamp,
    settings,
    version,
    evidence: "content" in version ? version : null,
    turnOnCount: setup.turnOnCount,
    decidable: setup.turnOnCount === settings.setup.turnOnCount,
  };
  if (version.state === "discarded" || version.replacedBy !== undefined)
    return <Past shown={shown} />;
  if (version.state === "approved") return <Saved shown={shown} />;
  return sendingPart(settings, version) === "waits" && version.current ? (
    <Sent shown={shown} />
  ) : (
    <Open shown={shown} ready={version.state === "ready"} />
  );
}

/** The last press on this version, and a way to press again. */
function usePress({ store, version }: Shown) {
  const press = useHeld(store.presses).get(version.versionId) ?? null;
  const decide = (decision: SandboxSetupVersionDecision) => {
    commit();
    void store.decide(decision, version.sentAt).then((taken) => {
      if (!taken) refused();
    });
  };
  return { press, decide };
}

/**
 * Who hears a request about the setup: this chat, or a new task on a sandbox
 * of the same environment once the chat's own sandbox is destroyed. `null`
 * where nobody can be asked.
 */
function useAsk({ store, version }: Shown): "chat" | OpenSetupDraft | null {
  const { chat, computer } = useTranscript();
  const { canAct } = useTranscriptState();
  const hosts = useCell(fleetOf(computer).hosts).data;
  const hostId = chat.remoteHostId ?? computer.remote?.hostId;
  const state = hosts?.find((row) => row.hostId === hostId)?.sandboxState;
  const gone = state === "destroyed" || state === "released";
  const draftFor = useSetupDraft(computer, gone ? store.environmentId : null);
  if (gone) return draftFor(version.os);
  return canAct ? "chat" : null;
}

/** A press from the open card that is about this Send of the version. */
function cardPress(
  press: Press | null,
  version: SandboxSetupVersionStatus,
): Press | null {
  return press === null ||
    press.action === "restore" ||
    press.action === "take-back" ||
    press.sentAt !== version.sentAt
    ? null
    : press;
}

/** The setup's name, where it belongs and what it is about. */
function About({
  shown,
  badge,
  note,
}: {
  shown: Shown;
  badge: { readonly words: string; readonly tone: Tone } | null;
  /** In place of what the version says of itself. */
  note: string | null;
}) {
  const colors = useCardColors();
  const { store, stamp, evidence, version } = shown;
  const service = sandboxServiceOf(useTranscript().computer);
  const environments = useCell(service.fleet.environments).data ?? [];
  const name = environments.find(
    (row) => row.environmentId === store.environmentId,
  )?.label;
  const number = sandboxSetupVersionName(version.versionNumber);
  const about = [
    name,
    note ?? (evidence === null ? null : sandboxSetupAbout(evidence)),
  ].filter(Boolean);
  return (
    <>
      <Ask>
        {`Setup for ${sandboxSetupRepositoryWords(stamp.repositories, evidence)}`}
      </Ask>
      {badge === null && number === null ? null : (
        <Text style={[styles.badge, { color: colors.muted }]}>
          {number}
          {badge === null ? null : (
            <Text style={{ color: toneColor(badge.tone, colors) }}>
              {number === null ? badge.words : ` · ${badge.words}`}
            </Text>
          )}
        </Text>
      )}
      {about.length === 0 ? null : <Why>{about.join(" · ")}</Why>}
    </>
  );
}

function Contents({ shown }: { shown: Shown }) {
  return shown.evidence === null ? null : (
    <Rows>
      <VersionContents store={shown.store} version={shown.evidence} compact />
    </Rows>
  );
}

/** Settings rows on the card, without the line under the last one. */
function Rows({ children }: { children: ReactNode }) {
  const colors = useCardColors();
  return (
    <View style={[styles.rows, { backgroundColor: colors.raised }]}>
      <View style={styles.rowsInner}>{children}</View>
    </View>
  );
}

function Open({ shown, ready }: { shown: Shown; ready: boolean }) {
  const { store, settings, version, evidence, turnOnCount, decidable } = shown;
  const { versionId } = version;
  const navigator = useNavigator();
  const { sendStep } = useTranscript();
  const ask = useAsk(shown);
  const viewerId = useViewerId();
  const { press: last, decide } = usePress(shown);
  const press = cardPress(last, version);
  const [asked, setAsked] = useState(false);
  const [writing, setWriting] = useState<"send" | "decline-version" | null>(
    null,
  );
  const [text, setText] = useState("");
  const part = sendingPart(settings, version);
  const editable = settings.canEdit;
  const mine = editable && evidence !== null;
  const changed = !version.current || press?.refusal === "setup_out_of_date";
  const waiting =
    !changed &&
    (press?.refusal === "setup_waiting" ||
      (!ready && !(mine && part === "receives")));
  const failing =
    evidence === null ? [] : sandboxSetupFailingChecks(evidence.content);
  const notRun =
    evidence === null ? 0 : sandboxSetupChecksNotRun(evidence.content).length;
  const stale = useStale(changed ? shown : null);
  const sentAt = useSetupTime(version.sentAt);
  const sentNote =
    part === "receives" && evidence !== null
      ? sandboxSetupSentWords({
          version: evidence,
          mine: evidence.sender?.userId === viewerId,
          when: sentAt,
          chat: null,
        })
      : null;
  const actions =
    evidence === null
      ? noSetupActions
      : setupActions({
          editable,
          ready,
          part,
          mayDiscard: ready || editable || version.sender?.userId === viewerId,
          decidable,
          changed,
          failing,
          canAsk: ask !== null,
          savedByViewer: stale?.byViewer === true,
        });
  const savers = sandboxSetupSaverWords(settings.savers);
  const running = press?.running === true;
  const expectedState = ready ? "ready" : "sent";
  const act = (action: SetupAction) => {
    switch (action.kind) {
      case "ask":
        if (ask === null) return;
        commit();
        if (ask !== "chat") ask(action.prompt, null, null);
        else if (sendStep(action.prompt)) setAsked(true);
        else refused();
        return;
      case "open":
        requestSandboxesPageConfiguration({
          kind: "setup",
          environmentId: store.environmentId,
          anchor: sandboxSetupReviewAnchor(versionId),
        });
        navigator.openSettings("sandboxes");
        return;
      case "write":
        setWriting(action.message);
        return;
      case "decide":
        decide(
          action.decision === "send"
            ? {
                action: "send",
                versionId,
                turnOnCount,
                expectedState: "ready",
                note: undefined,
              }
            : {
                action: action.decision,
                versionId,
                turnOnCount,
                expectedState,
              },
        );
    }
  };
  const button = (action: SetupAction | null, look: "primary" | "secondary") =>
    action === null ? null : (
      <CardButton
        label={action.label}
        look={look}
        symbol={null}
        busy={
          running &&
          action.kind === "decide" &&
          press.action === action.decision
        }
        disabled={
          action.kind === "open"
            ? false
            : running || (action.kind === "ask" && asked)
        }
        press={() => act(action)}
      />
    );
  const offers = [actions.primary, actions.secondary, actions.discard].some(
    (action) => action?.kind === "write" && action.message === writing,
  );
  const message = text.trim();
  const secondary = button(actions.secondary, "secondary");
  const discard = button(actions.discard, "secondary");
  return (
    <OpenCard
      label={label}
      kind={kind}
      waiting={actions.primary !== null && !waiting}
      at={null}
      aside={null}
      footer={
        writing !== null && offers ? (
          <View style={styles.form}>
            <Why>
              {writing === "send"
                ? `Note to ${savers ?? "the people who can save this setup"} (optional)`
                : `Reason for declining. ${version.sender?.displayName ?? "The sender"} will see it. You cannot undo this.`}
            </Why>
            <Field
              accessibilityLabel={
                writing === "send" ? "Note" : "Reason for declining"
              }
              multiline
              autoFocus
              editable={!running}
              maxLength={SANDBOX_SETUP_MESSAGE_MAX_LENGTH}
              value={text}
              onChangeText={setText}
            />
            <Failed press={press} part={part} />
            <View style={styles.pair}>
              <CardButton
                label="Cancel"
                look="secondary"
                symbol={null}
                busy={false}
                disabled={running}
                press={() => setWriting(null)}
              />
              <CardButton
                label={writing === "send" ? "Send" : "Decline"}
                look={writing === "send" ? "primary" : "danger"}
                symbol={null}
                busy={running}
                disabled={writing !== "send" && message === ""}
                press={() =>
                  decide(
                    writing === "send"
                      ? {
                          action: "send",
                          versionId,
                          turnOnCount,
                          expectedState: "ready",
                          note: message === "" ? undefined : message,
                        }
                      : {
                          action: "decline-version",
                          versionId,
                          turnOnCount,
                          reason: message,
                        },
                  )
                }
              />
            </View>
          </View>
        ) : (
          <View style={styles.form}>
            <Failed press={press} part={part} />
            {savers === null || part !== "sends" ? null : (
              <Why>{`Goes to ${savers}.`}</Why>
            )}
            <Buttons
              main={button(actions.primary, "primary")}
              others={
                secondary === null && discard === null ? null : (
                  <>
                    {secondary}
                    {discard}
                  </>
                )
              }
            />
          </View>
        )
      }
    >
      <About
        shown={shown}
        badge={
          changed
            ? { words: "Setup changed", tone: "warning" }
            : waiting
              ? { words: "Waiting for an editor", tone: "warning" }
              : failing.length > 0
                ? {
                    words: sandboxSetupFailingLabel(failing.length),
                    tone: "destructive",
                  }
                : notRun > 0
                  ? { words: sandboxSetupNotRunLabel(notRun), tone: "warning" }
                  : mine
                    ? { words: "Needs your decision", tone: "warning" }
                    : part === "sends"
                      ? { words: "Needs someone who can save", tone: "warning" }
                      : null
        }
        note={
          changed
            ? [
                stale?.note ??
                  "The setup changed since this was written, so it cannot be saved as it is.",
                sentNote,
              ]
                .filter((words) => words !== null)
                .join("\n")
            : sentNote
        }
      />
      <Contents shown={shown} />
    </OpenCard>
  );
}

function Failed({ press, part }: { press: Press | null; part: SendingPart }) {
  const words = pressFailure(
    press,
    press?.action === "decline-version"
      ? "decline"
      : press?.action === "send" && part === "sends"
        ? "send"
        : "save",
  );
  return words === null ? null : <Alert>{words}</Alert>;
}

/** Whose newer setup made this one out of date. */
function useStale(
  shown: Shown | null,
): { readonly note: string; readonly byViewer: boolean } | null {
  const viewerId = useViewerId();
  const approved = shown?.settings.approved ?? null;
  const when = useSetupTime(approved?.approvedAt);
  const evidence = shown?.evidence ?? null;
  const name = sandboxSetupVersionName(evidence?.versionNumber);
  if (
    evidence === null ||
    approved === null ||
    name === null ||
    when === null ||
    evidence.baseVersionId === approved.versionId
  )
    return null;
  const { approver } = approved;
  const byViewer = approver !== null && approver.userId === viewerId;
  return {
    byViewer,
    note: sandboxSetupStaleNote({
      name,
      savedBy: byViewer ? "You" : (approver?.displayName ?? "Someone"),
      when,
      compares: evidence.baseScript !== null,
    }),
  };
}

const looks = {
  sent: { symbol: { name: "clock", fallback: "clock" }, tone: "muted" },
  declined: {
    symbol: { name: "xmark.circle", fallback: "x-circle" },
    tone: "muted",
  },
  discarded: {
    symbol: { name: "xmark.circle", fallback: "x-circle" },
    tone: "muted",
  },
  replaced: {
    symbol: {
      name: "arrow.uturn.backward.circle",
      fallback: "corner-up-left",
    },
    tone: "muted",
  },
  closed: {
    symbol: { name: "minus.circle", fallback: "minus" },
    tone: "muted",
  },
  saved: {
    symbol: { name: "checkmark.circle.fill", fallback: "check" },
    tone: "success",
  },
  failed: {
    symbol: {
      name: "exclamationmark.triangle.fill",
      fallback: "alert-triangle",
    },
    tone: "destructive",
  },
} as const satisfies Record<string, Omit<Verdict, "words">>;

/** A state that is no longer asked about, in one row that opens. */
function Line({
  look,
  verdict,
  subject,
  notice,
  children,
}: {
  look: keyof typeof looks;
  verdict: string;
  subject: string;
  notice: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettledCard
      label={label}
      kind=""
      verdict={{ ...looks[look], words: verdict }}
      subject={subject}
      mono={false}
      at={null}
      link={null}
      notice={notice}
    >
      {children}
    </SettledCard>
  );
}

function Sent({ shown }: { shown: Shown }) {
  const { settings, version, evidence, turnOnCount, decidable } = shown;
  const viewerId = useViewerId();
  const { press, decide } = usePress(shown);
  const when = useSetupTime(version.sentAt);
  const mine = version.sender?.userId === viewerId;
  const line = sandboxSetupSentLine({
    version,
    mine,
    when,
    to: sandboxSetupSaverWords(settings.savers),
  });
  const takingBack = press?.action === "take-back" ? press : null;
  const problem = pressFailure(
    takingBack?.sentAt === version.sentAt ? takingBack : null,
    "takeBack",
  );
  return (
    <Line
      look="sent"
      {...line}
      notice={
        mine || problem !== null ? (
          <Notice problem={problem}>
            {mine ? (
              <CardButton
                label="Take back"
                look="secondary"
                symbol={null}
                busy={takingBack?.running === true}
                disabled={!decidable || press?.running === true}
                press={() =>
                  decide({
                    action: "take-back",
                    versionId: version.versionId,
                    turnOnCount,
                  })
                }
              />
            ) : null}
          </Notice>
        ) : null
      }
    >
      {evidence === null ? null : (
        <>
          <About
            shown={shown}
            badge={null}
            note={sandboxSetupSentWords({
              version: evidence,
              mine,
              when,
              chat: null,
            })}
          />
          <Contents shown={shown} />
        </>
      )}
    </Line>
  );
}

function Past({ shown }: { shown: Shown }) {
  const { store, stamp, version, evidence, turnOnCount, decidable } = shown;
  const viewerId = useViewerId();
  const { press, decide } = usePress(shown);
  const saved = version.state === "approved";
  const when = useSetupTime(saved ? version.approvedAt : version.discardedAt);
  const who = saved ? version.approver : version.discarder;
  const mine = who?.userId === viewerId;
  const words = sandboxSetupPastWords({
    version,
    evidence,
    repositories: sandboxSetupRepositoryWords(stamp.repositories, evidence),
    mine,
    when,
  });
  const mayUndo = mine && words.look === "discarded";
  const restoring = press?.action === "restore" ? press : null;
  return (
    <Line
      look={words.look}
      verdict={words.verdict}
      subject={words.subject}
      notice={
        mayUndo ? (
          <Notice problem={pressFailure(restoring, "restore")}>
            <CardButton
              label="Undo"
              look="secondary"
              symbol={null}
              busy={restoring?.running === true}
              disabled={!decidable || press?.running === true}
              press={() =>
                decide({
                  action: "restore",
                  versionId: version.versionId,
                  turnOnCount,
                })
              }
            />
          </Notice>
        ) : null
      }
    >
      {evidence === null || words.look === "closed" ? null : (
        <>
          <About
            shown={shown}
            badge={{ words: words.badge, tone: "muted" }}
            note={words.note}
          />
          <Contents shown={shown} />
          {version.replacedBy === undefined ? null : (
            <GoToNewer store={store} versionId={version.replacedBy.versionId} />
          )}
        </>
      )}
    </Line>
  );
}

/** Jumps to the card of the version that took this one's place. */
function GoToNewer({
  store,
  versionId,
}: {
  store: SetupStore;
  versionId: string;
}) {
  const { goTo } = useTranscript();
  const read = useCell(store.version(versionId)).data?.value ?? null;
  const blockId = useChatState(
    useSession(),
    (state) => sandboxSetupCardBlockId(state, versionId),
    null,
  );
  const newer = read?.version.replacedBy;
  if (newer !== undefined)
    return <GoToNewer store={store} versionId={newer.versionId} />;
  if (blockId === null || read === null) return null;
  return (
    <CardButton
      label={`Go to ${sandboxSetupVersionName(read.version.versionNumber) ?? "the newer version"}`}
      look="secondary"
      symbol={null}
      busy={false}
      disabled={false}
      press={() => goTo({ kind: "block", blockId })}
    />
  );
}

function Saved({ shown }: { shown: Shown }) {
  const { store, stamp, settings, version, evidence } = shown;
  const viewerId = useViewerId();
  const reading = useCell(store.builds);
  const known = reading.data?.value ?? null;
  const when = useSetupTime(
    version.sentAt === undefined ? undefined : version.approvedAt,
  );
  const current = settings.approved?.versionId === version.versionId;
  const inUse = settings.running?.versionId === version.versionId;
  const build =
    known === null ? undefined : sandboxSetupVersionBuild(known, version);
  const image: SandboxSetupImageStatus | null =
    build !== undefined
      ? sandboxSetupImageStatus(build)
      : known !== null && current
        ? { kind: "queued" }
        : null;
  const shownImage = current ? image : null;
  const failed = shownImage?.kind === "failed";
  const mine = version.approver?.userId === viewerId;
  const status = shownImage === null ? null : imageLine(shownImage, inUse);
  const repositories = sandboxSetupLineRepositories(
    version,
    sandboxSetupRepositoryWords(stamp.repositories, evidence),
  );
  return (
    <Line
      look={failed ? "failed" : "saved"}
      verdict={sandboxSetupSavedVerdict(version, mine)}
      subject={when === null ? (current ? "" : repositories) : `· ${when}`}
      notice={
        reading.failed || shownImage !== null ? (
          <Notice problem={reading.failed ? setupErrorText.load : null}>
            {status === null ? null : failed ? (
              <>
                <Alert>{status}</Alert>
                <Why>
                  {inUse
                    ? "The last image of this setup is still in use."
                    : `${mine ? "Your" : "The"} setup is saved, but nothing uses it yet. Sandboxes keep what they had.`}
                </Why>
              </>
            ) : (
              <Why>{status}</Why>
            )}
            {current ? <AskToFix shown={shown} build={build} /> : null}
            {current && evidence !== null ? (
              <SavedImageRows
                store={store}
                version={evidence}
                editable={settings.canEdit}
              />
            ) : null}
          </Notice>
        ) : null
      }
    >
      {evidence === null ? null : (
        <>
          <About shown={shown} badge={null} note="" />
          <Contents shown={shown} />
        </>
      )}
    </Line>
  );
}

/**
 * What its image leaves sandboxes with, and an editor's rows: end the build,
 * build again, go back. The card says itself what a failed image leaves.
 */
function SavedImageRows({
  store,
  version,
  editable,
}: {
  store: SetupStore;
  version: SandboxSetupVersion;
  editable: boolean;
}) {
  const saved = useVersionImage(store, version);
  if (saved === null) return null;
  return (
    <>
      {saved.effect === null || saved.image.kind === "failed" ? null : (
        <Why>{saved.effect}</Why>
      )}
      {editable ? (
        <Rows>
          <ImageActions store={store} version={version} saved={saved} />
        </Rows>
      ) : null}
    </>
  );
}

/** Hands a build that its own script failed to the bot. */
function AskToFix({
  shown,
  build,
}: {
  shown: Shown;
  build: SandboxSetupBuild | undefined;
}) {
  const { store } = shown;
  const { computer, thread } = useTranscript();
  const ask = useAsk(shown);
  const [sent, setSent] = useState<{
    readonly buildId: string;
    readonly state: "asking" | "asked" | "refused";
  } | null>(null);
  const asking = sent !== null && sent.buildId === build?.buildId ? sent : null;
  const failed = build?.failureKind === "script" ? build : null;
  if (failed === null || ask === null) return null;
  const fix = (failure: SandboxSetupBuild) => {
    const open = thread();
    const { buildId } = failure;
    const asked =
      ask !== "chat"
        ? askInNewTask(store, failure, ask)
        : open === null
          ? null
          : askToFixBuild(store, failure, computer, open);
    if (asked === null) return;
    commit();
    setSent({ buildId, state: "asking" });
    asked.then(
      () => setSent({ buildId, state: "asked" }),
      () => {
        refused();
        setSent({ buildId, state: "refused" });
      },
    );
  };
  return (
    <>
      {asking?.state === "refused" ? <Alert>{setupErrorText.ask}</Alert> : null}
      <CardButton
        label="Ask the bot to fix"
        look="primary"
        symbol={null}
        busy={asking?.state === "asking"}
        disabled={asking?.state === "asked"}
        press={() => fix(failed)}
      />
    </>
  );
}

/** What stays in view under a settled row. */
function Notice({
  problem,
  children,
}: {
  problem: string | null;
  children: ReactNode;
}) {
  return (
    <View style={styles.notice}>
      {problem === null ? null : <Alert>{problem}</Alert>}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { alignSelf: "stretch", gap: 6 },
  rows: {
    borderRadius: 14,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  rowsInner: { marginBottom: -StyleSheet.hairlineWidth },
  badge: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  form: { gap: 10 },
  pair: { flexDirection: "row", gap: 8 },
  notice: { gap: 8, paddingBottom: 14 },
});
