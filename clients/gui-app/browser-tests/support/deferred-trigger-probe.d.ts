/**
 * The waiting-trigger fixture's probe (`window.__deferredTrigger`): the
 * production card over the production `WaitingTriggers` controller, with a
 * recording stand-in for the stream client.
 */
export type DeferredView = "focused" | "detailed";

export interface DeferredScenario {
  readonly view: DeferredView;
  /** The private waitingTriggerStatus the host sent this approver, if any. */
  readonly status: "failed" | null;
}

/** A client frame as sent: its string and boolean fields, by name. */
export type RecordedFrame = Readonly<Record<string, string | boolean>>;

export interface DeferredTriggerProbe {
  readonly ready: boolean;
  readonly show: (scenario: DeferredScenario) => void;
  readonly frames: () => readonly RecordedFrame[];
}

declare global {
  interface Window {
    __deferredTrigger?: DeferredTriggerProbe;
  }
}
