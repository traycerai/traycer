import { useState, type ReactNode } from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { SUBMIT_ERROR_MESSAGE } from "./code-paste-field";
import { waitingStepCopy } from "./waiting-step-copy";

interface WaitingStepRowsProps {
  readonly marker: ReactNode;
  readonly title: ReactNode;
  readonly guidance: ReactNode | null;
  readonly actions: ReactNode | null;
  readonly paste: ReactNode | null;
}

/** The waiting step's rows, laid out the same in the step and in its room. */
export function WaitingStepRows(props: WaitingStepRowsProps): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-start gap-2.5">
        {props.marker}
        <div className="min-w-0">
          <div className="text-ui-sm font-medium text-foreground">
            {props.title}
          </div>
          {props.guidance === null ? null : (
            <p className="mt-0.5 text-ui-xs leading-relaxed text-muted-foreground">
              {props.guidance}
            </p>
          )}
        </div>
      </div>
      {props.actions === null ? null : (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          {props.actions}
        </div>
      )}
      {props.paste}
    </div>
  );
}

export function WaitingStepPasteRows(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <div className="border-t border-border/50 pt-3">{props.children}</div>;
}

/** Takes the space of `text` without being text to find, select or read out. */
function TextRoom(props: { readonly text: string }): ReactNode {
  return (
    <span data-text={props.text} className="before:content-[attr(data-text)]" />
  );
}

function ButtonRoom(props: { readonly text: string }): ReactNode {
  return (
    <span className="flex h-7 items-center gap-1 border border-transparent px-2.5 text-ui-sm font-medium">
      <span className="size-3.5" />
      <TextRoom text={props.text} />
    </span>
  );
}

function IconButtonRoom(): ReactNode {
  return <span className="size-7" />;
}

export const PASTE_FALLBACK_TITLE = "Didn't return automatically?";
export const PASTE_FALLBACK_GUIDANCE =
  "If the browser shows a code, paste it here.";

/**
 * The space this provider's waiting step fills at its fullest. Drawn in the
 * same grid cell as the steps, it keeps them all one height at any width.
 * Opened before the computer has said how it signs in, it holds the space of
 * both ways Claude can, and keeps it once the computer has answered.
 */
export function WaitingStepRoom(props: {
  readonly providerId: ProviderCliState["providerId"];
  readonly loginCapability: ProviderCliState["loginCapability"] | null;
}): ReactNode {
  const [openedUnanswered] = useState(props.loginCapability === null);
  const eitherWay = openedUnanswered && props.providerId === "claude-code";
  const takesPaste =
    props.providerId === "antigravity" ||
    Boolean(props.loginCapability?.codePaste);
  return (
    <>
      {eitherWay || takesPaste ? (
        <WaitingStepRoomLayout providerId={props.providerId} takesPaste />
      ) : null}
      {eitherWay || !takesPaste ? (
        <WaitingStepRoomLayout
          providerId={props.providerId}
          takesPaste={false}
        />
      ) : null}
    </>
  );
}

function WaitingStepRoomLayout(props: {
  readonly providerId: ProviderCliState["providerId"];
  readonly takesPaste: boolean;
}): ReactNode {
  const { takesPaste } = props;
  const antigravity = props.providerId === "antigravity";
  const { title, guidance } = waitingStepCopy({
    phase: "idle",
    queuePending: false,
    startingCopy: null,
    cancelRequested: false,
    deviceCode: !takesPaste,
    antigravityCode: antigravity ? "fallback" : null,
  });
  return (
    <div aria-hidden className="invisible col-start-1 row-start-1">
      <WaitingStepRows
        marker={<span className="size-3.5 shrink-0" />}
        title={<TextRoom text={title} />}
        guidance={guidance === null ? null : <TextRoom text={guidance} />}
        actions={
          <>
            {takesPaste ? null : (
              <>
                <code className="border px-2.5 py-1 font-mono text-ui tracking-[0.12em]">
                  <TextRoom text="XXXX-XXXXX" />
                </code>
                <IconButtonRoom />
              </>
            )}
            <ButtonRoom text="Open browser again" />
            <IconButtonRoom />
          </>
        }
        paste={
          takesPaste ? (
            <WaitingStepPasteRows>
              <div className="flex flex-col gap-1.5">
                <p className="text-ui-xs">
                  <TextRoom
                    text={
                      antigravity
                        ? SUBMIT_ERROR_MESSAGE
                        : `${PASTE_FALLBACK_TITLE} ${PASTE_FALLBACK_GUIDANCE}`
                    }
                  />
                </p>
                <span className="h-8" />
              </div>
            </WaitingStepPasteRows>
          ) : null
        }
      />
    </div>
  );
}
