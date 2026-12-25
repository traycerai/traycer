import { useId, useState } from "react";
import {
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import { SANDBOX_SETUP_MESSAGE_MAX_LENGTH } from "./sandbox-setup-account";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

/** What a person writes to the other one before a proposal is sent or declined. */
export function SandboxSetupMessageForm(props: {
  readonly label: string;
  readonly hint: string | null;
  readonly submit: string;
  /** Whether it can go without a word. */
  readonly optional: boolean;
  readonly working: boolean;
  readonly onSubmit: (message: string) => void;
  readonly onCancel: () => void;
}) {
  const { hint, working } = props;
  const [text, setText] = useState("");
  useOpenEpicDraftGuard(text !== "");
  const id = useId();
  const message = text.trim();
  return (
    <form
      className="flex w-full min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(message);
      }}
    >
      <Label htmlFor={id}>
        {/* It can name people, so it can take more than one line. */}
        <span className="leading-normal">{props.label}</span>
      </Label>
      <Textarea
        ref={focus}
        id={id}
        aria-required={!props.optional}
        aria-describedby={hint === null ? undefined : `${id}-hint`}
        maxLength={SANDBOX_SETUP_MESSAGE_MAX_LENGTH}
        value={text}
        disabled={working}
        onChange={(event) => setText(event.target.value)}
      />
      {hint === null ? null : (
        <p id={`${id}-hint`} className="text-ui-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <div className="flex w-full flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          className={REQUEST_PRIMARY_TARGET}
          disabled={working || (message === "" && !props.optional)}
          aria-busy={working}
        >
          {props.submit}
          {working ? <SandboxSetupWorking /> : null}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={REQUEST_END_TARGET}
          disabled={working}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function focus(field: HTMLTextAreaElement | null) {
  field?.focus();
}
