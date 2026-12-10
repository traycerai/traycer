/**
 * Where the account has a host but none runs the picked configuration. Not
 * "No hosts yet": there is a host, and installing one changes nothing.
 */
export const CONFIGURATION_HOSTS_HIDDEN_NOTICE: {
  readonly title: string;
  readonly detail: string | null;
} = { title: "No hosts to show", detail: null };

/** The Settings host switcher's line for the same state. */
export const CONFIGURATION_HOSTS_HIDDEN_LINE = "No hosts to show";
