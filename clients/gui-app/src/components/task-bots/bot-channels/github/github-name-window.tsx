import { useId, useState, type ReactNode, type SubmitEvent } from "react";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mentionAccount } from "../mention-model";

/** Changes the name people type after "@traycerai". */
export function GithubNameWindow(props: {
  readonly name: string;
  /** The account it is the name in, when each has its own. */
  readonly account: string | null;
  /** Why the last try didn't save. */
  readonly refusal: string | null;
  /** Being saved: the window stays until that is settled. */
  readonly pending: boolean;
  readonly returnFocusTo: HTMLElement | null;
  readonly onEdit: () => void;
  readonly onSave: (name: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { account, refusal, pending } = props;
  const [text, setText] = useState(props.name);
  const fieldId = useId();
  const refusalId = useId();
  const normalized = normalizeConnectorMentionName(text);
  const empty = normalized === "";
  const save = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!empty && !pending) props.onSave(normalized);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="sm:max-w-md"
        returnFocusTo={props.returnFocusTo}
        aria-describedby={undefined}
      >
        <form onSubmit={save} className="flex min-w-0 flex-col">
          <div className="flex min-w-0 flex-col gap-4 p-4">
            <DialogTitle>
              {account === null ? COPY.nameTitle : COPY.nameTitleIn(account)}
            </DialogTitle>
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Label htmlFor={fieldId}>{mentionAccount("github")}</Label>
                <Input
                  id={fieldId}
                  value={text}
                  readOnly={pending}
                  aria-invalid={refusal !== null}
                  aria-describedby={refusal === null ? undefined : refusalId}
                  onChange={(event) => {
                    setText(event.target.value);
                    props.onEdit();
                  }}
                />
              </div>
              {refusal === null ? null : (
                <p
                  id={refusalId}
                  role="alert"
                  className="text-ui-sm text-warning-foreground"
                >
                  {refusal}
                </p>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-border/60 bg-foreground/3 px-4 py-3">
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={props.onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={empty}
              aria-disabled={pending ? true : undefined}
            >
              Save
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
