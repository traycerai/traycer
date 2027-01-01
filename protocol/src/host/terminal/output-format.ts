/**
 * Share the output pointer wording between traycer_read_terminal and the
 * CLI. Keep it dependency-free so browser clients can import it.
 *
 * Each successful terminal.readOutput call refreshes the file for that
 * runtime session. Call again before rereading to see newer output.
 */
export function formatTerminalOutputPointer(path: string): string {
  return `terminal output written to ${path}`;
}
