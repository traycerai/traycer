import {
  savedKeyHeader,
  type CommandStart,
  type CustomConnectorOutcome,
} from "./custom-connector-form-body";
import {
  DISCONNECT_FIRST,
  boxText,
  fieldsOpen,
  keyInAddress,
  keyReplacedByHeader,
  lockedChange,
  sameHeaderName,
  serviceName,
  shownKeyHeader,
  type CustomConnectorForm,
  type CustomConnectorHeader,
  hidden,
} from "./custom-connector-form";
import {
  hasShellOperators,
  keyEnding,
  webAddress,
} from "./custom-connector-paste";
import type { CustomConnectorSignIn } from "./custom-connector-requests";

/** The words of the custom connector form, in the app and on the dashboard. */

export const CUSTOM_CONNECTOR_WORDS = {
  box: "Address or command",
  boxHint: "Paste an address, command or config",
  name: "Name",
  signIn: "Sign-in",
  key: "API key",
  showKey: "Show key",
  useSavedSecret: "Use a saved secret",
  typeKey: "Type a key",
  keepSaved: "Keep saved",
  saved: "Saved",
  replace: "Replace",
  savedSecret: "Saved secret",
  chooseSecret: "Choose a secret",
  secretsLoading: "Loading…",
  secretsFailed: "Couldn’t read your saved secrets",
  tryAgain: "Try again",
  headers: "Custom headers",
  headerName: "Header name",
  headerValue: "Header value",
  showHeaderValue: "Show header value",
  keyHeaderName: "Header name for the API key",
  bearer: "Bearer",
  addHeader: "+ Add header",
  removeHeader: "Remove header",
  serverChoice: "Server to add",
  keyChoice: "Key to use",
  addAsCustom: "Add as custom",
  cancel: "Cancel",
  openAgain: "Open again",
  edit: "Edit",
  done: "Done",
} as const;

export const SIGN_IN_WORDS: Readonly<Record<CustomConnectorSignIn, string>> = {
  browser: "Browser login",
  key: "API key",
  none: "No login",
};

export function formTitle(form: CustomConnectorForm): string {
  switch (form.mode.kind) {
    case "add":
      return "Add custom connector";
    case "edit":
      return `Edit ${form.mode.saved.name}`;
    case "key-only":
      return `Add ${form.mode.service}`;
  }
}

export type LineTone = "muted" | "good" | "warning" | "error";

export type BoxAction = "use-as-key" | "use-as-command" | "check-again";

/** One line under the box. */
export interface BoxLine {
  readonly tone: LineTone;
  readonly text: string;
  readonly busy: boolean;
  readonly action: { readonly kind: BoxAction; readonly label: string } | null;
}

function plainLine(tone: LineTone, text: string): BoxLine {
  return { tone, text, busy: false, action: null };
}

function boxOffer(form: CustomConnectorForm): BoxLine["action"] {
  if (form.boxOffer === "key")
    return { kind: "use-as-key", label: "Use as the key" };
  return form.boxOffer === "command"
    ? { kind: "use-as-command", label: "Use as a command" }
    : null;
}

const NOT_CHECKED_YET = "Not checked yet";

export function boxLines(form: CustomConnectorForm): readonly BoxLine[] {
  const { target } = form;
  const lines: BoxLine[] = [];
  if (form.errors.box !== undefined)
    lines.push({
      tone: "error",
      text: form.errors.box,
      busy: false,
      action: boxOffer(form),
    });
  else if (lockedChange(form) === "address")
    lines.push(plainLine("warning", DISCONNECT_FIRST.address));
  if (target?.kind === "web" && target.check.kind === "checking")
    lines.push({
      tone: "muted",
      text: "Checking…",
      busy: true,
      action: null,
    });
  if (target?.kind === "web" && target.check.kind === "local")
    lines.push(plainLine("muted", NOT_CHECKED_YET));
  if (target?.kind === "web" && target.check.kind === "failed")
    lines.push({
      tone: "warning",
      text: "Couldn’t reach this address",
      busy: false,
      action: { kind: "check-again", label: "Check again" },
    });
  // Add will refuse this command, so nothing here may read as if it would run.
  const refusedCommand =
    target?.kind === "command" && hasShellOperators(boxText(form));
  if (
    target?.kind === "command" &&
    form.errors.box === undefined &&
    !refusedCommand
  )
    lines.push(plainLine("muted", "Runs on this environment’s computers"));
  if (form.found !== null && !refusedCommand)
    lines.push(plainLine("good", form.found));
  return [
    ...lines,
    ...form.warnings.map((warning) => plainLine("warning", warning)),
  ];
}

/** The line beside "Sign-in". */
export function signInStatus(
  form: CustomConnectorForm,
): { readonly tone: "good" | "muted"; readonly text: string } | null {
  if (form.target?.kind !== "web" || !fieldsOpen(form)) return null;
  const { check } = form.target;
  const detected = check.kind === "answered" ? check.signIn : null;
  if (
    form.signIn === "none" &&
    (detected === null || detected === "none") &&
    keyInAddress(form)
  )
    return { tone: "good", text: "Key is in the address" };
  if (
    form.signIn === "key" &&
    form.key.kind === "typed" &&
    form.key.pasted &&
    detected !== "key"
  )
    return { tone: "good", text: "API key pasted" };
  if (detected === null)
    return form.signIn === null ? { tone: "muted", text: "Choose one" } : null;
  return {
    tone: "good",
    text:
      detected === "none"
        ? "No login needed"
        : `${SIGN_IN_WORDS[detected]} detected`,
  };
}

/** Whether a sandbox can send headers to this web address. */
function takesHeadersInSandbox(address: string): boolean {
  const { protocol, username, password, hash } = new URL(address);
  return (
    protocol === "https:" && username === "" && password === "" && hash === ""
  );
}

/** Whether a sandbox can send this sign-in. It sends headers only to some
 * addresses, the default key to any, and neither to a server on a computer. */
function sandboxSends(form: CustomConnectorForm): boolean {
  const { target, signIn } = form;
  const hasHeaders = form.headers.length > 0;
  if (target?.kind !== "web" || (signIn !== "key" && !hasHeaders)) return true;
  if (target.check.kind === "local") return false;
  return (
    (!hasHeaders && savedKeyHeader(form) === null) ||
    takesHeadersInSandbox(target.url)
  );
}

/** Where the sign-in works. A team's key and headers never reach a computer. */
function signInReach(form: CustomConnectorForm, team: boolean) {
  const { signIn, target } = form;
  if (signIn !== "key" && signIn !== "none") {
    const strandedHeaders =
      team &&
      form.headers.length > 0 &&
      target?.kind === "web" &&
      target.check.kind === "local";
    return strandedHeaders ? "neither" : "both";
  }
  const computers = !team || (signIn === "none" && form.headers.length === 0);
  const sandboxes = sandboxSends(form);
  if (computers) return sandboxes ? "both" : "computers";
  return sandboxes ? "sandboxes" : "neither";
}

export function signInBlocked(
  form: CustomConnectorForm,
  team: boolean,
): boolean {
  return (
    fieldsOpen(form) &&
    lockedChange(form) !== "signIn" &&
    signInReach(form, team) === "neither"
  );
}

/** The line under the sign-in choices. */
export function signInLine(
  form: CustomConnectorForm,
  team: boolean,
): string | null {
  if (lockedChange(form) === "signIn")
    return form.errors.signIn === undefined ? DISCONNECT_FIRST.signIn : null;
  switch (signInReach(form, team)) {
    case "both":
      return null;
    case "computers":
      return "Works on computers, not in sandboxes";
    case "sandboxes":
      return "Works in sandboxes, not on computers";
    case "neither":
      return "Won’t work with this address";
  }
}

/** What a header does to the sign-in, under its row. */
export function headerLine(
  form: CustomConnectorForm,
  row: CustomConnectorHeader,
): string | null {
  if (
    keyReplacedByHeader(form) &&
    sameHeaderName(row.name, shownKeyHeader(form))
  )
    return "Replaces the API key";
  if (!sameHeaderName(row.name, "Authorization")) return null;
  if (form.signIn === "none") return "Used to sign in";
  return form.signIn === "browser" ? "Replaces the browser login" : null;
}

/** What stands before a web address's host, and the host. */
const HOST_IN_ADDRESS = /^(?:[a-z]+:\/\/)?(?:[^/?#]*@)?([^/?#:]*)/i;

/** A server without a name goes by its site. */
function addressName(address: string): string {
  const [, host = ""] =
    (webAddress(address) === null ? null : HOST_IN_ADDRESS.exec(address)) ?? [];
  return host || CUSTOM_CONNECTOR_WORDS.box;
}

export function serversTitle(form: CustomConnectorForm): string {
  return `${form.servers.length} servers found`;
}

/** The pasted servers to choose from, with no secret readable. */
export function serverChoices(
  form: CustomConnectorForm,
): readonly { readonly name: string; readonly address: string }[] {
  return form.servers.map(({ name, address }) => {
    // The name is read from the hidden address, so it hides what that hides.
    const shown = hidden(address).text;
    return { name: name === "" ? addressName(shown) : name, address: shown };
  });
}

export function keysTitle(form: CustomConnectorForm): string {
  return `${form.keys.length} keys found`;
}

export function keyChoices(
  form: CustomConnectorForm,
): readonly { readonly label: string; readonly ending: string }[] {
  return form.keys.map(({ key, label }) => {
    const ending = keyEnding(key);
    return {
      label: label === "" ? "Key" : label,
      ending: ending === null ? "••••" : `ending ${ending}`,
    };
  });
}

export function serviceReady(catalogueId: string): string {
  return `${serviceName(catalogueId)} is ready to connect`;
}

/** A service that can also be added by its address. GitHub's is Traycer's own. */
export function canAddAsCustom(form: CustomConnectorForm): boolean {
  return (
    form.target?.kind === "service" &&
    form.target.url !== null &&
    form.target.catalogueId !== "github"
  );
}

/** Whether the button opens a browser, for the arrow beside its label. */
export function submitOpensBrowser(form: CustomConnectorForm): boolean {
  return (
    form.mode.kind === "add" &&
    form.target?.kind === "web" &&
    form.signIn === "browser"
  );
}

export function submitLabel(form: CustomConnectorForm): string {
  if (form.target?.kind === "service")
    return `Use ${serviceName(form.target.catalogueId)}`;
  if (submitOpensBrowser(form)) return "Connect";
  return form.mode.kind === "edit" ? "Save" : "Add";
}

export function busyLabel(
  form: CustomConnectorForm,
  testingKey: boolean,
): string {
  if (testingKey && form.signIn === "key") return "Testing key…";
  return form.mode.kind === "edit" ? "Saving…" : "Adding…";
}

/** The button that saves a key the server did not accept. Null until one was tried. */
export function anywayLabel(form: CustomConnectorForm): string | null {
  if (form.keyTrial === null) return null;
  return form.mode.kind === "edit" ? "Save anyway" : "Add anyway";
}

export function waitingForBrowser(name: string): string {
  return `Finish signing in to ${name} in your browser`;
}

function toolCount(tools: number): string {
  return `${tools} ${tools === 1 ? "tool" : "tools"}`;
}

const NOT_STARTED_WORDS: Readonly<
  Record<Exclude<CommandStart["kind"], "started">, string>
> = {
  "needs-key": "Needs a key",
  "needs-sign-in": "Needs sign-in",
  "not-checked": NOT_CHECKED_YET,
};

/** Whether the last screen leads back to the form, where the person can repair it. */
export function outcomeEdits(outcome: CustomConnectorOutcome): boolean {
  return (
    outcome.kind === "command" &&
    (outcome.start.kind === "needs-key" ||
      outcome.start.kind === "needs-sign-in")
  );
}

/** The form's last screen. `settled` is false while something is left to look at. */
export function outcomeWords(
  name: string,
  outcome: CustomConnectorOutcome,
): {
  readonly title: string;
  readonly detail: string | null;
  readonly settled: boolean;
} {
  switch (outcome.kind) {
    case "saved":
      return { title: `${name} saved`, detail: null, settled: true };
    case "added":
      return { title: `${name} added`, detail: null, settled: true };
    case "connected":
      return {
        title: `${name} connected`,
        detail: outcome.tools === null ? null : toolCount(outcome.tools),
        settled: true,
      };
    case "command": {
      const { start, edited } = outcome;
      if (start.kind === "started")
        return {
          title: `${name} connected`,
          detail: toolCount(start.tools),
          settled: true,
        };
      return {
        title: `${name} ${edited ? "saved" : "added"}`,
        detail: NOT_STARTED_WORDS[start.kind],
        settled: false,
      };
    }
    case "key-refused":
      return { title: `${name} added`, detail: "Key refused", settled: false };
    case "headers-refused":
      return {
        title: `${name} added`,
        detail: "Headers refused",
        settled: false,
      };
    case "not-checked":
      return {
        title: `${name} added`,
        detail: NOT_CHECKED_YET,
        settled: false,
      };
  }
}

/** "Add Playwright too", or null when no pasted server is left. */
export function nextServerLabel(form: CustomConnectorForm): string | null {
  const next = form.servers.find((_, index) => index !== form.serverIndex);
  if (next === undefined) return null;
  return `Add ${next.name === "" ? "the next one" : next.name} too`;
}
