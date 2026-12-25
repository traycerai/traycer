import { type ReactNode, useContext, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRequestInput,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { settledFieldValue } from "@/components/chat/segments/request-question-values";
import { selection } from "../../Chrome";
import { Markdown } from "../../Markdown";
import { useTranscript, useTranscriptState } from "../context";
import {
  answerOf,
  draftFromValue,
  isAnswered,
  questionSummary,
  type RequestField,
  toggled,
  withOther,
} from "./answers";
import { AnswerEditor } from "./AnswerEditor";
import { Group, Option, Separator } from "./choices";
import { InterruptNow, SettledFacts, Undelivered } from "./delivery";
import {
  Ask,
  Buttons,
  CardButton,
  commit,
  OpenCard,
  refused,
  SettledCard,
  useCardColors,
  type Verdict,
  verdictOf,
  Why,
} from "./kit";
import { useOwnerName } from "./people";
import { Pager } from "./Pager";
import { AnswerPlacements, useAnswerLink } from "./placements";
import {
  type FieldDraft,
  type RequestSession,
  updateDraft,
  useRequest,
} from "./session";

const placeholder = "Type your answer…";

/** A question an agent raised: takes an answer while open, then folds up. */
export function QuestionCard({
  stamp,
  askedAt,
}: {
  stamp: ChatRequestStamp;
  askedAt: number | null;
}) {
  const request = useRequest(stamp.requestId, "input");
  const input = stamp.input;
  if (input === null || input.fields.length === 0) return null;
  const settlement = stamp.settlement ?? request.settlement;
  return settlement === null ? (
    <OpenQuestion
      requestId={stamp.requestId}
      input={input}
      request={request}
      askedAt={askedAt}
    />
  ) : (
    <SettledQuestion
      requestId={stamp.requestId}
      input={input}
      request={request}
      settlement={settlement}
    />
  );
}

function OpenQuestion({
  requestId,
  input,
  request,
  askedAt,
}: {
  requestId: string;
  input: ChatRequestInput;
  request: RequestSession<"input">;
  askedAt: number | null;
}) {
  const { holdPlace } = useTranscript();
  const ownerName = useOwnerName();
  const [asked, setAsked] = useState(0);
  const [pressed, setPressed] = useState<"send" | "skip" | null>(null);
  const { live, draft, session } = request;
  const page = Math.min(asked, input.fields.length - 1);
  const field = input.fields[page];
  const paged = input.fields.length > 1;
  const last = page === input.fields.length - 1;
  const mayAnswer =
    live !== null &&
    request.supported &&
    (request.isOwner || live.responders === "members");
  const disabled = !mayAnswer || request.busy;
  const draftOf = (one: RequestField): FieldDraft =>
    draft !== null && Object.hasOwn(draft.fields, one.fieldId)
      ? draft.fields[one.fieldId]
      : draftFromValue(one, null);
  const answers = input.fields.map((one) => ({
    fieldId: one.fieldId,
    value: answerOf(one, draftOf(one)),
  }));
  const send = (list: typeof answers | null) => {
    commit();
    setPressed(list === null ? "skip" : "send");
    const sent = session?.store.getState().requestAnswer(requestId, list);
    if (sent === null || sent === undefined) {
      refused();
      return;
    }
    updateDraft(requestId, (current) => ({ ...current, sent: true }));
  };
  const turn = (next: number) => {
    selection();
    holdPlace();
    setAsked(next);
  };
  const waitsOnOwner =
    live !== null && !request.isOwner && live.responders === "owner";
  return (
    <OpenCard
      label="Question from the agent"
      kind="Question"
      waiting={!waitsOnOwner}
      at={askedAt}
      aside={
        paged ? (
          <Pager page={page} count={input.fields.length} turn={turn} />
        ) : null
      }
      footer={
        waitsOnOwner ? (
          <Why>{`Only ${ownerName ?? "the chat owner"} can answer this.`}</Why>
        ) : (
          <Buttons
            main={
              last ? (
                <CardButton
                  label={paged ? "Send answers" : "Send answer"}
                  look="primary"
                  symbol={null}
                  busy={request.busy && pressed === "send"}
                  disabled={
                    disabled || !answers.every((one) => isAnswered(one.value))
                  }
                  press={() => send(answers)}
                />
              ) : (
                <CardButton
                  label="Next"
                  look="primary"
                  symbol={null}
                  busy={false}
                  disabled={disabled}
                  press={() => turn(page + 1)}
                />
              )
            }
            others={
              <CardButton
                label={paged ? "Skip all" : "Skip"}
                look="plain"
                symbol={null}
                busy={request.busy && pressed === "skip"}
                disabled={disabled}
                press={() => send(null)}
              />
            }
          />
        )
      }
    >
      <Ask>{input.title ?? field.label}</Ask>
      <FieldControl
        key={field.fieldId}
        id={`${requestId}:${field.fieldId}`}
        field={field}
        showLabel={input.title !== null}
        draft={draftOf(field)}
        disabled={disabled}
        change={(next) =>
          updateDraft(requestId, (current) => ({
            ...current,
            fields: { ...current.fields, [field.fieldId]: next },
          }))
        }
      />
    </OpenCard>
  );
}

function FieldControl({
  id,
  field,
  showLabel,
  draft,
  disabled,
  change,
}: {
  id: string;
  field: RequestField;
  showLabel: boolean;
  draft: FieldDraft;
  disabled: boolean;
  change: (next: FieldDraft) => void;
}) {
  const colors = useCardColors();
  const { holdPlace } = useTranscript();
  // The field opens for typing when the person picks it, never because a card
  // with a typed answer scrolled into view.
  const [picked, setPicked] = useState(false);
  const edit = (content: JsonContent, text: string) =>
    change({ ...draft, content, text });
  let control: ReactNode;
  if (field.type === "text") {
    control = (
      <AnswerEditor
        id={id}
        label={field.label}
        text={draft.text}
        content={draft.content}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={false}
        change={edit}
      />
    );
  } else {
    const several = field.type === "multiChoice";
    control = (
      <>
        <Group>
          {field.options.map((option, index) => (
            <View key={option.id}>
              {index === 0 ? null : <Separator />}
              <Option
                label={option.label}
                description={option.description}
                preview={option.preview}
                selected={draft.optionIds.includes(option.id)}
                several={several}
                recommended={field.pick?.optionIds.includes(option.id) === true}
                disabled={disabled}
                press={() => {
                  if (draft.otherSelected && !several) holdPlace();
                  change(toggled(field, draft, option.id));
                }}
              />
            </View>
          ))}
          {field.allowsCustomAnswer ? (
            <>
              <Separator />
              <Option
                label="Other"
                description={null}
                preview={null}
                selected={draft.otherSelected}
                several={several}
                recommended={field.pick !== null && field.pick.text !== null}
                disabled={disabled}
                press={() => {
                  holdPlace();
                  if (several && draft.otherSelected) {
                    change({ ...draft, otherSelected: false });
                    return;
                  }
                  setPicked(true);
                  change(withOther(field, draft));
                }}
              />
            </>
          ) : null}
        </Group>
        {field.allowsCustomAnswer && draft.otherSelected ? (
          <AnswerEditor
            id={id}
            label="Other"
            text={draft.text}
            content={draft.content}
            placeholder={placeholder}
            disabled={disabled}
            autoFocus={picked}
            change={edit}
          />
        ) : null}
      </>
    );
  }
  return (
    <View style={styles.stack}>
      {showLabel ? (
        <Text style={[styles.label, { color: colors.text }]}>
          {field.label}
        </Text>
      ) : null}
      {field.details === null ? null : (
        <Markdown
          text={field.details}
          size="compact"
          tone="received"
          selectable
        />
      )}
      {control}
      {field.pick === null || field.pick.text === null ? null : (
        <Why>{`Recommended: ${field.pick.text}`}</Why>
      )}
    </View>
  );
}

type Delivery = "queued" | "delivered" | null;

function useOutcome(
  requestId: string,
  settlement: ChatRequestSettlement,
  request: RequestSession<"input">,
): { verdict: Verdict; delivery: Delivery } {
  const placement = useContext(AnswerPlacements).get(requestId);
  const verdict = verdictOf(settlement.outcome);
  if (settlement.outcome !== "answered") return { verdict, delivery: null };
  if (
    request.toldAt !== null ||
    placement === "adjacent" ||
    placement === "apart"
  )
    return {
      verdict: { ...verdict, words: "Delivered" },
      delivery: "delivered",
    };
  if (request.live !== null)
    return {
      verdict: {
        symbol: { name: "clock", fallback: "clock" },
        tone: "muted",
        words: "Answer queued",
      },
      delivery: "queued",
    };
  return {
    verdict:
      settlement.by === "owner" && request.isOwner
        ? verdict
        : { ...verdict, words: "Answered" },
    delivery: null,
  };
}

function SettledQuestion({
  requestId,
  input,
  request,
  settlement,
}: {
  requestId: string;
  input: ChatRequestInput;
  request: RequestSession<"input">;
  settlement: ChatRequestSettlement;
}) {
  const { focused } = useTranscriptState();
  const ownerName = useOwnerName();
  const link = useAnswerLink(requestId, settlement);
  const { verdict, delivery } = useOutcome(requestId, settlement, request);
  const owner = ownerName ?? "The chat owner";
  const byPerson = settlement.by === "owner" || settlement.by === "member";
  const preempted = request.draft !== null && !request.draft.sent && byPerson;
  const winner =
    settlement.by !== "owner" ? "A teammate" : request.isOwner ? "You" : owner;
  return (
    <SettledCard
      label="Question from the agent"
      kind="Question"
      verdict={verdict}
      subject={questionSummary(input, settlement, delivery !== null)}
      mono={false}
      at={settlement.at}
      link={link}
      notice={
        <>
          {preempted ? (
            <View style={styles.notice}>
              <Why>{`${winner} answered this a moment ago. Your answer was not sent.`}</Why>
            </View>
          ) : null}
          <Undelivered
            requestId={requestId}
            undelivered={
              settlement.outcome !== "answered" && request.live !== null
            }
            request={request}
          />
        </>
      }
    >
      {input.title === null ? null : <Ask>{input.title}</Ask>}
      {input.fields.map((field) => (
        <Frozen key={field.fieldId} field={field} settlement={settlement} />
      ))}
      <OutcomeLine
        settlement={settlement}
        isOwner={request.isOwner}
        owner={owner}
      />
      {delivery === "queued" ? (
        <View style={styles.queued}>
          <Why>
            {request.running
              ? "Your answer will be sent after this step."
              : "Your answer is waiting for the agent."}
          </Why>
          <InterruptNow requestId={requestId} request={request} />
        </View>
      ) : null}
      {focused ? null : (
        <SettledFacts
          settlement={settlement}
          isOwner={request.isOwner}
          ownerName={ownerName}
          toldAt={request.toldAt}
        />
      )}
    </SettledCard>
  );
}

/** One field of a settled question, with what was chosen ticked. */
function Frozen({
  field,
  settlement,
}: {
  field: RequestField;
  settlement: ChatRequestSettlement;
}) {
  const colors = useCardColors();
  const draft = draftFromValue(field, settledFieldValue(settlement, field));
  return (
    <View style={styles.stack}>
      <Text style={[styles.label, { color: colors.text }]}>{field.label}</Text>
      {field.details === null ? null : (
        <Markdown
          text={field.details}
          size="compact"
          tone="received"
          selectable
        />
      )}
      {field.options.length === 0 ? null : (
        <Group>
          {field.options.map((option, index) => (
            <View key={option.id}>
              {index === 0 ? null : <Separator />}
              <Option
                label={option.label}
                description={option.description}
                preview={option.preview}
                selected={draft.optionIds.includes(option.id)}
                several={field.type === "multiChoice"}
                recommended={field.pick?.optionIds.includes(option.id) === true}
                disabled
                press={() => undefined}
              />
            </View>
          ))}
        </Group>
      )}
      {draft.text.length === 0 ? null : (
        <Text selectable style={[styles.typed, { color: colors.text }]}>
          {draft.text}
        </Text>
      )}
    </View>
  );
}

function OutcomeLine({
  settlement,
  isOwner,
  owner,
}: {
  settlement: ChatRequestSettlement;
  isOwner: boolean;
  owner: string;
}) {
  if (settlement.outcome === "withdrawn")
    return <Why>The agent no longer needs an answer.</Why>;
  if (settlement.outcome !== "skipped") return null;
  if (settlement.by === "owner")
    return <Why>{isOwner ? "You skipped it." : `${owner} skipped it.`}</Why>;
  return settlement.by === "member" ? <Why>A teammate skipped it.</Why> : null;
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  label: { fontSize: 17, lineHeight: 22 },
  typed: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  notice: { paddingBottom: 12 },
  queued: { gap: 10 },
});
