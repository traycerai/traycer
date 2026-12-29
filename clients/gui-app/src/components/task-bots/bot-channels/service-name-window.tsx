import { useId, useState, type ReactNode } from "react";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type {
  BotServiceName,
  NameProvider,
  ServiceNames,
} from "@/hooks/bot-connectors/use-bot-service-name";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { mentionAccount } from "./mention-model";

const FAILED = "Couldn't save. Try again.";

function conflictText(
  provider: NameProvider,
  targets: ServiceNames,
  draft: string,
  targetIndex: number | undefined,
): string {
  const service = connectorProviderLabel(provider);
  const workspace = targets[targetIndex ?? 0]?.workspaceLabel;
  if (provider === "discord" && workspace)
    return `${workspace} already has @${draft}.`;
  if (provider === "github" && workspace)
    return `That name is already in use in ${workspace}.`;
  return `That name is already in use in ${service}.`;
}

function refusalText(
  error: unknown,
  provider: NameProvider,
  targets: ServiceNames,
  draft: string,
): string {
  if (
    !(error instanceof BotConnectorSettingsError) ||
    error.failure.kind !== "service_name_refused"
  )
    return FAILED;
  const service = connectorProviderLabel(provider);
  const { code, targetIndex, retryAfterSeconds, partial } = error.failure;
  if (partial) return "Only some names changed. Check the accounts in GitHub.";
  switch (code) {
    case "SERVICE_NAME_CONFLICT": {
      return conflictText(provider, targets, draft, targetIndex);
    }
    case "SERVICE_NAME_STALE":
      return "The name changed. Try again.";
    case "SERVICE_NAME_INVALID": {
      const limit = Math.min(...targets.map((target) => target.maxLength));
      return (provider === "teams" || provider === "linear"
        ? draft.length
        : Array.from(draft).length) > limit
        ? `${service} allows ${limit} characters.`
        : `${service} doesn't allow this name.`;
    }
    case "SERVICE_NAME_DISCONNECTED":
      return `${service} isn't connected any more.`;
    case "SERVICE_NAME_RATE_LIMITED":
      if (provider === "telegram" && retryAfterSeconds !== undefined) {
        const time = new Date(Date.now() + retryAfterSeconds * 1000);
        return `Telegram allows the next change at ${time.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`;
      }
      return "Too many changes. Try again later.";
    case "SERVICE_NAME_FAILED":
      return FAILED;
  }
}

function NameField({
  provider,
  initial,
  children,
}: {
  readonly provider: NameProvider;
  readonly initial: ServiceNames[0];
  readonly children: ReactNode;
}): ReactNode {
  const prefix = provider === "github" ? mentionAccount("github") : "@";
  const { username, name } = initial;
  const suffix =
    provider === "gitlab" && username?.startsWith(name)
      ? username.slice(name.length)
      : "";
  return (
    <div className="flex min-w-0 items-center gap-2">
      {provider === "telegram" ? null : <span aria-hidden>{prefix}</span>}
      {children}
      {suffix ? (
        <TooltipWrapper
          label={suffix}
          side="top"
          align="end"
          sideOffset={undefined}
        >
          <span className="max-w-1/2 shrink-0 truncate">{suffix}</span>
        </TooltipWrapper>
      ) : null}
    </div>
  );
}

export function ServiceNameDialog(props: {
  readonly provider: NameProvider;
  readonly edit: BotServiceName;
  readonly initial: ServiceNames;
  readonly opener: HTMLElement | null;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly onConnect: () => void;
}): ReactNode {
  const { provider, edit, initial, onClose } = props;
  // A background read must never advance the version a typed edit was based on.
  const [targets, setTargets] = useState(initial);
  const [draft, setDraft] = useState(initial[0].name);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<"connect" | "partial" | null>(null);
  const disconnected = recovery === "connect";
  const blocked = props.disabled || recovery === "partial";
  const phone = useBotEditorSheet();
  const refusalId = useId();
  const slot = useWriteSlot<"save" | "reset">();
  const pending = slot.holder !== null;
  const service = connectorProviderLabel(provider);
  const title = `Name in ${service}`;
  const name =
    provider === "github" ? normalizeConnectorMentionName(draft) : draft.trim();
  const buttonSize = phone ? "touch" : "default";

  const submit = (value: string | null): void => {
    if (blocked || slot.isHeld()) return;
    if (disconnected) {
      onClose();
      props.onConnect();
      return;
    }
    if (value === "") return;
    const release = slot.take(value === null ? "reset" : "save");
    if (release === null) return;
    void edit.save
      .mutateAsync({ targets, name: value })
      .then(onClose)
      .catch(async (reason: unknown) => {
        setError(refusalText(reason, provider, targets, name));
        const failure =
          reason instanceof BotConnectorSettingsError &&
          reason.failure.kind === "service_name_refused"
            ? reason.failure
            : null;
        if (failure?.partial) setRecovery("partial");
        if (failure?.code === "SERVICE_NAME_DISCONNECTED") {
          setRecovery("connect");
          return;
        }
        // Discord can reserve a new revision before the role edit fails.
        if (
          failure?.code === "SERVICE_NAME_STALE" ||
          provider === "discord" ||
          targets.length > 1
        ) {
          const fresh = await edit.query.refetch();
          if (fresh.isSuccess && fresh.data !== null) setTargets(fresh.data);
        }
      })
      .finally(release);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !slot.isHeld()) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        returnFocusTo={props.opener}
        aria-describedby={undefined}
      >
        <form
          className="grid min-w-0 gap-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            submit(name);
          }}
        >
          <DialogTitle>{title}</DialogTitle>
          <div className="grid min-w-0 gap-2">
            <NameField provider={provider} initial={initial[0]}>
              <Input
                aria-label={title}
                value={draft}
                readOnly={pending || recovery === "partial"}
                aria-invalid={error !== null}
                aria-describedby={error === null ? undefined : refusalId}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(null);
                }}
              />
            </NameField>
            {error === null ? null : (
              <p
                role="alert"
                id={refusalId}
                className="text-ui-sm wrap-anywhere text-destructive"
              >
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {disconnected ||
            targets.every((target) => target.followsDisplayName) ? null : (
              <Button
                type="button"
                variant="link"
                size={phone ? "touch" : "inline"}
                className="mr-auto"
                disabled={pending || blocked}
                onClick={() => submit(null)}
              >
                Use the bot’s name
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size={buttonSize}
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size={buttonSize}
              disabled={blocked || (!disconnected && name === "")}
              aria-disabled={pending}
            >
              {disconnected ? "Connect" : "Save"}
              {pending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : null}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
