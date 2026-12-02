/**
 * Where the account has a host but none this app can show runs the picked
 * configuration: every one of its computers has Remote access off, or none of
 * the account's computers runs it. Not "No hosts yet": there is a host, and
 * installing one changes nothing. The owner's words, pending his ruling.
 */
export const CONFIGURATION_HOSTS_HIDDEN_NOTICE: {
  readonly title: string;
  readonly detail: string | null;
} = { title: "No hosts to show", detail: null };

/** The Settings host switcher's line for the same state. */
export const CONFIGURATION_HOSTS_HIDDEN_LINE = "No hosts to show";
