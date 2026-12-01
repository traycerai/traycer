/** The reads a change to a secret moves: the list, its versions, its rotation. */
export const SECRET_READS = [
  "environment.secrets.list",
  "environment.secrets.versions",
  "environment.secrets.rotation",
] as const;

/**
 * The host reads a change made elsewhere (the dashboard, another host) can
 * move, re-read when the host reports a new revision of the person's
 * settings. A read joins only once it is shown stale without it:
 * `config.env.list` answers the shared value of a variable this host keeps
 * its own value for, which a new revision moves while this host's own env
 * stays as it is. The secrets reads are not host reads: the app reads them
 * from authn, and the same triggers re-read them as {@link SECRET_READS}.
 */
/**
 * The host reads a Stop using Personal can move: it removes or keeps this
 * computer's own variables and shell per choice, and its own values stop
 * standing in for Personal's. Re-read when the Stop settles and again as each
 * removal it still owed finishes, since neither moves a revision.
 */
export const STOP_CLEANUP_READS = [
  "config.env.list",
  "config.shell.get",
  "config.shell.listDetected",
  "environment.localOverrides",
] as const;

export const DELTA_FED_READS = [
  "providers.list",
  "config.env.list",
  "config.agentMemories.get",
  "environment.agentDefinitions.list",
  "environment.setup.get",
  "environment.notices",
  "environment.review",
  "environment.localOverrides",
] as const;
