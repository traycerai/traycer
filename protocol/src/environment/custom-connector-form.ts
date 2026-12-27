import { CONNECTOR_CATALOGUE, isGithubMcpUrl } from "./connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "./connector-installs";
import { commandPasswords } from "./connector-list";
import {
  commandLine,
  commandWords,
  hasShellOperators,
  hideSecrets,
  hideSecretsWith,
  holdsBrokenMark,
  mistakesMark,
  isCommandLine,
  isConfigText,
  isPlaceholder,
  keyEnding,
  looksLikeKey,
  readableName,
  readCommand,
  readPaste,
  revealSecrets,
  commandVariables,
  webAddress,
  withoutVariables,
  type PastedKey,
  type PasteNote,
  type PasteReading,
  type PastedServer,
  type SecretMarks,
} from "./custom-connector-paste";
import {
  isCustomHeaderName,
  type CustomConnectorCheckAnswer,
  type CustomConnectorSignIn,
  type CustomConnectorSignInAnswer,
} from "./custom-connector-requests";

/**
 * The custom connector form without its looks: what it holds, what each action
 * changes, and what is missing when Add is pressed. The app and the dashboard
 * both draw this one form. `custom-connector-form-words.ts` holds its words and
 * `custom-connector-form-body.ts` what it sends.
 *
 * Every function returns a new form and does nothing else. The caller settles
 * the box `BOX_SETTLE_MS` after the last change to it, asks authn about an
 * address while `addressToCheck` names one, and sends what
 * `submitCustomConnector` answers.
 */

export const BOX_SETTLE_MS = 500;

/** A connector as the edit form opens on it. No value of it is ever here. */
export interface SavedCustomConnector {
  readonly name: string;
  readonly url: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
  /** Null for a command, which holds no credential. */
  readonly signIn: CustomConnectorSignInAnswer | null;
  /** Signed in through the browser, which ties it to its address and sign-in. */
  readonly connected: boolean;
}

export type CustomConnectorMode =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: SavedCustomConnector }
  /** A service that takes a key and nothing else, so only the key is asked for. */
  | { readonly kind: "key-only"; readonly service: string };

/** Whether authn can check the address and what it answered. */
export type AddressCheck =
  | { readonly kind: "local" }
  | { readonly kind: "checking" }
  | { readonly kind: "failed" }
  | {
      readonly kind: "answered";
      readonly signIn: CustomConnectorSignIn;
      readonly tools: number | null;
    };

export type CustomConnectorTarget =
  | {
      readonly kind: "web";
      readonly url: string;
      readonly check: AddressCheck;
      /** The fields below the box are shown, and stay while a changed address is checked. */
      readonly open: boolean;
    }
  | { readonly kind: "command" }
  /** A service in Traycer's own list. */
  | {
      readonly kind: "service";
      readonly catalogueId: string;
      /** Null when only its name was given. */
      readonly url: string | null;
    };

export type CustomConnectorKey =
  | {
      readonly kind: "typed";
      readonly value: string;
      readonly pasted: boolean;
    }
  | { readonly kind: "picked"; readonly secretId: string | null }
  /** The key already saved with the connector. */
  | { readonly kind: "kept" };

export interface CustomConnectorHeader {
  readonly id: number;
  readonly name: string;
  /** Empty while `kept`: a saved value is never read back. */
  readonly value: string;
  /** The saved header this row opened on, null for one added since. */
  readonly savedName: string | null;
  readonly kept: boolean;
}

export type CustomConnectorField =
  | "box"
  | "name"
  | "signIn"
  | "keys"
  | "key"
  | "secret"
  | "keyHeader"
  | `headerName${number}`
  | `headerValue${number}`;

export interface CustomConnectorForm {
  readonly mode: CustomConnectorMode;
  /** Which catalogue services this environment can still connect. */
  readonly services: readonly string[];
  /** The box as shown: each secret in it is a mark. */
  readonly box: string;
  readonly marks: SecretMarks;
  /** The box as it was when its marks were made. */
  readonly shown: string;
  /** The last change put more into the box at once than a person types. */
  readonly arrived: boolean;
  /** The box's real text when it was last read. */
  readonly read: string;
  readonly target: CustomConnectorTarget | null;
  /** The person or the paste says the box holds a command. */
  readonly asCommand: boolean;
  /** A command already extracted from a paste, with its variables handled. */
  readonly parsedCommand: boolean;
  /** The person wants their own connector for a service Traycer has. */
  readonly asCustom: boolean;
  readonly name: string;
  readonly nameTyped: boolean;
  readonly signIn: CustomConnectorSignIn | null;
  readonly signInChosen: boolean;
  readonly key: CustomConnectorKey;
  /**
   * The site the key, or the keys to choose from, were given for. Null for a
   * key that came before any address.
   */
  readonly keySite: string | null;
  /** The site the header values were given for. */
  readonly headerSite: string | null;
  /** Null for the address's default header. */
  readonly keyHeader: string | null;
  /** The paste says a key is needed but holds none. */
  readonly keyWanted: boolean;
  readonly headers: readonly CustomConnectorHeader[];
  readonly nextHeaderId: number;
  /** Several pasted keys, until the person chooses one. */
  readonly keys: readonly PastedKey[];
  /** Several pasted servers, or none. */
  readonly servers: readonly PastedServer[];
  readonly serverIndex: number;
  /** What was read from the paste, or null. */
  readonly found: string | null;
  /** What was read and not used, or was cleared. */
  readonly warnings: readonly string[];
  readonly errors: Readonly<Partial<Record<CustomConnectorField, string>>>;
  /** What the unrecognised text in the box could be used as. */
  readonly boxOffer: "key" | "command" | null;
  readonly formError: string | null;
  /** How the key's test ended when it did not pass. */
  readonly keyTrial: "refused" | "untested" | null;
  /** Add was pressed while the address was checked: press it again on the answer. */
  readonly pressed: boolean;
}

const NO_KEY: CustomConnectorKey = {
  kind: "typed",
  value: "",
  pasted: false,
};

const EMPTY_FORM: Omit<CustomConnectorForm, "mode" | "services"> = {
  box: "",
  marks: {},
  shown: "",
  arrived: false,
  read: "",
  target: null,
  asCommand: false,
  parsedCommand: false,
  asCustom: false,
  name: "",
  nameTyped: false,
  signIn: null,
  signInChosen: false,
  key: NO_KEY,
  keySite: null,
  headerSite: null,
  keyHeader: null,
  keyWanted: false,
  headers: [],
  nextHeaderId: 0,
  keys: [],
  servers: [],
  serverIndex: 0,
  found: null,
  warnings: [],
  errors: {},
  boxOffer: null,
  formError: null,
  keyTrial: null,
  pressed: false,
};

export function openAddForm(services: readonly string[]): CustomConnectorForm {
  return { ...EMPTY_FORM, mode: { kind: "add" }, services };
}

/** The form for a service that takes only a key. `name` is the connector's own. */
export function openKeyOnlyForm(connector: {
  readonly service: string;
  readonly name: string;
  readonly url: string;
  /** How the saved connector signs in, null for a new one. */
  readonly signIn: CustomConnectorSignInAnswer | null;
}): CustomConnectorForm {
  const headers = connector.signIn?.headerNames ?? [];
  return {
    ...EMPTY_FORM,
    mode: { kind: "key-only", service: connector.service },
    services: [],
    box: connector.url,
    read: connector.url,
    target: {
      kind: "web",
      url: connector.url,
      check: { kind: "answered", signIn: "key", tools: null },
      open: true,
    },
    name: connector.name,
    nameTyped: true,
    signIn: "key",
    signInChosen: true,
    keySite: siteOf(connector.url),
    headerSite: siteOf(connector.url),
    // Saved headers stay, and the key keeps its own header.
    keyHeader: connector.signIn?.keyHeader ?? null,
    headers: keptHeaders(headers),
    nextHeaderId: headers.length,
  };
}

/** Saved headers as the form holds them: names, and no values. */
function keptHeaders(
  names: readonly string[],
): readonly CustomConnectorHeader[] {
  return names.map((name, id) => ({
    id,
    name,
    value: "",
    savedName: name,
    kept: true,
  }));
}

/** What the box holds of a saved connector. */
function savedText(saved: SavedCustomConnector): string {
  return saved.url ?? commandLine([saved.command ?? "", ...saved.args]);
}

export function openEditForm(saved: SavedCustomConnector): CustomConnectorForm {
  const line = savedText(saved);
  const { text, marks } = hidden(line);
  const signIn = saved.signIn?.signIn ?? null;
  const headers = saved.signIn?.headerNames ?? [];
  return {
    ...EMPTY_FORM,
    mode: { kind: "edit", saved },
    services: [],
    box: text,
    marks,
    shown: text,
    read: line,
    asCommand: saved.url === null,
    target:
      saved.url === null
        ? { kind: "command" }
        : {
            kind: "web",
            url: saved.url,
            check: isLocalAddress(saved.url)
              ? { kind: "local" }
              : {
                  kind: "answered",
                  signIn: signIn ?? "none",
                  tools: null,
                },
            open: true,
          },
    name: saved.name,
    nameTyped: true,
    signIn,
    signInChosen: signIn !== null,
    key: savedKey(saved),
    keySite: siteOf(saved.url),
    headerSite: siteOf(saved.url),
    keyHeader: saved.signIn?.keyHeader ?? null,
    headers: keptHeaders(headers),
    nextHeaderId: headers.length,
  };
}

function savedKey({ signIn }: SavedCustomConnector): CustomConnectorKey {
  if (signIn?.signIn !== "key") return NO_KEY;
  return signIn.secret === null || signIn.secret.owned
    ? { kind: "kept" }
    : { kind: "picked", secretId: signIn.secret.id };
}

/** What stands for the box: each mark in it back as its secret. */
export function boxText(form: CustomConnectorForm): string {
  const { box, marks, shown } = form;
  return (
    mistakesMark(box, shown, marks) ? box : revealSecrets(box, marks)
  ).trim();
}

export function sameHeaderName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Scheme, host and port: a saved value never moves to another. */
function siteOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

function targetSite(form: CustomConnectorForm): string | null {
  return form.target?.kind === "web" ? siteOf(form.target.url) : null;
}

const GOOGLE_API_HOST = /(?:^|\.)googleapis\.com$/;

/** The header that carries a key when the person names none. */
export function defaultKeyHeader(form: CustomConnectorForm): string {
  const { target } = form;
  return target?.kind === "web" &&
    GOOGLE_API_HOST.test(new URL(target.url).hostname)
    ? "x-goog-api-key"
    : "Authorization";
}

/** The key's own header as the first row of the table shows it. */
export function shownKeyHeader(form: CustomConnectorForm): string {
  return form.keyHeader ?? defaultKeyHeader(form);
}

/** A typed header of the same name is sent in place of the key. */
export function keyReplacedByHeader(form: CustomConnectorForm): boolean {
  return (
    form.signIn === "key" &&
    form.headers.some((row) => sameHeaderName(row.name, shownKeyHeader(form)))
  );
}

function hasTypedKey(form: CustomConnectorForm): boolean {
  return form.key.kind === "typed" && form.key.value.trim() !== "";
}

function hasKey(form: CustomConnectorForm): boolean {
  return form.key.kind !== "typed" || hasTypedKey(form);
}

/** The connector still points at the site its saved values were saved for. */
export function onSavedSite(form: CustomConnectorForm): boolean {
  return (
    form.mode.kind === "edit" &&
    form.mode.saved.url !== null &&
    siteOf(form.mode.saved.url) === targetSite(form)
  );
}

/** Whether "Keep saved" can bring back the key the connector already has. */
export function canKeepSavedKey(form: CustomConnectorForm): boolean {
  return (
    form.mode.kind === "edit" &&
    savedKey(form.mode.saved).kind === "kept" &&
    form.key.kind !== "kept" &&
    onSavedSite(form)
  );
}

/** What a connected connector may not change before it is disconnected. */
export function lockedChange(
  form: CustomConnectorForm,
): "address" | "signIn" | null {
  const { mode, target } = form;
  if (mode.kind !== "edit" || !mode.saved.connected || target === null)
    return null;
  if (target.kind !== "web" || target.url !== mode.saved.url) return "address";
  return form.signIn === null || form.signIn === mode.saved.signIn?.signIn
    ? null
    : "signIn";
}

export const DISCONNECT_FIRST = {
  address: "Disconnect it before changing the address",
  signIn: "Disconnect it before changing the sign-in",
} as const;

/** A secret of this environment, as the settings list it. */
export interface SavedSecret {
  readonly secretId: string;
  readonly name: string;
  readonly kind: string;
  /** Each host it may be sent to, with or without a port. */
  readonly destinations: readonly string[];
  readonly revoked: boolean;
}

/** The secrets to pick a key from: those that may be sent to this address. */
export function savedSecretsFor(
  form: CustomConnectorForm,
  secrets: readonly SavedSecret[],
): readonly { readonly id: string; readonly name: string }[] {
  const { mode, target } = form;
  if (target?.kind !== "web") return [];
  const { hostname } = new URL(target.url);
  const usable = secrets
    .filter(
      (secret) =>
        !secret.revoked &&
        // A key typed into another connector's form belongs to that connector.
        secret.kind !== "mcp_credential" &&
        secret.destinations.some(
          (host) => host.replace(/:\d+$/, "").toLowerCase() === hostname,
        ),
    )
    .map(({ secretId, name }) => ({ id: secretId, name }));
  const saved = mode.kind === "edit" ? mode.saved.signIn?.secret : null;
  return saved == null ||
    saved.owned ||
    !onSavedSite(form) ||
    usable.some(({ id }) => id === saved.id)
    ? usable
    : [{ id: saved.id, name: saved.name }, ...usable];
}

/** The address to ask authn about, or null. */
export function addressToCheck(form: CustomConnectorForm): string | null {
  return form.target?.kind === "web" && form.target.check.kind === "checking"
    ? form.target.url
    : null;
}

/** Whether Name and Sign-in are shown under the box. */
export function fieldsOpen(form: CustomConnectorForm): boolean {
  return form.target?.kind === "web" && form.target.open;
}

type FormChange = Partial<Omit<CustomConnectorForm, "mode" | "services">>;

/** A change by the person. It takes back an Add that still waits for a check. */
function changed(
  form: CustomConnectorForm,
  change: FormChange,
): CustomConnectorForm {
  return { ...form, pressed: false, formError: null, ...change };
}

function withoutErrors(
  errors: CustomConnectorForm["errors"],
  fields: readonly CustomConnectorField[],
): CustomConnectorForm["errors"] {
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([field]) => !fields.some((cleared) => cleared === field),
    ),
  );
}

/** The box with this text, its secrets hidden. */
function showText(
  form: CustomConnectorForm,
  text: string,
  whole: boolean,
): CustomConnectorForm {
  const { text: box, marks } = whole ? hideSecrets(text, true) : hidden(text);
  return { ...form, box, marks, shown: box };
}

/**
 * A read text with its secrets hidden, and a command's passwords as the list
 * hides them: `-p hunter2` shows as `-p ••••`.
 */
export function hidden(text: string): {
  readonly text: string;
  readonly marks: SecretMarks;
} {
  const result = isConfigText(text)
    ? hideSecretsWith(text, [], configSecrets(text))
    : hiddenCommand(text);
  return { text: result.text, marks: result.marks };
}

function hiddenCommand(text: string): {
  readonly text: string;
  readonly marks: SecretMarks;
  readonly parts: readonly (readonly [number, number])[];
} {
  const [command = "", ...args] = commandWords(text);
  // Inside double quotes the box puts a backslash before a quote, a backslash,
  // a dollar sign and a backquote.
  const passwords = commandPasswords(command, args).flatMap((password) => [
    password,
    password.replace(/["\\$`]/g, "\\$&"),
  ]);
  // A short one is hidden where it stands as a word only: `-pa1` keeps `/data1`.
  const short = passwords.filter((password) => password.length < 6);
  return hideSecretsWith(
    text,
    passwords.filter((password) => password.length >= 6),
    short.flatMap((password) => wordsOf(text, password)),
  );
}

/** Recover only enough of an unfinished config to hide its credentials. Keep
 * the positions in the original text so it can still be edited and re-read. */
function configSecrets(text: string): readonly (readonly [number, number])[] {
  const places: [number, number][] = [];
  const words: { value: string; at: number }[] = [];
  let program = "";
  let inMap = false;
  let inArgs = false;
  let startsProgram = false;
  let field = "";
  let afterLabel = false;
  const finishArgs = (): void => {
    // Use exactly the same password options and credential rules as a command
    // from a complete config, including a launcher's own non-secret options.
    const line = commandLine([program, ...words.map(({ value }) => value)]);
    const masked = hiddenCommand(line);
    const [, ...shown] = commandWords(masked.text);
    for (const [index, { value, at }] of words.entries()) {
      const display = shown[index] ?? "";
      if (display === value || value === "") continue;
      // Keep the option visible when only its attached value was hidden.
      let start = 0;
      while (start < value.length && value[start] === display[start]) start++;
      places.push([at + start, at + value.length]);
    }
    words.length = 0;
    inArgs = false;
  };
  const tokens = /"(?:\\.|[^"\\\n])*"?|'[^'\n]*'?|[{}[\],:=]|[^\s"'{}[\],:=]+/g;
  for (const token of text.matchAll(tokens)) {
    const raw = token[0];
    if (raw === ",") continue;
    if (raw === ":" || raw === "=") {
      afterLabel = true;
      continue;
    }
    if (raw === "[" || raw === "{") {
      if (inArgs) finishArgs();
      inMap =
        raw === "{" && /^(env|environment|headers|http_headers)$/.test(field);
      inArgs = raw === "[" && (field === "args" || field === "command");
      startsProgram = inArgs && field === "command";
      if (!inMap && !inArgs) program = "";
      afterLabel = false;
      field = "";
      continue;
    }
    if (raw === "]" || raw === "}") {
      if (inArgs) finishArgs();
      inMap = raw === "]" && /\.(env|http_headers)$/.test(field);
      afterLabel = false;
      field = "";
      continue;
    }
    const quoted = /^["']/.test(raw);
    const at = token.index + (quoted ? 1 : 0);
    const value = quoted
      ? raw.slice(1, raw.length > 1 && raw.at(-1) === raw[0] ? -1 : undefined)
      : raw;
    if (inArgs && startsProgram) {
      program = value;
      startsProgram = false;
    } else if (inArgs) words.push({ value, at });
    else if (!afterLabel) field = value;
    else if (inMap && value !== "" && !/^\$\{?\w+\}?$/.test(value))
      places.push([at, at + value.length]);
    else if (field === "command" || field === "path") {
      // Some clients put the entire command line in this one string.
      for (const [from, to] of hiddenCommand(value).parts)
        places.push([at + from, at + to]);
      program = commandWords(value)[0] ?? "";
    }
    afterLabel = false;
  }
  if (inArgs) finishArgs();
  return places;
}

/** Where a text holds this value as a word, or joined to a one-letter option. */
function wordsOf(
  text: string,
  value: string,
): readonly (readonly [number, number])[] {
  const found: [number, number][] = [];
  if (value === "") return found;
  for (
    let at = text.indexOf(value);
    at >= 0;
    at = text.indexOf(value, at + value.length)
  ) {
    const before = text.slice(Math.max(0, at - 3), at).padStart(3, " ");
    const after = text.charAt(at + value.length);
    if (/(?:[\s"'=]|[\s"']-[akpPsw])$/.test(before) && !/[\w.@/:-]/.test(after))
      found.push([at, at + value.length]);
  }
  return found;
}

/** The box once it is read. Spaces around a text that is still typed stay. */
function showSettled(
  form: CustomConnectorForm,
  text: string,
): CustomConnectorForm {
  const next = showText(form, text, false);
  return next.box === form.box.trim() ? { ...next, box: form.box } : next;
}

function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? "";
  return words.length < 2
    ? last
    : `${words.slice(0, -1).join(", ")} and ${last}`;
}

/** "a key ending ks91", or only "a key" when it is short. */
function keyWords(key: string): string {
  const ending = keyEnding(key);
  return ending === null ? "a key" : `a key ending ${ending}`;
}

function noteWords(note: PasteNote): string {
  switch (note) {
    case "private-key":
      return "Private key found, not used";
    case "client-secret":
      return "Client ID and secret found, not used";
    case "user-password":
      return "Username and password found, not used";
    case "password":
      return "Password found, not used";
    case "split-key":
      return "Key is split over two lines, not used";
    case "link-not-server":
      return "Link found, not a server";
    case "unused-key":
      return "Key found, not used";
  }
}

/** What the paste held, unless something in it is left out: that line says it. */
function foundWords(server: PastedServer): string | null {
  if (server.variables.length > 0) return null;
  const parts = [server.kind === "command" ? "a command" : "an address"];
  if (server.name !== "") parts.push("a name");
  if (server.key !== "") parts.push(keyWords(server.key));
  if (server.headers.length === 1) parts.push("a header");
  if (server.headers.length > 1) parts.push(`${server.headers.length} headers`);
  return parts.length > 1 ? `Found ${listed(parts)}` : null;
}

function serverWarnings(server: PastedServer): readonly string[] {
  return [
    ...(server.variables.length > 0
      ? [`${listed(server.variables)} not saved: commands can’t use keys`]
      : []),
    ...server.notes.map(noteWords),
  ];
}

/**
 * Clears what was given for a site other than this one. An edit that comes back
 * to the saved site has its saved values again.
 */
function moveTo(form: CustomConnectorForm, site: string): CustomConnectorForm {
  const { key, keys, headers, keySite, headerSite } = form;
  const saved = form.mode.kind === "edit" ? form.mode.saved : null;
  const back = saved !== null && siteOf(saved.url) === site ? saved : null;
  const keyMoves = keySite !== null && keySite !== site;
  const headersMove = headerSite !== null && headerSite !== site;
  const keyGoes =
    keyMoves &&
    (keys.length > 0 ||
      (key.kind === "typed"
        ? key.value !== ""
        : key.kind === "kept" || key.secretId !== null));
  const headersGo =
    headersMove && headers.some((row) => row.kept || row.value !== "");
  const wasSaved =
    (keyGoes && key.kind !== "typed") ||
    (headersGo && headers.some((row) => row.kept));
  let next = form;
  if (keyMoves)
    next = {
      ...next,
      key: keyGoes ? NO_KEY : key,
      keys: [],
      keySite: null,
      keyWanted: false,
    };
  if (headersMove)
    next = {
      ...next,
      headers: headers.map((row) => ({ ...row, value: "", kept: false })),
      headerSite: null,
    };
  if (back !== null && next.keySite === null && !hasKey(next))
    next = {
      ...next,
      key: savedKey(back),
      keySite: site,
      ...(form.signInChosen || back.signIn === null
        ? {}
        : { signIn: back.signIn.signIn, signInChosen: true }),
    };
  if (back !== null && headerSite !== site)
    next = {
      ...next,
      headers: next.headers.map((row) =>
        row.savedName === null || row.value !== ""
          ? row
          : { ...row, kept: true },
      ),
      headerSite: site,
    };
  return keyGoes || headersGo
    ? {
        ...next,
        found: null,
        warnings: [
          `New address, ${wasSaved ? "saved " : ""}${listed([
            ...(keyGoes ? [keys.length > 0 ? "keys" : "key"] : []),
            ...(headersGo ? ["header values"] : []),
          ])} cleared`,
        ],
      }
    : next;
}

/**
 * Fills the form from one server that was read. A paste starts anew, but an edit
 * keeps what was saved, and text that was only `typed` keeps all it says
 * nothing about. A key without a site is still waiting for this address.
 */
function takeServer(
  form: CustomConnectorForm,
  server: PastedServer,
  typed: boolean,
): CustomConnectorForm {
  const editing = form.mode.kind === "edit";
  const site = siteOf(webAddress(server.address));
  const bringsKey = server.key !== "" || server.keys.length > 0;
  const keepsKey =
    !bringsKey && (editing || typed || (hasTypedKey(form) && !form.keySite));
  const before: CustomConnectorForm = {
    ...form,
    ...(keepsKey ? {} : { key: NO_KEY, keys: [], keySite: null }),
    headers: form.headers.filter(
      (row) =>
        (typed || (editing && row.savedName !== null)) &&
        !server.headers.some((header) => sameHeaderName(header.name, row.name)),
    ),
    warnings: [],
  };
  const held = site === null ? before : moveTo(before, site);
  const stays =
    keepsKey && (editing || typed) && (site === null || held.keySite === site);
  const next: CustomConnectorForm = {
    ...form,
    ...EMPTY_FORM,
    servers: form.servers,
    serverIndex: form.serverIndex,
    name: server.name === "" && editing ? form.name : server.name,
    nameTyped: server.name !== "" || editing,
    asCommand: server.kind === "command",
    key: bringsKey
      ? { kind: "typed", value: server.key, pasted: server.key !== "" }
      : held.key,
    keys: bringsKey ? server.keys : held.keys,
    keySite: bringsKey ? site : held.keySite,
    keyHeader: stays
      ? form.keyHeader
      : (server.keyHeader ??
        (hasKey(held) && !bringsKey ? form.keyHeader : null)),
    keyWanted: server.wantsKey && server.key === "",
    signIn: stays ? held.signIn : null,
    signInChosen: stays && held.signInChosen,
    headers: [
      ...held.headers,
      ...server.headers.map((header, index) => ({
        id: form.nextHeaderId + index,
        name: header.name,
        value: header.value,
        savedName: null,
        kept: false,
      })),
    ],
    headerSite: server.headers.length > 0 ? site : held.headerSite,
    nextHeaderId: form.nextHeaderId + server.headers.length,
    found: foundWords(server),
    warnings: [...held.warnings, ...serverWarnings(server)],
  };
  // The paste already established the kind. A program can look like a key,
  // a service name or a host when its arguments are empty.
  const shown = showText(next, server.address, false);
  if (server.kind === "command")
    return {
      ...shown,
      read: server.address,
      parsedCommand: true,
      target: { kind: "command" },
      warnings: [...next.warnings, ...unusedLines(next)],
    };
  const url = webAddress(server.address);
  return url === null ? shown : settleAddress(shown, server.address, url);
}

/** What the form holds for a web address and leaves out for anything else. */
function unusedLines(form: CustomConnectorForm): readonly string[] {
  return [
    ...(hasKey(form) || form.keys.length > 0 ? ["Key not used"] : []),
    ...(form.headers.some((row) => row.kept || row.value !== "")
      ? ["Headers not used"]
      : []),
  ];
}

/** A key given without an address: it fills the key field, never the box. */
function takeKey(
  form: CustomConnectorForm,
  key: string,
  header: string | null,
  notes: readonly PasteNote[],
): CustomConnectorForm {
  if (form.target?.kind === "command")
    return {
      ...showText(form, form.read, false),
      found: null,
      warnings: ["Key not used"],
    };
  const web = form.target?.kind === "web";
  const next: CustomConnectorForm = {
    ...form,
    key: { kind: "typed", value: key, pasted: true },
    keySite: targetSite(form),
    keyHeader: header ?? form.keyHeader,
    keys: [],
    found: `Found ${keyWords(key)}`,
    warnings: notes.map(noteWords),
    errors: {},
    boxOffer: null,
    keyTrial: null,
    signIn: web || form.signInChosen ? "key" : form.signIn,
    signInChosen: web || form.signInChosen,
  };
  return form.target === null || form.target.kind === "service"
    ? { ...next, target: null, read: "", box: "", marks: {}, shown: "" }
    : showText(next, form.read, false);
}

/** Names that are also plain words: in a sentence they count only as written. */
const PLAIN_WORD_SERVICES = [
  "box",
  "expo",
  "jam",
  "monday",
  "neon",
  "plain",
  "render",
  "square",
];

/** "Atlassian (Jira, Confluence)" goes by each of its names. */
function serviceNames(name: string): readonly string[] {
  const [own = "", ...products] = name
    .replace(/\.com$/, "")
    .split(/[(),]/)
    .map((part) => part.trim());
  return [own, ...products.filter((part) => /^\S+$/.test(part))];
}

/** The service a sentence names, or null. */
function serviceInText(
  text: string,
  services: readonly string[],
): string | null {
  const entry = CONNECTOR_CATALOGUE.find(
    ({ id, name }) =>
      services.includes(id) &&
      serviceNames(name).some((part) =>
        new RegExp(
          `(?<![\\w-])${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`,
          PLAIN_WORD_SERVICES.includes(part.toLowerCase()) ? "" : "i",
        ).test(text),
      ),
  );
  return entry?.id ?? null;
}

/** The service a text is the name of, or null. */
function serviceNamed(
  text: string,
  services: readonly string[],
): string | null {
  const word = text.toLowerCase();
  const entry = CONNECTOR_CATALOGUE.find(
    ({ id, name }) =>
      services.includes(id) &&
      [id, name, ...serviceNames(name)].some(
        (own) => own.toLowerCase() === word,
      ),
  );
  return entry?.id ?? null;
}

/** The service an address belongs to, or null. */
function serviceAt(url: string, services: readonly string[]): string | null {
  const { hostname } = new URL(url);
  const entry = CONNECTOR_CATALOGUE.find(
    ({ id, url: own }) =>
      services.includes(id) && new URL(own).hostname === hostname,
  );
  return entry?.id ?? null;
}

/** A service's name without the products in brackets behind it. */
export function serviceName(catalogueId: string): string {
  const name =
    CONNECTOR_CATALOGUE.find(({ id }) => id === catalogueId)?.name ??
    catalogueId;
  return name.replace(/\s*\(.*\)$/, "");
}

/** One word that is not known as anything may be a key, so none of it is shown. */
function isUnknownWord(text: string): boolean {
  return text.length >= 8 && !/\s/.test(text) && !isCommandLine(text);
}

const UNREADABLE_CONFIG = "Couldn't read this config.";

function takeUnread(
  form: CustomConnectorForm,
  reading: PasteReading,
): CustomConnectorForm {
  const { text } = reading;
  if (text !== null && isConfigText(text))
    return {
      ...showText(form, text, false),
      target: null,
      asCommand: false,
      read: text.trim(),
      errors: { box: UNREADABLE_CONFIG },
    };
  const service =
    text === null || form.mode.kind !== "add" || isCommandLine(text)
      ? null
      : serviceInText(text, form.services);
  if (service !== null)
    return settleBox(showText(form, serviceName(service), false));
  return settleBox({
    ...showText(form, text ?? "", text !== null && isUnknownWord(text)),
    target: null,
    read: "",
    keys: reading.keys,
    ...(reading.keys.length === 0 ? {} : { key: NO_KEY, keySite: null }),
  });
}

function takeReading(
  form: CustomConnectorForm,
  reading: PasteReading,
  typed: boolean,
): CustomConnectorForm {
  const [first] = reading.servers;
  const next = changed(form, {
    arrived: false,
    servers: reading.servers.length > 1 ? reading.servers : [],
    serverIndex: 0,
    keys: [],
    found: null,
    warnings: reading.notes.map(noteWords),
    errors: {},
    boxOffer: null,
    keyTrial: null,
    asCustom: false,
  });
  if (first !== undefined) return takeServer(next, first, typed);
  return reading.key === null
    ? takeUnread(next, reading)
    : takeKey(next, reading.key.value, reading.key.header, reading.notes);
}

/**
 * A paste into the box. Null when it only belongs in the text that is there,
 * so the browser pastes it as usual. `replacesAll`: nothing of the box stays.
 */
export function pasteIntoBox(
  form: CustomConnectorForm,
  pasted: string,
  replacesAll: boolean,
): CustomConnectorForm | null {
  // Goes into the box as typed, which keeps it a command. Pasted over all of
  // it, it is read as a new paste.
  if (editsCommand(form) && !replacesAll) return null;
  const reading = readPaste(pasted);
  const loneKey = reading.servers.length === 0 && reading.key !== null;
  return replacesAll || loneKey || /\n/.test(pasted.trim())
    ? takeReading(form, reading, false)
    : null;
}

/**
 * The variables a command in Edit gives a value that its saved command gave
 * none. A name saved bare, as `-e NAME`, is one a key may not fill in, and one
 * left bare loses nothing.
 */
function addedVariables(
  saved: SavedCustomConnector,
  text: string,
): readonly string[] {
  const valued = (line: string) =>
    Object.entries(commandVariables(line))
      .filter(([, value]) => value !== "")
      .map(([name]) => name);
  const before = valued(savedText(saved));
  return valued(text).filter((name) => !before.includes(name));
}

/**
 * Edit on a command keeps the box a command, whatever is typed or pasted into
 * its text, until the whole box is one address.
 */
function editsCommand(form: CustomConnectorForm): boolean {
  return form.mode.kind === "edit" && form.mode.saved.url === null;
}

/** Whether one change put in more than a person types between two of them. */
function arrivesAtOnce(before: string, after: string): boolean {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end += 1;
  return after.length - start - end > 8;
}

export function typeInBox(
  form: CustomConnectorForm,
  box: string,
): CustomConnectorForm {
  return changed(form, {
    box,
    arrived: arrivesAtOnce(form.box, box),
    parsedCommand: false,
    found: null,
    warnings: [],
    errors: withoutErrors(form.errors, ["box"]),
    boxOffer: null,
    asCommand: form.asCommand && box.trim() !== "",
  });
}

function localIPv4(first: number, second: number): boolean {
  return (
    first === 0 ||
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  );
}

/** The cloud check cannot see the computer's loopback or local network.
 * URL normalizes shorthand IPv4 and compresses IPv6, including mapped IPv4. */
function isLocalAddress(address: string): boolean {
  let host: string;
  try {
    host = new URL(address).hostname.replace(/\.$/, "");
  } catch {
    return false;
  }
  if (!host) return false;
  if (host.startsWith("[")) {
    const mapped = /^\[::ffff:([\da-f]+):[\da-f]+\]$/.exec(host);
    if (mapped) {
      const pair = Number.parseInt(mapped[1], 16);
      return localIPv4(pair >> 8, pair & 255);
    }
    return (
      host === "[::]" ||
      host === "[::1]" ||
      /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(host)
    );
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [first, second] = host.split(".").map(Number);
    return localIPv4(first, second);
  }
  return (
    !host.includes(".") ||
    /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)
  );
}

function settleAddress(
  form: CustomConnectorForm,
  text: string,
  url: string,
): CustomConnectorForm {
  const site = siteOf(url);
  const next = { ...(site === null ? form : moveTo(form, site)), read: text };
  const service =
    form.mode.kind === "add" && !form.asCustom
      ? serviceAt(url, form.services)
      : null;
  if (service !== null)
    return {
      ...next,
      target: { kind: "service", catalogueId: service, url },
      warnings: [...next.warnings, ...unusedLines(next)],
    };
  const ready = { ...next, errors: {}, boxOffer: null };
  if (isLocalAddress(url))
    return openAddress(ready, url, { kind: "local" }, null);
  return {
    ...ready,
    target: {
      kind: "web",
      url,
      check: { kind: "checking" },
      open: fieldsOpen(form),
    },
  };
}

/** Reads text that is in the box without having been pasted over all of it. */
function readBox(form: CustomConnectorForm, text: string): PasteReading {
  const reading = readPaste(text);
  // The reader knows its own commands. Any other text is one if the person says so.
  return form.asCommand && reading.text !== null && !hasShellOperators(text)
    ? { ...reading, servers: [readCommand(text)], text: null }
    : reading;
}

/** Whether a command says the same as its reading, so it may stay as written. */
function isPlainCommand(text: string, reading: PasteReading): boolean {
  const [server] = reading.servers;
  return (
    server?.kind === "command" &&
    ((server.variables.length === 0 && isCommandLine(text)) ||
      commandWords(server.address).join("\0") === commandWords(text).join("\0"))
  );
}

/** Takes what the box was read as. A name the person typed stays. */
function takeTyped(
  form: CustomConnectorForm,
  reading: PasteReading,
): CustomConnectorForm {
  const next = takeReading(form, reading, true);
  return form.nameTyped && form.name !== ""
    ? { ...next, name: form.name, nameTyped: true }
    : next;
}

function settleCommand(
  form: CustomConnectorForm,
  text: string,
): CustomConnectorForm {
  const server = hasShellOperators(text) ? null : readCommand(text);
  const { mode } = form;
  const told =
    form.warnings.length > 0 || server === null
      ? form.warnings
      : editsCommand(form) && mode.kind === "edit"
        ? serverWarnings({
            ...server,
            variables: addedVariables(mode.saved, text),
            notes: server.kind === "command" ? server.notes : [],
          })
        : server.kind === "command"
          ? serverWarnings(server)
          : form.warnings;
  return {
    ...showSettled(form, text),
    read: text,
    target: { kind: "command" },
    name: form.nameTyped ? form.name : (server?.name ?? ""),
    warnings: [
      ...told,
      ...unusedLines(form).filter((line) => !told.includes(line)),
    ],
  };
}

/** Reads the box once the person stops typing. Unread text stays as it is. */
export function settleBox(form: CustomConnectorForm): CustomConnectorForm {
  const text = boxText(form);
  if (holdsBrokenMark(text)) return { ...form, target: null, read: "" };
  if (text === form.read) return showSettled(form, text);
  if (isConfigText(text)) return takeTyped(form, readPaste(text));
  if (editsCommand(form)) {
    const url = webAddress(text);
    if (url !== null) return settleAddress(showSettled(form, text), text, url);
    if (text === "") return { ...form, target: null, read: "" };
    return settleCommand(form, text);
  }
  if (
    looksLikeKey(text) &&
    (!text.includes(".") || text.startsWith("eyJ")) &&
    // `NAME=key` is for the reader, which takes only the key of it.
    !/^[A-Za-z_]\w*=[^=]/.test(text)
  )
    return takeKey(form, text, null, []);
  const service =
    form.mode.kind === "add" ? serviceNamed(text, form.services) : null;
  if (service !== null)
    return {
      ...form,
      read: text,
      target: { kind: "service", catalogueId: service, url: null },
      errors: {},
      boxOffer: null,
    };
  const url = webAddress(text);
  if (url !== null) return settleAddress(showSettled(form, text), text, url);
  if (text === "") return { ...form, target: null, read: "" };
  if (form.arrived) {
    const reading = readBox(form, text);
    if (!isPlainCommand(text, reading)) return takeTyped(form, reading);
  }
  if (form.asCommand || isCommandLine(text)) return settleCommand(form, text);
  // A word that was hidden whole stays hidden.
  return Object.values(form.marks).includes(text)
    ? form
    : showSettled(form, text);
}

/** "mcp.acme.example" is Acme. An address of numbers stays as it is. */
function nameFromAddress(url: string): string {
  const { hostname } = new URL(url);
  if (/^[\d.]+$/.test(hostname)) return hostname;
  const [name = ""] = hostname.replace(/^(?:mcp|api|www)\./, "").split(".");
  return readableName(name);
}

/** Whether the address itself holds the key. */
export function keyInAddress(form: CustomConnectorForm): boolean {
  return (
    form.target?.kind === "web" &&
    Object.values(form.marks).some((secret) => !isPlaceholder(secret))
  );
}

function detectedSignIn(
  form: CustomConnectorForm,
  check: AddressCheck,
): CustomConnectorSignIn | null {
  if (hasKey(form) || form.keys.length > 0 || form.keyWanted) return "key";
  if (form.headers.some((row) => sameHeaderName(row.name, "Authorization")))
    return "none";
  const asked = check.kind === "answered" ? check.signIn : null;
  return asked === null && keyInAddress(form) ? "none" : asked;
}

/**
 * Authn's answer about an address, null when it gave none. An answer about an
 * address that is no longer in the box changes nothing.
 */
export function addressChecked(
  form: CustomConnectorForm,
  url: string,
  answer: Pick<CustomConnectorCheckAnswer, "signIn" | "name" | "tools"> | null,
): CustomConnectorForm {
  if (addressToCheck(form) !== url) return form;
  const signIn = answer?.signIn ?? null;
  const check: AddressCheck =
    signIn === null
      ? { kind: "failed" }
      : { kind: "answered", signIn, tools: answer?.tools ?? null };
  return openAddress(form, url, check, answer?.name ?? null);
}

function openAddress(
  form: CustomConnectorForm,
  url: string,
  check: AddressCheck,
  name: string | null,
): CustomConnectorForm {
  // A key that came first is now for the site that answered.
  const site = check.kind === "answered" ? siteOf(url) : null;
  return {
    ...form,
    keySite: form.keySite ?? site,
    headerSite: form.headerSite ?? site,
    target: { kind: "web", url, check, open: true },
    signIn: form.signInChosen ? form.signIn : detectedSignIn(form, check),
    name: form.nameTyped ? form.name : (name ?? nameFromAddress(url)),
  };
}

export function checkAddressAgain(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return form.target?.kind === "web" && form.target.check.kind !== "local"
    ? changed(form, {
        target: { ...form.target, check: { kind: "checking" } },
      })
    : form;
}

export function chooseServer(
  form: CustomConnectorForm,
  index: number,
): CustomConnectorForm {
  const server = form.servers[index];
  if (server === undefined) return form;
  // The key of the server that was chosen before goes with it.
  const taken = form.key.kind === "typed" && form.key.pasted;
  return takeServer(
    changed(form, {
      serverIndex: index,
      ...(taken ? { key: NO_KEY, keySite: null } : {}),
    }),
    server,
    false,
  );
}

/** The form for the pasted servers that are left, or null. */
export function openNextServer(
  form: CustomConnectorForm,
): CustomConnectorForm | null {
  const left = form.servers.filter((_, index) => index !== form.serverIndex);
  const [next] = left;
  return next === undefined
    ? null
    : takeServer(
        {
          ...openAddForm(form.services),
          servers: left.length > 1 ? left : [],
        },
        next,
        false,
      );
}

export function chooseKey(
  form: CustomConnectorForm,
  index: number,
): CustomConnectorForm {
  const chosen = form.keys[index];
  return chosen === undefined
    ? form
    : changed(form, {
        key: { kind: "typed", value: chosen.key, pasted: true },
        keySite: targetSite(form),
        keys: [],
        errors: {},
        found: form.target === null ? `Found ${keyWords(chosen.key)}` : null,
      });
}

export function takeBoxAsKey(form: CustomConnectorForm): CustomConnectorForm {
  return takeKey(changed(form, {}), boxText(form), null, []);
}

export function takeBoxAsCommand(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return settleBox(
    changed(form, { asCommand: true, errors: {}, boxOffer: null, read: "" }),
  );
}

export function addServiceAsCustom(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return settleBox(
    changed(form, { asCustom: true, warnings: [], target: null, read: "" }),
  );
}

export function typeName(
  form: CustomConnectorForm,
  name: string,
): CustomConnectorForm {
  return changed(form, {
    name,
    nameTyped: true,
    errors: withoutErrors(form.errors, ["name"]),
  });
}

export function chooseSignIn(
  form: CustomConnectorForm,
  signIn: CustomConnectorSignIn,
): CustomConnectorForm {
  return changed(form, {
    signIn,
    signInChosen: true,
    errors: {},
    keyTrial: null,
  });
}

function changeKey(
  form: CustomConnectorForm,
  key: CustomConnectorKey,
): CustomConnectorForm {
  return changed(form, {
    key,
    keySite: targetSite(form),
    keyTrial: null,
    errors: withoutErrors(form.errors, ["key", "secret"]),
  });
}

export function typeKey(
  form: CustomConnectorForm,
  value: string,
): CustomConnectorForm {
  return changeKey(form, { kind: "typed", value, pasted: false });
}

export function replaceSavedKey(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return changeKey(form, NO_KEY);
}

export function keepSavedKey(form: CustomConnectorForm): CustomConnectorForm {
  return changeKey(form, { kind: "kept" });
}

/** Between a typed key and a saved secret. */
export function pickSavedSecret(
  form: CustomConnectorForm,
  secretId: string | null,
): CustomConnectorForm {
  return changeKey(form, { kind: "picked", secretId });
}

export function typeKeyHeader(
  form: CustomConnectorForm,
  name: string,
): CustomConnectorForm {
  return changed(form, {
    keyHeader: name,
    keyTrial: null,
    errors: withoutErrors(form.errors, ["keyHeader"]),
  });
}

export function addHeader(form: CustomConnectorForm): CustomConnectorForm {
  return changed(form, {
    headers: [
      ...form.headers,
      {
        id: form.nextHeaderId,
        name: "",
        value: "",
        savedName: null,
        kept: false,
      },
    ],
    nextHeaderId: form.nextHeaderId + 1,
  });
}

function changeHeader(
  form: CustomConnectorForm,
  id: number,
  change: Partial<CustomConnectorHeader>,
  error: CustomConnectorField,
): CustomConnectorForm {
  return changed(form, {
    headers: form.headers.map((row) =>
      row.id === id ? { ...row, ...change } : row,
    ),
    headerSite: targetSite(form),
    keyTrial: null,
    errors: withoutErrors(form.errors, [error]),
  });
}

export function typeHeaderName(
  form: CustomConnectorForm,
  id: number,
  name: string,
): CustomConnectorForm {
  return changeHeader(form, id, { name }, `headerName${id}`);
}

export function typeHeaderValue(
  form: CustomConnectorForm,
  id: number,
  value: string,
): CustomConnectorForm {
  return changeHeader(form, id, { value }, `headerValue${id}`);
}

export function replaceHeaderValue(
  form: CustomConnectorForm,
  id: number,
): CustomConnectorForm {
  return changeHeader(form, id, { kept: false }, `headerValue${id}`);
}

export function removeHeader(
  form: CustomConnectorForm,
  id: number,
): CustomConnectorForm {
  return changed(form, {
    headers: form.headers.filter((row) => row.id !== id),
    keyTrial: null,
    errors: withoutErrors(form.errors, [`headerName${id}`, `headerValue${id}`]),
  });
}

/** What authn's schemas take of a connector's fields. */
const ADDRESS_LIMIT = 2048;
const COMMAND_LIMIT = 1024;
const ARGUMENTS_LIMIT = 64;
const ARGUMENT_LIMIT = 4096;
const NAME_LIMIT = 128;
const KEY_LIMIT = 4096;
const HEADER_VALUE_LIMIT = 8192;

const INSTALL_COMMAND =
  /^(?:npm|pnpm|yarn|bun|pipx?|cargo|go|uv)\s+(?:i|install|add|get)\b/;

/** A line that names a program and options, in a shape no sentence has. */
function mayBeCommand(text: string): boolean {
  return (
    !text.includes("\n") &&
    (/^[\w@~]*[-./\\\d][\w@~./\\:-]*\s+\S/.test(text) ||
      /^[\w-]+\s.*(?:^|\s)--?\w/.test(text))
  );
}

function boxProblem(form: CustomConnectorForm): CustomConnectorForm | null {
  const text = boxText(form);
  const stopped = (
    message: string,
    boxOffer: CustomConnectorForm["boxOffer"],
  ): CustomConnectorForm => ({
    // A word that may be a key is hidden whole. What was read stays readable.
    ...showText(form, text, boxOffer === "key"),
    errors: { box: message },
    boxOffer,
  });
  if (holdsBrokenMark(text))
    return {
      ...form,
      errors: { box: "Paste an address or a command" },
      boxOffer: null,
    };
  if (text === "")
    return stopped(
      hasTypedKey(form) || form.keys.length > 0
        ? "Add the address too"
        : "Paste an address or a command",
      null,
    );
  const { target } = form;
  if (target === null || text !== form.read) {
    if (isConfigText(text)) return stopped(UNREADABLE_CONFIG, null);
    if (/^https?:\/\//i.test(text) && text.length > ADDRESS_LIMIT)
      return stopped("This address is too long", null);
    if (isUnknownWord(text)) return stopped("Not an address", "key");
    return mayBeCommand(text)
      ? stopped("Not an address", "command")
      : stopped("Paste an address or a command", null);
  }
  if (target.kind === "command") {
    if (hasShellOperators(text)) return stopped("Paste one command only", null);
    if (INSTALL_COMMAND.test(text))
      return stopped("This only installs it", null);
    const [command = "", ...args] = commandWords(text);
    if (
      command.length > COMMAND_LIMIT ||
      args.length > ARGUMENTS_LIMIT ||
      args.some((arg) => arg.length > ARGUMENT_LIMIT)
    )
      return stopped("This command is too long", null);
  }
  if (target.kind === "web" && isGithubMcpUrl(target.url))
    return stopped(GITHUB_ACCOUNT_COPY.reserved, null);
  if (lockedChange(form) === "address")
    return stopped(DISCONNECT_FIRST.address, null);
  return null;
}

type Problems = Partial<Record<CustomConnectorField, string>>;

/** Whether a header can carry this value. */
function canBeSent(value: string): boolean {
  return /^[ -~]*$/.test(value);
}

function nameProblems(
  form: CustomConnectorForm,
  taken: readonly string[],
): Problems {
  const name = form.name.trim();
  if (name === "") return { name: "Add a name" };
  if (name.length > NAME_LIMIT) return { name: "This name is too long" };
  const own = form.mode.kind === "edit" ? form.mode.saved.name : null;
  return name !== own && taken.includes(name)
    ? { name: "This name is taken" }
    : {};
}

function headerNameProblem(name: string): string | null {
  if (name.trim() === "") return "Add a name";
  return isCustomHeaderName(name.trim()) ? null : "This header can’t be set";
}

function keyProblems(form: CustomConnectorForm): Problems {
  if (form.signIn === null) return { signIn: "Choose a sign-in" };
  if (lockedChange(form) === "signIn")
    return { signIn: DISCONNECT_FIRST.signIn };
  if (form.signIn !== "key" || keyReplacedByHeader(form)) return {};
  const problems: Problems = {};
  if (form.keys.length > 0) problems.keys = "Choose a key";
  else if (form.key.kind === "picked") {
    if (form.key.secretId === null) problems.secret = "Choose a secret";
  } else if (form.key.kind === "typed") {
    const { value } = form.key;
    if (value === "") problems.key = "Paste the key";
    else if (!canBeSent(value)) problems.key = "This key can’t be sent";
    else if (value.length > KEY_LIMIT) problems.key = "This key is too long";
  }
  const header = headerNameProblem(shownKeyHeader(form));
  if (header !== null) problems.keyHeader = header;
  return problems;
}

function headerValueProblem(row: CustomConnectorHeader): string | null {
  if (row.kept) return null;
  const value = row.value.trim();
  if (value === "") return "Add a value";
  if (!canBeSent(value)) return "This value can’t be sent";
  return value.length > HEADER_VALUE_LIMIT ? "This value is too long" : null;
}

function headerProblems(headers: readonly CustomConnectorHeader[]): Problems {
  const problems: Problems = {};
  headers.forEach((row, index) => {
    const name = headerNameProblem(row.name);
    const value = headerValueProblem(row);
    if (name !== null) problems[`headerName${row.id}`] = name;
    else if (
      headers
        .slice(0, index)
        .some((earlier) => sameHeaderName(earlier.name, row.name))
    )
      problems[`headerName${row.id}`] = "This name is taken";
    else if (value !== null) problems[`headerValue${row.id}`] = value;
  });
  return problems;
}

/** A key as it is sent: `Authorization` adds `Bearer` itself. */
function cleanKey(form: CustomConnectorForm): CustomConnectorKey {
  const { key } = form;
  if (key.kind !== "typed") return key;
  const value = key.value.trim();
  return {
    ...key,
    value: sameHeaderName(shownKeyHeader(form), "Authorization")
      ? value.replace(/^(?:authorization:\s*)?bearer(?:\s+|$)/i, "")
      : value,
  };
}

/** What Add, Save or Connect does next. */
export type CustomConnectorStep =
  /**
   * Something is missing: `errors` says what. Without an error, Add has just
   * left something out, and `warnings` says so before the next press saves.
   */
  | "stopped"
  /** The address is still being checked. Submit again on its answer. */
  | "waiting"
  /** Start the connection of `target.catalogueId`. */
  | "use-service"
  | "save";

/** Reads what was typed letter by letter, which the box still holds as written. */
function readBeforeSave(form: CustomConnectorForm): CustomConnectorForm {
  const { mode, target } = form;
  const text = boxText(form);
  if (text === form.read && (form.parsedCommand || isConfigText(text)))
    return form;
  if (editsCommand(form)) {
    if (
      mode.kind !== "edit" ||
      target?.kind !== "command" ||
      hasShellOperators(text)
    )
      return form;
    // A variable typed in goes, as in Add. One the saved command had stays.
    const added = addedVariables(mode.saved, text);
    if (added.length === 0) return form;
    const bare = Object.keys(commandVariables(savedText(mode.saved)));
    const kept = withoutVariables(text, added, bare);
    return { ...showText(form, kept, false), read: kept };
  }
  if (
    text === "" ||
    holdsBrokenMark(text) ||
    (target !== null && target.kind !== "command" && text === form.read) ||
    (mode.kind === "edit" && text === savedText(mode.saved).trim())
  )
    return form;
  const reading = readBox(form, text);
  return reading.text !== null || isPlainCommand(text, reading)
    ? form
    : takeTyped(form, reading);
}

export function submitCustomConnector(
  form: CustomConnectorForm,
  taken: readonly string[],
): { readonly form: CustomConnectorForm; readonly step: CustomConnectorStep } {
  const settled = readBeforeSave(
    settleBox({ ...form, pressed: false, formError: null }),
  );
  const unseen = settled.warnings.some(
    (warning) => !form.warnings.includes(warning),
  );
  const stopped = boxProblem(settled);
  if (stopped !== null) return { form: stopped, step: "stopped" };
  if (addressToCheck(settled) !== null)
    return unseen
      ? { form: settled, step: "stopped" }
      : { form: { ...settled, pressed: true }, step: "waiting" };
  if (settled.target?.kind === "service")
    return { form: settled, step: unseen ? "stopped" : "use-service" };
  const ready: CustomConnectorForm = {
    ...settled,
    boxOffer: null,
    keyTrial: null,
    name: settled.name.trim(),
    key: cleanKey(settled),
    headers: settled.headers.filter(
      (row) => row.kept || row.name.trim() !== "" || row.value !== "",
    ),
  };
  const errors: Problems = {
    ...nameProblems(ready, taken),
    ...(ready.target?.kind === "web"
      ? { ...keyProblems(ready), ...headerProblems(ready.headers) }
      : {}),
  };
  return {
    form: { ...ready, errors },
    step: unseen || Object.keys(errors).length > 0 ? "stopped" : "save",
  };
}

/** The field to put the cursor in, the topmost one with an error. */
export function firstProblem(
  form: CustomConnectorForm,
): CustomConnectorField | null {
  const fields: readonly CustomConnectorField[] = [
    "box",
    "name",
    "signIn",
    "keys",
    "key",
    "secret",
    "keyHeader",
    ...form.headers.flatMap(
      ({ id }) => [`headerName${id}`, `headerValue${id}`] as const,
    ),
  ];
  return fields.find((field) => form.errors[field] !== undefined) ?? null;
}

/**
 * The answer to a try of the key and headers before a save. Null when the try
 * gave none, so this is not for a save that tried nothing. Only a key that was
 * not accepted stops the save, and the person may add it anyway.
 */
export function trialAnswered(
  form: CustomConnectorForm,
  accepted: boolean | null,
): { readonly form: CustomConnectorForm; readonly step: "stopped" | "save" } {
  if (accepted === true || form.signIn !== "key" || keyReplacedByHeader(form))
    return { form, step: "save" };
  const message =
    accepted === false
      ? "The server refused this key"
      : "Couldn’t test this key";
  return {
    form: {
      ...form,
      keyTrial: accepted === false ? "refused" : "untested",
      errors:
        form.key.kind === "picked" ? { secret: message } : { key: message },
    },
    step: "stopped",
  };
}

/** Somebody else changed the connector since the form saw it. */
export function connectorChanged(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return { ...form, formError: "This connector changed. Reopen it to edit." };
}

/** Authn refused the save. `secretName` names the picked secret, if any. */
export function saveRefused(
  form: CustomConnectorForm,
  code: string | null,
  secretName: string | null,
): CustomConnectorForm {
  const { mode, target } = form;
  const editing = mode.kind === "edit";
  switch (code) {
    case "name_taken":
      return { ...form, errors: { name: "This name is taken" } };
    case "forbidden":
    case "environment_action_forbidden":
      return {
        ...form,
        formError: "You can’t change connectors here any more",
      };
    case "revision_conflict":
      if (editing) return connectorChanged(form);
      break;
    case "connector_connected": {
      const moved =
        !editing || target?.kind !== "web" || target.url !== mode.saved.url;
      return {
        ...form,
        errors: moved
          ? { box: DISCONNECT_FIRST.address }
          : { signIn: DISCONNECT_FIRST.signIn },
      };
    }
    case "oauth_client_unconfigured":
      return {
        ...form,
        errors: { signIn: "No browser login here. Use an API key" },
      };
    case "connector_credential_conflict":
      // A key or headers stand in the way of a browser login.
      if (form.signIn === "browser")
        return {
          ...form,
          errors: { signIn: "Remove the key and headers to use this login" },
        };
      break;
    case "secret_destination_mismatch":
    case "secret_not_bindable":
      if (secretName !== null && form.key.kind === "picked")
        return {
          ...form,
          errors: { secret: `${secretName} can’t be sent to this address` },
        };
      break;
  }
  return {
    ...form,
    formError: `Couldn’t ${editing ? "save" : "add"} this connector. Try again.`,
  };
}

/** The command was saved, and a computer could not start it. */
export function commandNotStarted(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return {
    ...form,
    formError: "Couldn’t start this command. Check it and try again.",
  };
}

/** The browser sign-in ended without connecting. */
export function signInNotFinished(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return { ...form, formError: "Sign-in wasn’t finished" };
}
