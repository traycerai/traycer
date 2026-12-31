/**
 * Tracks whether the desktop shell has begun quitting.
 *
 * Set once `before-quit` fires - on ANY quit path: Cmd+Q / "Quit Traycer",
 * the auto-update install re-quit, and the Win/Linux `window-all-closed` ->
 * `app.quit()` cascade. Read by the windows IPC registry-change listener so a
 * window `closed` event that is part of a quit never destroys the per-window
 * restore snapshot.
 * Inject the reader so tests need no global quit state.
 */
export interface ShellQuitStateReader {
  isQuitting(): boolean;
}

export class ShellQuitState implements ShellQuitStateReader {
  private quitting = false;
  private reopen = false;

  requestHostUpdateReopen(quit: () => void): void {
    if (this.quitting || this.reopen) return;
    this.reopen = true;
    quit();
  }

  consumeHostUpdateReopen(): boolean {
    const requested = this.reopen;
    this.reopen = false;
    return requested;
  }

  isQuitting(): boolean {
    return this.quitting;
  }

  markQuitting(): void {
    this.quitting = true;
  }

  /**
   * Reset after cancellation or failure so a later window close cannot be
   * mistaken for part of the aborted quit. Safe even if no quit started.
   */
  resetQuitting(): void {
    this.reopen = false;
    this.quitting = false;
  }
}
