/**
 * The page-side probe of `src/__tests__/browser/data-channel-message-size.ts`.
 */
interface DataChannelMessageSizeProbe {
  /** Connects the pair; resolves with the offerer's `sctp.maxMessageSize`. */
  readonly open: () => Promise<number>;
  /** Sends `euros` three-byte characters then `ascii` one-byte ones. */
  readonly send: (euros: number, ascii: number) => string | null;
  /** The adapter's own view of the channel the app sends on. */
  readonly adapterOpen: () => boolean;
  /** The offerer's end of the same channel. */
  readonly offererState: () => RTCDataChannelState;
}

interface Window {
  __dataChannelMessageSize?: DataChannelMessageSizeProbe;
}
