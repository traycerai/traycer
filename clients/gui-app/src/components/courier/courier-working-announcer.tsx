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
 * the phase a chat opens in. Where the transcript itself says the chat's own
 * reply has finished (`replyEndAnnounced`, the Detailed view), the end of its
 * own turn with no worker left is the transcript's to say, and this says
 * nothing for it; the changes only workers make are still said here.
 */
export function CourierWorkingAnnouncer(props: {
  readonly phase: CourierWorkPhase;
  readonly workers: number;
  readonly replyEndAnnounced: boolean;
}) {
  const { phase, workers } = props;
  const [heard, setHeard] = useState<{
    readonly phase: CourierWorkPhase;
    readonly message: string;
  }>(() => ({ phase, message: "" }));
  if (heard.phase !== phase) {
    const replyEnded = heard.phase === "working" && phase === "idle";
    setHeard({
      phase,
      message:
        replyEnded && props.replyEndAnnounced
          ? ""
          : phaseMessage(phase, workers),
    });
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
