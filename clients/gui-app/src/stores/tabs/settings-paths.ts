/**
 * The settings routes a tab path may name, for `store.ts`'s
 * `isValidSystemTabPath` and `desktop-tabs-persistence.ts`'s
 * `isSettingsRoutePath` alike. One module because the two validators answering
 * differently is the failure this shape rules out: they read the same persisted
 * path, so a section listed for one and not the other is a route that survives a
 * restart on one surface and is dropped on the other.
 *
 * Hand-maintained, and NOT derived from `SETTINGS_SECTIONS`, because it also has
 * to accept `service`, the retired id that `settings.service.tsx` still
 * redirects, and because a persisted path from an older build is exactly the
 * input this guards. To catch silently omitted routes, settings-kind.test.ts
 * checks that every section is included. Equality would reject the alias.
 */
export const SETTINGS_PATHS = new Set([
  "agent-definitions",
  "agents",
  "alerts",
  "app-diagnostics",
  "app-notifications",
  "appearance",
  "browser",
  "browser-agent-access",
  "credits",
  "delete-account",
  "dev-artifact-proof",
  "dev-canvas-proof",
  "devices",
  "diagnostics",
  "environments",
  "fallback",
  "general",
  "getting-started",
  "host",
  "invite-friend",
  "keybindings",
  "layout",
  "link-phone",
  "machine-setup",
  "mcp-servers",
  "members",
  "message-review",
  "notifications",
  "opening-behavior",
  "permissions",
  "profile",
  "providers",
  "sandboxes",
  "secrets",
  "service",
  "shell",
  "skills",
  "storage",
  "usage",
  "worktrees",
]);
