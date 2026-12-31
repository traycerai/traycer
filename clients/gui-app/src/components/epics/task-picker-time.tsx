import {
  formatCompactRelativeTime,
  relativeTimeInSentence,
  useSampledNow,
} from "@/lib/relative-time";

/** Only the time subscribes to the minute clock, leaving the picker and its search alone. */
export function TaskPickerTime(props: {
  readonly at: number;
  readonly id?: string;
}) {
  const now = useSampledNow();
  return (
    <time
      id={props.id}
      dateTime={new Date(props.at).toISOString()}
      aria-label={`Last active ${relativeTimeInSentence(props.at, now)}`}
      className="ml-auto shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums"
    >
      {formatCompactRelativeTime(props.at, now)}
    </time>
  );
}
