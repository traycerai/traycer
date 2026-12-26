import type { ReactNode } from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import type { TriggerRowWords } from "./trigger-row-words";

/**
 * A trigger in a card as its row in the bot's triggers reads: the service,
 * what it listens to, and how much came in last week. Find reads the heading
 * only: the lines are live, and Find has no read of its own.
 */
export function TriggerRow(props: {
  readonly catalogueId: string;
  /** The service, or what the card does with it: "Resume PagerDuty". */
  readonly heading: string;
  readonly name: string;
  readonly words: TriggerRowWords;
  /** The words of the trigger this one takes the place of, if any. */
  readonly replaces: string | null;
  readonly findUnitId: string;
  /** The trigger is paused: the row says so under its words. */
  readonly paused: boolean;
  /** At the row's end; under it where there is no room. */
  readonly end: ReactNode;
}): ReactNode {
  const { words, replaces } = props;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
      <ConnectorMark name={props.name} catalogueId={props.catalogueId} />
      <div className="flex min-w-0 flex-1 basis-48 flex-col wrap-anywhere">
        <div data-chat-find-unit={props.findUnitId} className="font-medium">
          {props.heading}
        </div>
        <div data-find-skip="" className="text-ui-xs text-muted-foreground">
          {words.line}
        </div>
        {words.week === null ? null : (
          <div data-find-skip="" className="text-ui-xs text-muted-foreground">
            {words.week}
          </div>
        )}
        {replaces === null ? null : (
          <div data-find-skip="" className="text-ui-xs text-muted-foreground">
            Replaces: {replaces}
          </div>
        )}
        {props.paused ? (
          <div data-find-skip="" className="text-ui-xs text-warning-foreground">
            Paused
          </div>
        ) : null}
      </div>
      {props.end === null ? null : (
        <div
          data-find-skip=""
          className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2"
        >
          {props.end}
        </div>
      )}
    </div>
  );
}
