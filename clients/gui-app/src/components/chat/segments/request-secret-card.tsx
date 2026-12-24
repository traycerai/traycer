import { useId, useRef, useState, type ReactNode } from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import type {
  ChatRequestSecret,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  SettledFacts,
  UndeliveredNotice,
} from "@/components/chat/segments/request-question-card";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { requestCardFindUnitId } from "@/components/chat/segments/request-card-text";
import { useRequestAnswerDownLink } from "@/components/chat/segments/request-answer-links";
import {
  RequestAsk,
  RequestShell,
  RequestWhy,
} from "@/components/chat/segments/request-shell";
import {
  outcomeLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import {
  useRequestSession,
  type RequestSession,
} from "@/components/chat/segments/use-request-session";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import { cn } from "@/lib/utils";

/**
 * A secret the agent asked the person to save, drawn where its tool call
 * sits. Open, it is the request shell, where the owner types the value and
 * saves it, or skips; settled, the same bubble closed to one row, opening to
 * the card frozen with Save or Skip marked. The value
 * lives only in the open card's field until it is sent: the stamp and the
 * live request carry the name and the reason, never the value.
 */
export function RequestSecretCard(props: {
  readonly stamp: ChatRequestStamp;
  readonly secret: ChatRequestSecret;
  /** When the agent asked, from its call; `null` when the record does not say. */
  readonly askedAt: number | null;
}): ReactNode {
  const { stamp, secret } = props;
  const session = useRequestSession(stamp.requestId, "secret");
  const settlement = stamp.settlement ?? session.settlement;
  if (settlement === null) {
    return (
      <OpenSecretCard
        requestId={stamp.requestId}
        secret={secret}
        session={session}
        askedAt={props.askedAt}
      />
    );
  }
  return (
    <SettledSecretCard
      requestId={stamp.requestId}
      secret={secret}
      settlement={settlement}
      session={session}
    />
  );
}

/**
 * The settled card, frozen: the name, a masked field that never holds the
 * value, and Save or Skip marked.
 */
function SettledSecretCard(props: {
  readonly requestId: string;
  readonly secret: ChatRequestSecret;
  readonly settlement: ChatRequestSettlement;
  readonly session: RequestSession<"secret">;
}): ReactNode {
  const { secret, settlement, session } = props;
  const look = outcomeLook(settlement.outcome);
  const answerLink = useRequestAnswerDownLink(props.requestId, settlement);
  const saved = settlement.outcome === "provided";
  const skipped = settlement.outcome === "declined";
  const detailed = !useCourierSkin();
  const find = useCardFind(props.requestId);
  return (
    <RequestShell
      find={find}
      label="Secret request from the agent"
      kind="Secret"
      askedAt={null}
      aside={null}
      settled={{
        icon: look.icon,
        tone: look.tone,
        verdict: look.verdict,
        subject: secret.name,
        mono: true,
        at: settlement.at,
        answerLink,
        notice: (
          <UndeliveredNotice
            requestId={props.requestId}
            undelivered={session.live !== null}
            session={session}
          />
        ),
        facts: detailed ? (
          <SettledFacts settlement={settlement} session={session} />
        ) : null,
      }}
      footer={
        <>
          <Button
            type="button"
            size="sm"
            variant="default"
            className={cn(
              REQUEST_PRIMARY_TARGET,
              saved && "disabled:opacity-100",
            )}
            disabled
          >
            {saved ? <Check aria-hidden /> : null}
            {saved ? "Saved" : "Save"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              REQUEST_END_TARGET,
              skipped && "disabled:opacity-100",
            )}
            disabled
          >
            {skipped ? <Check aria-hidden /> : null}
            {skipped ? "Skipped" : "Skip"}
          </Button>
        </>
      }
    >
      <SecretAsk requestId={props.requestId} secret={secret} />
      <Input
        variant="inset"
        type="password"
        aria-label={`Value for ${secret.name}`}
        placeholder="Value"
        // Never the value: a fixed mask when one was saved.
        value={saved ? SAVED_MASK : ""}
        readOnly
        disabled
      />
    </RequestShell>
  );
}

const SAVED_MASK = "••••••••••••";

/** What a secret card asks: the name, and the agent's reason. */
function SecretAsk(props: {
  readonly requestId: string;
  readonly secret: ChatRequestSecret;
}): ReactNode {
  const { requestId, secret } = props;
  return (
    <>
      <RequestAsk>
        The agent needs{" "}
        <span
          data-chat-find-unit={requestCardFindUnitId(requestId, "asked")}
          className="font-mono text-code-sm [overflow-wrap:anywhere]"
        >
          {secret.name}
        </span>
      </RequestAsk>
      {secret.reason.length === 0 ? null : (
        <RequestWhy>
          <span
            data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
          >
            {secret.reason}
          </span>
        </RequestWhy>
      )}
    </>
  );
}

/**
 * The open card. The field's value is this component's own state, so it is
 * gone once the request settles and the card folds; a save the host refused
 * keeps it for another try.
 */
function OpenSecretCard(props: {
  readonly requestId: string;
  readonly secret: ChatRequestSecret;
  readonly session: RequestSession<"secret">;
  readonly askedAt: number | null;
}): ReactNode {
  const { requestId, secret, session } = props;
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [pressed, setPressed] = useState<"save" | "skip" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const live = session.live;
  const find = useCardFind(requestId);
  // Per card, not per request: two tiles can show the same request.
  const formId = useId();
  const provide = (next: string | null): void => {
    setPressed(next === null ? "skip" : "save");
    session.provideRequestSecret(requestId, next);
  };
  const spinner = (press: "save" | "skip"): ReactNode =>
    session.busy && pressed === press ? (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    ) : null;
  const canAnswer = live !== null && session.isOwner && session.supported;
  let footer: ReactNode = null;
  if (live !== null && !session.isOwner) {
    footer = (
      <RequestWhy>
        Only {session.ownerName ?? "the chat owner"} can answer this.
      </RequestWhy>
    );
  } else if (canAnswer) {
    footer = (
      <>
        <Button
          type="submit"
          form={formId}
          size="sm"
          variant="default"
          className={REQUEST_PRIMARY_TARGET}
          disabled={session.busy}
        >
          Save
          {spinner("save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={REQUEST_END_TARGET}
          disabled={session.busy}
          onClick={() => provide(null)}
        >
          Skip
          {spinner("skip")}
        </Button>
      </>
    );
  }
  return (
    <RequestShell
      find={find}
      label="Secret request from the agent"
      kind="Secret"
      askedAt={props.askedAt}
      aside={null}
      footer={footer}
      settled={null}
    >
      <SecretAsk requestId={props.requestId} secret={secret} />
      {canAnswer ? (
        <form
          id={formId}
          className="flex min-w-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (session.busy) return;
            // Nothing to save yet: the field is where the value goes.
            if (value.length === 0) {
              field.current?.focus();
              return;
            }
            provide(value);
          }}
        >
          <Input
            variant="inset"
            ref={field}
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            aria-label={`Value for ${secret.name}`}
            placeholder="Value"
            value={value}
            disabled={session.busy}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={shown ? "Hide value" : "Show value"}
            aria-pressed={shown}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </Button>
        </form>
      ) : null}
      {canAnswer ? <RequestWhy>Saved to Settings › Secrets.</RequestWhy> : null}
    </RequestShell>
  );
}
