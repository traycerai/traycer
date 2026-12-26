import { useId } from "react";
import type { WebhookText } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const NAME_MAX = 80;
const INSTRUCTION_MAX = 2_000;

/** A webhook's name, and what the bot does with each request. */
export function WebhookTextFields(props: {
  readonly text: WebhookText;
  readonly readOnly: boolean;
  readonly onChange: (text: WebhookText) => void;
}) {
  const { name, instruction } = props.text;
  const id = useId();
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label
          htmlFor={`${id}-name`}
          className="text-ui-xs text-muted-foreground"
        >
          Name
        </label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={NAME_MAX}
          readOnly={props.readOnly}
          autoComplete="off"
          className="scroll-mb-20 pointer-coarse:h-11"
          onChange={(event) =>
            props.onChange({ name: event.target.value, instruction })
          }
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label
          htmlFor={`${id}-instruction`}
          className="text-ui-xs text-muted-foreground"
        >
          What to do
        </label>
        <Textarea
          id={`${id}-instruction`}
          value={instruction}
          maxLength={INSTRUCTION_MAX}
          readOnly={props.readOnly}
          placeholder="What should the bot do?"
          className="scroll-mb-20"
          onChange={(event) =>
            props.onChange({ name, instruction: event.target.value })
          }
        />
      </div>
    </>
  );
}
