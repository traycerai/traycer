import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A toast's words about something that opens, all of them pressable. */
export function NotificationToastTitle(props: {
  readonly title: string;
  readonly body: string;
  readonly onOpen: () => void;
}): ReactNode {
  const { title, body, onOpen } = props;
  return (
    <button
      type="button"
      aria-label={`${title} ${body}`}
      data-notification-toast-action=""
      className="min-w-0 text-left"
      onClick={onOpen}
    >
      <span className="block font-medium leading-normal">{title}</span>
      <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">
        {body}
      </span>
    </button>
  );
}

/** What a press on the words does, as a button on a row of its own. */
export function NotificationToastButton(props: {
  readonly label: string;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <div className="mt-1.5 flex basis-full justify-end">
      <Button size="sm" onClick={props.onOpen}>
        {props.label}
      </Button>
    </div>
  );
}
