import { useId, useState, type ReactNode } from "react";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { BotGitlabWrites } from "@/hooks/bot-connectors/use-bot-gitlab";
import type { GitlabBot } from "./gitlab-channel-model";

function refusalLine(failure: BotConnectorSettingsFailure): string {
  switch (failure.kind) {
    case "gitlab_name_taken":
      return `@${failure.username} is taken on GitLab`;
    case "gitlab_name_invalid":
      return "GitLab doesn't allow this name";
    case "gitlab_unavailable":
      return "GitLab isn't responding";
    default:
      return "Couldn't save";
  }
}

/** The bot's own part of its name on GitLab, before the part that is fixed. */
export function GitlabNameDialog(props: {
  readonly bot: GitlabBot;
  /** The name's version as last read. */
  readonly version: string;
  readonly writes: BotGitlabWrites;
  readonly returnFocusTo: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { bot, writes, onClose } = props;
  const [text, setText] = useState(bot.base);
  const [refusal, setRefusal] = useState<string | null>(null);
  const refusalId = useId();
  const saving = writes.holder === "rename";
  const base = text.trim();
  const save = (): void => {
    if (base === "" || writes.holder !== null) return;
    if (base === bot.base) {
      onClose();
      return;
    }
    setRefusal(null);
    void writes
      .write({ op: "rename", base, version: props.version })
      .then((failure) => {
        if (failure === null) onClose();
        else setRefusal(refusalLine(failure));
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        layout="padded"
        className="sm:max-w-sm"
        showCloseButton={false}
        returnFocusTo={props.returnFocusTo}
        aria-describedby={undefined}
      >
        <DialogTitle>Name on GitLab</DialogTitle>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-2 text-ui-sm">
              <span>@</span>
              <Input
                className="min-w-0 flex-1"
                aria-label="Name"
                aria-invalid={refusal !== null || undefined}
                aria-describedby={refusal === null ? undefined : refusalId}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={text}
                disabled={saving}
                onChange={(event) => {
                  setText(event.target.value);
                  setRefusal(null);
                }}
              />
              <span className="min-w-0 truncate">{bot.ending}</span>
            </div>
            {refusal === null ? null : (
              <p
                id={refusalId}
                role="alert"
                className="text-ui-sm text-muted-foreground"
              >
                {refusal}
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="default-touch"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="default-touch"
              disabled={base === "" || writes.holder !== null}
            >
              Save
              {saving ? <MutedAgentSpinner /> : null}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
