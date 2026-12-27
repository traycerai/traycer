import { useState, type ReactNode } from "react";
import {
  useSandboxSetupVersionAction,
  type SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import type { AskSandboxSetupBot } from "@/hooks/sandbox-setup/use-ask-bot-to-fix-setup";
import { useSandboxSetupEnvironment } from "@/hooks/sandbox-setup/use-sandbox-setup-environment";
import {
  isSandboxSetupOn,
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
  useSandboxSetupVersionAgrees,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import type {
  SandboxSetupProposalRead,
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupTarget,
  SandboxSetupVersion,
  SandboxSetupVersionDecision,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import {
  sandboxSetupActionFailure,
  type SandboxSetupLastPress,
} from "./sandbox-setup-action-failure";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  SandboxSetupCardFooter,
  type SandboxSetupFooterAction,
  type SandboxSetupFooterActions,
  type SandboxSetupMessageKind,
} from "./sandbox-setup-card-footer";
import {
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  sandboxSetupSaverWords,
  sandboxSetupSentWords,
  sandboxSetupStaleNote,
  sandboxSetupVersionName,
  setupFixPrompt,
  setupUpdatePrompt,
  type SandboxSetupCheck,
} from "./sandbox-setup-card-model";
import { SandboxSetupMessageForm } from "./sandbox-setup-message-form";
import { SandboxSetupPastVersion } from "./sandbox-setup-past-version";
import { SavedSandboxSetup } from "./sandbox-setup-saved-setup";
import { SandboxSetupSentVersion } from "./sandbox-setup-sent-version";
import {
  SandboxSetupWithSourceChat,
  type SandboxSetupSourceChat,
} from "./sandbox-setup-source-chat";
import {
  SandboxSetupFailingBadge,
  SandboxSetupNotRunBadge,
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
  type SandboxSetupVersionPill,
} from "./sandbox-setup-version-card";
import {
  useSandboxSetupSaveFacts,
  type SandboxSetupSaveFacts,
} from "./use-sandbox-setup-save-facts";

interface SandboxSetupProposalCardProps {
  readonly environmentId: string;
  readonly versionId: string;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly source:
    | {
        readonly kind: "review";
        readonly settings: SandboxSetupSettings;
        /** Given by Settings' own dialog, which a decision closes. */
        readonly onDecided: (() => void) | undefined;
      }
    | {
        readonly kind: "transcript";
        /** The way to ask the bot that wrote it, where there is one. */
        readonly askFor:
          | ((target: SandboxSetupTarget) => AskSandboxSetupBot | undefined)
          | undefined;
      };
}

export function SandboxSetupProposalCard(props: SandboxSetupProposalCardProps) {
  const { environmentId, versionId, source } = props;
  const query = useSandboxSetupVersion(environmentId, versionId);
  const read = query.data;
  // The last answer stands through a failed read: "no setup here" keeps the
  // card away, "on" keeps it drawn with the failure beside it. A stamped
  // card is drawn only under an "on" answer; a review is opened from
  // settings that said on, so its first failure shows.
  if (read === undefined || read === null || !isSandboxSetupOn(read))
    return read === undefined && source.kind === "review" && query.isError ? (
      <SandboxSetupError operation="load" />
    ) : null;
  if (source.kind === "transcript")
    return (
      <TranscriptProposalCard
        {...props}
        read={read}
        versionFailed={query.isError}
      />
    );
  return (
    <ReadProposalCard
      {...props}
      read={read}
      settings={source.settings}
      readFailed={query.isError}
    />
  );
}

/**
 * Drawn once the version read has said setup is on, so it always draws: the
 * card from the settings answer, or its head alone while that answer is
 * missing or disagrees.
 */
function TranscriptProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly versionFailed: boolean;
  },
) {
  const settings = useSandboxSetupSettings({
    environmentId: props.environmentId,
    os: props.read.version.os,
  });
  const readFailed = props.versionFailed || settings.isError;
  if (
    settings.data !== undefined &&
    settings.data !== null &&
    isSandboxSetupOn(settings.data)
  )
    return (
      <ReadProposalCard
        {...props}
        settings={settings.data}
        readFailed={readFailed}
      />
    );
  return (
    <>
      <SandboxSetupVersionCard
        environmentId={props.environmentId}
        repositories={props.repositories}
        version={null}
        versionNumber={props.read.version.versionNumber}
        badge={null}
        note={null}
        message={null}
        lastRow={null}
        past={false}
        footer={null}
      />
      {readFailed ? <SandboxSetupError operation="load" /> : null}
    </>
  );
}

function ReadProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly settings: SandboxSetupSettings;
    /** A read behind this card failed after its last answer: one error line. */
    readonly readFailed: boolean;
  },
) {
  const { environmentId, read, source, settings } = props;
  const decidable = useSandboxSetupVersionAgrees(
    environmentId,
    props.versionId,
    settings.setup.enabled ? settings.setup.turnOnCount : null,
  );
  const failure = props.readFailed ? (
    <SandboxSetupError operation="load" />
  ) : null;
  if (!settings.setup.enabled) return failure;
  const { version, setup } = read;
  const evidence = "content" in version ? version : null;
  const repositories =
    source.kind === "review" &&
    evidence !== null &&
    evidence.proposalRepositories.length > 0
      ? evidence.proposalRepositories
      : props.repositories;
  if (source.kind === "review" && repositories.length === 0) return failure;
  if (version.state === "discarded" || version.replacedBy !== undefined)
    return (
      <>
        <SandboxSetupPastVersion
          environmentId={environmentId}
          version={version}
          evidence={evidence}
          repositories={repositories}
          turnOnCount={setup.turnOnCount}
          decidable={decidable}
          undoable={source.kind === "transcript"}
        />
        {failure}
      </>
    );
  if (version.state === "approved")
    return (
      <SavedSandboxSetup
        environmentId={environmentId}
        version={version}
        evidence={evidence}
        repositories={repositories}
        settings={settings}
        ask={askOf(source, { environmentId, os: version.os })}
        readFailed={props.readFailed}
      />
    );
  if (version.state === "ready" && source.kind === "review") return failure;
  return (
    <>
      <OpenProposal
        {...props}
        repositories={repositories}
        view={version}
        evidence={evidence}
        expectedState={version.state}
        decidable={decidable}
      />
      {failure}
    </>
  );
}

/** A proposal that can still be saved, by the viewer or by somebody else. */
function OpenProposal(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly settings: SandboxSetupSettings;
    readonly view: SandboxSetupVersionStatus;
    readonly evidence: SandboxSetupVersion | null;
    readonly expectedState: "ready" | "sent";
    readonly decidable: boolean;
  },
) {
  const { settings, source, view, evidence } = props;
  const { turnOnCount } = props.read.setup;
  const part = sendingPart(settings, view);
  // Once the setup has changed nobody can save it, so it waits for no one.
  if (part === "waits" && source.kind === "transcript" && view.current)
    return (
      <SandboxSetupSentVersion
        environmentId={props.environmentId}
        version={view}
        evidence={evidence}
        repositories={props.repositories}
        turnOnCount={turnOnCount}
        decidable={props.decidable}
        savers={settings.savers}
      />
    );
  const decision = (sourceChat: SandboxSetupSourceChat | null) => (
    <SandboxSetupProposalDecision
      {...props}
      canEdit={settings.canEdit}
      part={part}
      savers={settings.savers}
      sourceChat={sourceChat}
      approved={settings.approved}
      turnOnCount={turnOnCount}
      inUseId={settings.running?.versionId ?? null}
    />
  );
  // In the transcript the reader is in that chat already.
  return part === "receives" &&
    source.kind === "review" &&
    evidence !== null ? (
    <SandboxSetupWithSourceChat version={evidence}>
      {decision}
    </SandboxSetupWithSourceChat>
  ) : (
    decision(null)
  );
}

/**
 * The viewer's part in sending a proposal on: they can send it (`sends`), it
 * waits for somebody else (`waits`), or it waits for them (`receives`). `null`
 * where they can save it themselves, and under an account service that takes
 * no note and no decline, whose answers lack both fields read here.
 */
type SendingPart = "sends" | "waits" | "receives" | null;

function sendingPart(
  settings: SandboxSetupSettings,
  version: SandboxSetupVersionStatus,
): SendingPart {
  if (version.state === "sent" && version.sentAt !== undefined)
    return settings.canEdit ? "receives" : "waits";
  return version.state === "ready" && settings.savers !== undefined
    ? "sends"
    : null;
}

interface ProposalDecisionProps extends SandboxSetupProposalCardProps {
  readonly view: SandboxSetupVersionStatus;
  readonly evidence: SandboxSetupVersion | null;
  readonly canEdit: boolean;
  readonly part: SendingPart;
  readonly savers: SandboxSetupSettings["savers"];
  /** The chat a proposal sent to the viewer comes from, if they can open it. */
  readonly sourceChat: SandboxSetupSourceChat | null;
  /** The setup that is saved now. */
  readonly approved: SandboxSetupSettings["approved"];
  readonly expectedState: "ready" | "sent";
  /** The version read's generation, the one a decision is submitted at. */
  readonly turnOnCount: number;
  /**
   * Whether the Settings read is at that generation too. Each read polls on
   * its own, so after setup is turned off and on they can disagree for a
   * poll; a decision is offered only once they agree, whichever answered
   * first, and the pill never reads the Settings generation.
   */
  readonly decidable: boolean;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
}

function SandboxSetupProposalDecision(props: ProposalDecisionProps) {
  const { environmentId, view, evidence, part } = props;
  const action = useSandboxSetupVersionAction(
    environmentId,
    props.versionId,
    props.turnOnCount,
  );
  const mine = props.canEdit && evidence !== null;
  const standing = proposalStanding({
    current: view.current,
    refused: cardPress(action, view)?.refusal?.code ?? null,
    sent: props.expectedState === "sent",
    // Without a decline, a sent proposal is decided where it is reviewed, not
    // where it was made.
    decidesHere:
      mine && (part === "receives" || props.source.kind === "review"),
  });
  const changed = standing === "changed";
  const stale = useStaleReason(changed ? evidence : null, props.approved);
  const sentNote = useSentNote(
    part === "receives" ? evidence : null,
    props.sourceChat,
  );
  const failing =
    evidence === null ? [] : sandboxSetupFailingChecks(evidence.content);
  return (
    <SandboxSetupVersionCard
      environmentId={environmentId}
      repositories={props.repositories}
      version={evidence}
      versionNumber={view.versionNumber}
      badge={
        <DecisionBadge
          standing={standing}
          failing={failing.length}
          notRun={
            evidence === null
              ? 0
              : sandboxSetupChecksNotRun(evidence.content).length
          }
          decision={decisionPill(mine, part)}
        />
      }
      note={changed ? changedNote(stale?.note ?? null, sentNote) : sentNote}
      message={null}
      past={false}
      lastRow={null}
      footer={
        <ProposalFooter
          {...props}
          changed={changed}
          savedByViewer={stale?.byViewer === true}
          failing={failing}
        />
      }
    />
  );
}

function ProposalFooter(
  props: ProposalDecisionProps & {
    readonly changed: boolean;
    /** The setup that made this one stale is the viewer's own. */
    readonly savedByViewer: boolean;
    readonly failing: readonly SandboxSetupCheck[];
  },
) {
  const { environmentId, versionId, turnOnCount, view, evidence } = props;
  const { source, expectedState, changed, part } = props;
  const { userId } = useSandboxSetupIdentity();
  const action = useSandboxSetupVersionAction(
    environmentId,
    versionId,
    turnOnCount,
  );
  const { ask, asked, askOffReason, needsDraft } = useAskSetupBot(
    source,
    props.failing,
    {
      environmentId,
      os: view.os,
    },
  );
  const { openSetup } = useSandboxSetupEnvironment(
    environmentId,
    evidence !== null && (changed || needsDraft),
  );
  const onSave = useSaveFacts(props, changed);
  const [form, setForm] = useState<{
    readonly kind: SandboxSetupMessageKind;
    readonly open: boolean;
  } | null>(null);
  const isTranscript = source.kind === "transcript";
  const onDecided = isTranscript ? undefined : source.onDecided;
  const act = (decision: SandboxSetupVersionDecision) => {
    const press = { ...decision, sentAt: view.sentAt };
    action.mutate(press, {
      onSuccess: ({ kind }) => {
        if (kind === "approved" || kind === "discarded" || kind === "declined")
          onDecided?.();
      },
    });
  };
  const version = { versionId, turnOnCount };
  const send = (note: string) =>
    act({
      ...version,
      action: "send",
      expectedState: "ready",
      note: note === "" ? undefined : note,
    });
  const actions =
    evidence === null
      ? noActions
      : proposalActions({
          editable: props.canEdit,
          ready: expectedState === "ready",
          mayDiscard: canDiscardProposal(
            expectedState,
            props.canEdit,
            isTranscript ? view.sender?.userId : undefined,
            userId,
          ),
          decidable: props.decidable,
          changed,
          failing: props.failing,
          pending: action.isPending,
          pendingAction: action.pendingAction,
          decide: (intent) =>
            intent === "send"
              ? send("")
              : act({ ...version, action: intent, expectedState }),
          part,
          openForm: (kind) => setForm({ kind, open: true }),
          sourceChat: props.sourceChat,
          ask,
          asked,
          askOffReason,
          openSetup: onDecided === undefined ? openSetup : null,
          savedByViewer: props.savedByViewer,
        });
  const to = offersForm(actions, "send")
    ? sandboxSetupSaverWords(props.savers)
    : null;
  return (
    <SandboxSetupCardFooter
      actions={actions}
      message={decisionFailure(cardPress(action, view), part)}
      onSave={onSave}
      to={to}
      closedForm={form?.open === false ? form.kind : null}
      onFocusReturned={() => setForm(null)}
      form={
        form?.open === true && offersForm(actions, form.kind) ? (
          <ProposalMessageForm
            kind={form.kind}
            to={to}
            sender={view.sender?.displayName ?? null}
            working={action.isPending}
            onSend={send}
            onDecline={(reason) =>
              act({ ...version, action: "decline-version", reason })
            }
            onCancel={() => setForm({ kind: form.kind, open: false })}
          />
        ) : null
      }
    />
  );
}

/** What saving the proposal sets off; `null` while it cannot be saved or sent. */
function useSaveFacts(
  props: ProposalDecisionProps,
  changed: boolean,
): SandboxSetupSaveFacts | null {
  const { view, canEdit } = props;
  const { userId } = useSandboxSetupIdentity();
  const offered = isOffered({
    changed,
    decidable: props.decidable,
    editable: canEdit,
    ready: props.expectedState === "ready",
  });
  const received =
    props.part === "receives" &&
    (userId === null || view.sender?.userId !== userId);
  return useSandboxSetupSaveFacts({
    environmentId: props.environmentId,
    os: view.os,
    proposed: offered ? props.evidence : null,
    inUseId: props.inUseId,
    saves: canEdit,
    receivedFrom: received ? (view.sender?.displayName ?? "the sender") : null,
  });
}

function ProposalMessageForm(props: {
  readonly kind: SandboxSetupMessageKind;
  readonly to: string | null;
  readonly sender: string | null;
  readonly working: boolean;
  readonly onSend: (note: string) => void;
  readonly onDecline: (reason: string) => void;
  readonly onCancel: () => void;
}) {
  const { working, onCancel } = props;
  return props.kind === "send" ? (
    <SandboxSetupMessageForm
      label={`Note to ${props.to ?? "the people who can save this setup"} (optional)`}
      hint={null}
      submit="Send"
      optional
      working={working}
      onSubmit={props.onSend}
      onCancel={onCancel}
    />
  ) : (
    <SandboxSetupMessageForm
      label="Reason for declining"
      hint={`${props.sender ?? "The sender"} will see it. You cannot undo this.`}
      submit="Decline"
      optional={false}
      working={working}
      onSubmit={props.onDecline}
      onCancel={onCancel}
    />
  );
}

/** What the sender of a proposal says of it, or `null` for no such proposal. */
function useSentNote(
  sent: SandboxSetupVersion | null,
  chat: SandboxSetupSourceChat | null,
): string | null {
  const { userId } = useSandboxSetupIdentity();
  const when = useSetupTime(sent?.sentAt);
  return sent === null
    ? null
    : sandboxSetupSentWords({
        version: sent,
        mine: userId !== null && sent.sender?.userId === userId,
        when,
        chat: chat?.name ?? null,
      });
}

function changedNote(stale: string | null, sent: string | null): string {
  const changed =
    stale ??
    "The setup changed since this was written, so it cannot be saved as it is.";
  return sent === null ? changed : `${changed}\n${sent}`;
}

/**
 * Who saved the setup that made `stale` stale, and when; `null` where that is
 * not known, or for a proposal written before versions were counted.
 */
function useStaleReason(
  stale: SandboxSetupVersion | null,
  approved: SandboxSetupSettings["approved"],
): { readonly note: string; readonly byViewer: boolean } | null {
  const { userId } = useSandboxSetupIdentity();
  const name = sandboxSetupVersionName(stale?.versionNumber);
  const saved =
    stale === null || stale.baseVersionId === approved?.versionId
      ? null
      : approved;
  const when = useSetupTime(saved?.approvedAt);
  if (stale === null || name === null || saved === null || when === null)
    return null;
  const { approver } = saved;
  const byViewer = approver !== null && approver.userId === userId;
  return {
    note: sandboxSetupStaleNote({
      name,
      savedBy: byViewer ? "You" : (approver?.displayName ?? "Someone"),
      when,
      compares: stale.baseScript !== null,
    }),
    byViewer,
  };
}

function askOf(
  source: SandboxSetupProposalCardProps["source"],
  target: SandboxSetupTarget,
): AskSandboxSetupBot | undefined {
  return source.kind === "transcript" ? source.askFor?.(target) : undefined;
}

/** Asks the bot once: a second press while it works would only repeat it. */
function useAskSetupBot(
  source: SandboxSetupProposalCardProps["source"],
  failing: readonly SandboxSetupCheck[],
  target: SandboxSetupTarget,
): {
  readonly ask: ((prompt: string) => void) | undefined;
  readonly asked: boolean;
  readonly needsDraft: boolean;
  /** Why the bot can't be asked right now, or `null`. */
  readonly askOffReason: string | null;
} {
  const [asked, setAsked] = useState(false);
  const ask = askOf(source, target);
  return {
    ask:
      ask === undefined
        ? undefined
        : (prompt) => {
            const answer = ask.send(prompt, null);
            if (typeof answer === "string") setAsked(answer === "taken");
            else void answer.then((given) => setAsked(given === "taken"));
          },
    asked,
    needsDraft:
      failing.length > 0 &&
      source.kind === "transcript" &&
      source.askFor !== undefined &&
      ask === undefined,
    askOffReason: ask?.offReason ?? null,
  };
}

/** What stands between a proposal and its decision, or `null` for nothing. */
type ProposalStanding = "changed" | "waiting" | null;

function proposalStanding(input: {
  readonly current: boolean;
  readonly refused: string | null;
  readonly sent: boolean;
  readonly decidesHere: boolean;
}): ProposalStanding {
  if (!input.current || input.refused === "setup_out_of_date") return "changed";
  if (input.refused === "setup_waiting") return "waiting";
  return input.sent && !input.decidesHere ? "waiting" : null;
}

/** Whether Save or Send is on offer: discarding a proposal sets nothing off. */
function isOffered(input: {
  readonly changed: boolean;
  readonly decidable: boolean;
  readonly editable: boolean;
  readonly ready: boolean;
}): boolean {
  return !input.changed && input.decidable && (input.editable || input.ready);
}

const noActions: SandboxSetupFooterActions = {
  primary: null,
  secondary: null,
  openChat: null,
  discard: null,
};

function offersForm(
  { primary, secondary, discard }: SandboxSetupFooterActions,
  kind: SandboxSetupMessageKind,
): boolean {
  return [primary, secondary, discard].some((action) => action?.opens === kind);
}

/**
 * The last press, where it was made on this card. A version's line shares the
 * state of its actions, and says itself what became of an Undo or a Take back.
 * A press about an earlier Send of the version says nothing of this one.
 */
function cardPress(
  action: SandboxSetupLastPress & { readonly lastSentAt: string | undefined },
  { sentAt }: SandboxSetupVersionStatus,
): SandboxSetupLastPress | null {
  return action.lastAction === "restore" ||
    action.lastAction === "take-back" ||
    action.lastSentAt !== sentAt
    ? null
    : action;
}

function decisionFailure(
  press: SandboxSetupLastPress | null,
  part: SendingPart,
): ReactNode {
  if (press === null) return null;
  switch (press.lastAction) {
    case "decline-version":
      return sandboxSetupActionFailure(press, "decline");
    case "send":
      return sandboxSetupActionFailure(
        press,
        part === "sends" ? "send" : "save",
      );
    default:
      return sandboxSetupActionFailure(press, "save");
  }
}

function decisionPill(
  mine: boolean,
  part: SendingPart,
): SandboxSetupVersionPill | null {
  if (mine) return "decide";
  return part === "sends" ? "sendable" : null;
}

function DecisionBadge(props: {
  readonly standing: ProposalStanding;
  readonly failing: number;
  readonly notRun: number;
  /** Whose decision it waits for, or `null` where that is not said. */
  readonly decision: SandboxSetupVersionPill | null;
}) {
  if (props.standing !== null)
    return <SandboxSetupVersionBadge pill={props.standing} />;
  if (props.failing > 0)
    return <SandboxSetupFailingBadge count={props.failing} />;
  if (props.notRun > 0) return <SandboxSetupNotRunBadge count={props.notRun} />;
  return props.decision === null ? null : (
    <SandboxSetupVersionBadge pill={props.decision} />
  );
}

function canDiscardProposal(
  expectedState: "ready" | "sent",
  canEdit: boolean,
  senderId: string | undefined,
  viewerId: string | null,
): boolean {
  return (
    expectedState === "ready" ||
    canEdit ||
    (viewerId !== null && senderId === viewerId)
  );
}

function proposalActions(input: {
  readonly editable: boolean;
  readonly ready: boolean;
  readonly mayDiscard: boolean;
  readonly decidable: boolean;
  readonly changed: boolean;
  readonly failing: readonly SandboxSetupCheck[];
  readonly pending: boolean;
  readonly pendingAction: SandboxSetupVersionIntent | undefined;
  readonly decide: (intent: "approve" | "send" | "discard") => void;
  readonly part: SendingPart;
  readonly openForm: (kind: SandboxSetupMessageKind) => void;
  readonly sourceChat: SandboxSetupSourceChat | null;
  readonly ask: ((prompt: string) => void) | undefined;
  /** The bot has been asked, and one message is enough. */
  readonly asked: boolean;
  readonly askOffReason: string | null;
  readonly openSetup: (() => void) | null;
  readonly savedByViewer: boolean;
}): SandboxSetupFooterActions {
  const { changed, failing, pending, ask, openSetup, sourceChat } = input;
  const decision = (
    label: string,
    intent: "approve" | "send" | "discard",
  ): SandboxSetupFooterAction => ({
    label,
    onPress: () => input.decide(intent),
    working: input.pendingAction === intent,
    disabled: pending,
    offReason: null,
    opens: null,
  });
  const formFor = (
    label: string,
    kind: SandboxSetupMessageKind,
  ): SandboxSetupFooterAction => ({
    label,
    onPress: () => input.openForm(kind),
    working: false,
    disabled: pending,
    offReason: null,
    opens: kind,
  });
  const askFor = (
    label: string,
    prompt: string,
  ): SandboxSetupFooterAction | null =>
    ask === undefined
      ? null
      : {
          label,
          onPress: () => ask(prompt),
          working: false,
          disabled: pending || input.asked,
          offReason: pending || input.asked ? null : input.askOffReason,
          opens: null,
        };
  const go = (
    label: string,
    onPress: () => void,
  ): SandboxSetupFooterAction => ({
    label,
    onPress,
    working: false,
    disabled: false,
    offReason: null,
    opens: null,
  });
  const openChat =
    sourceChat === null ? null : go("Open the chat", sourceChat.open);
  const turnDown =
    input.part === "receives"
      ? formFor("Decline", "decline-version")
      : decision("Discard", "discard");
  const discard = input.mayDiscard && input.decidable ? turnDown : null;
  if (changed)
    return {
      primary: askFor("Ask the bot to update", setupUpdatePrompt),
      secondary:
        openSetup === null
          ? null
          : go(
              input.savedByViewer
                ? "See what you saved"
                : "See what they saved",
              openSetup,
            ),
      openChat,
      discard,
    };
  if (!input.decidable || !(input.editable || input.ready))
    return { primary: null, secondary: null, openChat, discard };
  const send =
    input.part === "sends"
      ? formFor("Send for saving", "send")
      : decision("Send", "send");
  if (failing.length === 0)
    return {
      primary: input.editable ? decision("Save", "approve") : send,
      secondary: null,
      openChat,
      discard,
    };
  return {
    primary: askFor("Ask the bot to fix", setupFixPrompt(failing)),
    secondary: input.editable ? decision("Save anyway", "approve") : send,
    openChat,
    discard,
  };
}
