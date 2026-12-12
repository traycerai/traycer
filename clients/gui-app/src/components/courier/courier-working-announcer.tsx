import { useState } from "react";
import { workersPhrase } from "@/components/courier/courier-bot-doing";

/**
 * Where a bot's work stands, as a screen reader is told it: its own turn
 * runs, only workers it started run, or nothing does.
 */
export type CourierWorkPhase = "working" | "waiting" | "idle";

/**
 * Tells a screen reader, politely, when a bot starts working ("Working"),
 * when its own turn ends while workers it started still run ("Waiting on 3
 * workers"), and when everything has stopped ("Done"). Never its steps and
 * never a change in the count: the working line shows those, and reading each
 * one out would talk over the conversation. Always mounted in a bot's chat,
 * so the region is in place before what it announces, and says nothing for
 * the phase a chat opens in.
 */
export function CourierWorkingAnnouncer(props: {
  readonly phase: CourierWorkPhase;
  readonly workers: number;
}) {
  const { phase, workers } = props;
  const [heard, setHeard] = useState<{
    readonly phase: CourierWorkPhase;
    readonly message: string;
  }>(() => ({ phase, message: "" }));
  if (heard.phase !== phase) {
    setHeard({ phase, message: phaseMessage(phase, workers) });
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="sr-only"
      data-testid="courier-working-announcer"
    >
      {heard.message}
    </div>
  );
}

function phaseMessage(phase: CourierWorkPhase, workers: number): string {
  switch (phase) {
    case "working":
      return "Working";
    case "waiting":
      return `Waiting on ${workersPhrase(workers)}`;
    case "idle":
      return "Done";
  }
}
