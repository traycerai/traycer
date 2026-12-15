import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  SecretRequestGrantScope,
  SecretRequestLinkedLifetimeLine,
} from "@/components/notifications/secret-request-grant-presentation";
import {
  SECRET_REQUEST_ACTIONS_ROW_CLASS,
  allowPrimaryButtonLabel,
  linkedReviewHeading,
} from "@/lib/sandboxes/secret-request-grant-copy";

const ACTION_BUTTON_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-center text-center whitespace-normal break-words";

function stopRowActivation(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
): void {
  event.stopPropagation();
}

export function SecretRequestLinkedReview(props: {
  readonly secretName: string;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly scopeNote: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly canAllow: boolean;
  readonly onDecline: () => void;
  readonly onAllowLinked: () => void;
}): ReactNode {
  return (
    <div
      data-testid="secret-grant-request-linked-review"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <h3 className="text-ui-sm font-semibold text-foreground">
        {linkedReviewHeading(props.sandboxLabel)}
      </h3>
      {props.reasonPreview !== null ? (
        <p className="text-ui-xs break-words text-foreground">
          {props.reasonPreview}
        </p>
      ) : null}
      <SecretRequestGrantScope
        secretName={props.secretName}
        destinationLabel={props.destinationLabel}
      />
      <SecretRequestLinkedLifetimeLine sandboxLabel={props.sandboxLabel} />
      {props.scopeNote !== null ? (
        <p
          data-testid="secret-grant-request-linked-scope"
          className="rounded-md bg-foreground/6 px-2.5 py-1.5 text-ui-xs text-muted-foreground"
        >
          {props.scopeNote}
        </p>
      ) : null}
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={props.busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-decline"
          onClick={(event) => {
            stopRowActivation(event);
            props.onDecline();
          }}
        >
          {props.busy && props.activeAction === "decline" ? (
            <AgentSpinningDots
              className={undefined}
              testId="secret-grant-request-decline-spinner"
              variant={undefined}
            />
          ) : null}
          Decline
        </Button>
        {props.canAllow ? (
          <Button
            type="button"
            size="default-touch"
            variant="default"
            disabled={props.busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-allow-linked"
            onClick={(event) => {
              stopRowActivation(event);
              props.onAllowLinked();
            }}
          >
            {props.busy && props.activeAction === "allow-linked" ? (
              <AgentSpinningDots
                className={undefined}
                testId="secret-grant-request-allow-linked-spinner"
                variant={undefined}
              />
            ) : null}
            {allowPrimaryButtonLabel(props.sandboxLabel)}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
