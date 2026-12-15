import type { IStreamSession } from "./i-stream-session";

export interface OpenStreamMark {
  readonly bind: (session: IStreamSession) => void;
  receive(event: "state" | "snapshot" | "status"): void;
  failed(): void;
}

type OpenObserver = (
  epicId: string,
  chatId: string | null,
  source: object,
) => OpenStreamMark | undefined;

// Only installed for the duration of a foreground selection.
export let timeOpenStream: OpenObserver | null = null;

export function observeOpenStreams(next: OpenObserver | null): void {
  timeOpenStream = next;
}
