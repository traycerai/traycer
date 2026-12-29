/**
 * The bot windows fixture page's probe (`window.__botWindowsProbe`), for the
 * spec that drives its Bots list.
 */
export interface BotWindowsProbe {
  readonly archived: () => ReadonlyArray<string>;
  readonly deleted: () => ReadonlyArray<string>;
  /** The triggers and channels removed from each bot, by its chat. */
  readonly removed: () => Readonly<Record<string, ReadonlyArray<string>>>;
}

declare global {
  interface Window {
    __botWindowsProbe?: BotWindowsProbe;
  }
}
