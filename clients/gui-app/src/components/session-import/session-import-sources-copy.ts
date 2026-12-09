/**
 * What an import brings in. Antigravity is named only for a host that imports
 * its chats, which is the host running the `agy` CLI.
 */
export function sessionImportSourcesCopy(importsAntigravity: boolean): string {
  return importsAntigravity
    ? "Bring work you already started in Claude Code, Codex, Antigravity, or OpenCode into Traycer as tasks."
    : "Bring work you already started in Claude Code, Codex, or OpenCode into Traycer as tasks.";
}
