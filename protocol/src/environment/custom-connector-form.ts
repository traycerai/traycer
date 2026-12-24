import { CONNECTOR_CATALOGUE, isGithubMcpUrl } from "./connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "./connector-installs";
import {
  commandName,
  commandWords,
  hasShellOperators,
  hideSecrets,
  holdsBrokenMark,
  isCommandLine,
  keyEnding,
  looksLikeKey,
  commandLine,
  readableName,
  readPaste,
  revealSecrets,
  webAddress,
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
 * the box a moment after the last key press, asks authn about an address while
 * `addressToCheck` names one, and sends what `submitCustomConnector` answers.
 */

/** A connector as the edit form opens on it. No value of it is ever here. */
export interface SavedCustomConnector {
  readonly name: string;
  readonly url: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
  /** Null for a command, which holds no credential. */
  readonly signIn: CustomConnectorSignInAnswer | null;
}

export type CustomConnectorMode =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: SavedCustomConnector }
  /** A service that takes a key and nothing else, so only the key is asked for. */
  | { readonly kind: "key-only"; readonly service: string };

/** What authn answered about an address. */
export type AddressCheck =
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
      /** The site it was given for. Null for a key that came before any address. */
      readonly origin: string | null;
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
  /** The box's real text when it was last read. */
  readonly read: string;
  readonly target: CustomConnectorTarget | null;
  /** The person or the paste says the box holds a command. */
  readonly asCommand: boolean;
  /** The person wants their own connector for a service Traycer has. */
  readonly asCustom: boolean;
  readonly name: string;
  readonly nameTyped: boolean;
  readonly signIn: CustomConnectorSignIn | null;
  readonly signInChosen: boolean;
  readonly key: CustomConnectorKey;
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
  origin: null,
};

const EMPTY_FORM: Omit<CustomConnectorForm, "mode" | "services"> = {
  box: "",
  marks: {},
  read: "",
  target: null,
  asCommand: false,
  asCustom: false,
  name: "",
  nameTyped: false,
  signIn: null,
  signInChosen: false,
  key: NO_KEY,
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
}): CustomConnectorForm {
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
  };
}

export function openEditForm(saved: SavedCustomConnector): CustomConnectorForm {
  const line = saved.url ?? commandLine([saved.command ?? "", ...saved.args]);
  const { text, marks } = hideSecrets(line, false);
  const signIn = saved.signIn?.signIn ?? null;
  const secret = saved.signIn?.secret ?? null;
  const headers = saved.signIn?.headerNames ?? [];
  return {
    ...EMPTY_FORM,
    mode: { kind: "edit", saved },
    services: [],
    box: text,
    marks,
    read: line,
    asCommand: saved.url === null,
    target:
      saved.url === null
        ? { kind: "command" }
        : {
            kind: "web",
            url: saved.url,
            check: {
              kind: "answered",
              signIn: signIn ?? "none",
              tools: null,
            },
            open: true,
          },
    name: saved.name,
    nameTyped: true,
    signIn,
    signInChosen: true,
    key: savedKey(secret),
    keyHeader: saved.signIn?.keyHeader ?? null,
    headers: headers.map((name, id) => ({
      id,
      name,
      value: "",
      savedName: name,
      kept: true,
    })),
    nextHeaderId: headers.length,
  };
}

function savedKey(
  secret: CustomConnectorSignInAnswer["secret"],
): CustomConnectorKey {
  if (secret === null) return NO_KEY;
  return secret.owned
    ? { kind: "kept" }
    : { kind: "picked", secretId: secret.id };
}

/** What stands for the box: each mark in it back as its secret. */
export function boxText(form: CustomConnectorForm): string {
  return revealSecrets(form.box, form.marks).trim();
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
    form.mode.saved.signIn?.secret?.owned === true &&
    form.key.kind !== "kept" &&
    onSavedSite(form)
  );
}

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
  const { text: box, marks } = hideSecrets(text, whole);
  return { ...form, box, marks };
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
  }
}

function foundWords(server: PastedServer): string | null {
  const parts = [server.kind === "command" ? "a command" : "an address"];
  if (server.name !== "") parts.push("a name");
  if (server.key !== "") parts.push(keyWords(server.key));
  if (server.headers.length === 1) parts.push("a header");
  if (server.headers.length > 1) parts.push(`${server.headers.length} headers`);
  return parts.length > 1 ? `Found ${listed(parts)}` : null;
}

function serverWarnings(server: PastedServer): readonly string[] {
  return server.variables.length > 0
    ? [`${listed(server.variables)} not saved: commands can’t use keys`]
    : server.notes.map(noteWords);
}

/** Fills the form from one pasted server. An edit of the same site keeps its saved headers. */
function takeServer(
  form: CustomConnectorForm,
  server: PastedServer,
): CustomConnectorForm {
  const editing = form.mode.kind === "edit";
  const site = siteOf(webAddress(server.address));
  const sameSite = editing && site !== null && site === targetSite(form);
  const held = editing
    ? form.headers
        .filter(
          (row) =>
            row.savedName !== null &&
            !server.headers.some((header) =>
              sameHeaderName(header.name, row.name),
            ),
        )
        .map((row) => (sameSite ? row : { ...row, value: "", kept: false }))
    : [];
  const keepsKey = sameSite && form.key.kind !== "typed" && server.key === "";
  const next: CustomConnectorForm = {
    ...form,
    ...EMPTY_FORM,
    servers: form.servers,
    serverIndex: form.serverIndex,
    name: server.name === "" && editing ? form.name : server.name,
    nameTyped: server.name !== "" || editing,
    asCommand: server.kind === "command",
    key: keepsKey
      ? form.key
      : {
          kind: "typed",
          value: server.key,
          pasted: server.key !== "",
          origin: site,
        },
    keyHeader: keepsKey ? form.keyHeader : server.keyHeader,
    signIn: sameSite && server.key === "" ? form.signIn : null,
    signInChosen: sameSite && server.key === "",
    keyWanted: server.wantsKey && server.key === "",
    keys: server.keys,
    headers: [
      ...held,
      ...server.headers.map((header, index) => ({
        id: form.nextHeaderId + index,
        name: header.name,
        value: header.value,
        savedName: null,
        kept: false,
      })),
    ],
    nextHeaderId: form.nextHeaderId + server.headers.length,
    found: foundWords(server),
    warnings: serverWarnings(server),
  };
  return settleBox(showText(next, server.address, false));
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
    key: {
      kind: "typed",
      value: key,
      pasted: true,
      origin: targetSite(form),
    },
    keyHeader: header ?? form.keyHeader,
    keys: [],
    found: `Found ${keyWords(key)}`,
    warnings: notes.map(noteWords),
    errors: {},
    boxOffer: null,
    keyTrial: null,
    signIn: web ? "key" : form.signIn,
    signInChosen: web || form.signInChosen,
  };
  return form.target === null || form.target.kind === "service"
    ? { ...next, target: null, read: "", box: "", marks: {} }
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

function takeUnread(
  form: CustomConnectorForm,
  reading: PasteReading,
): CustomConnectorForm {
  const { text } = reading;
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
  });
}

function takeReading(
  form: CustomConnectorForm,
  reading: PasteReading,
): CustomConnectorForm {
  const [first] = reading.servers;
  const next = changed(form, {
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
  if (first !== undefined) return takeServer(next, first);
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
  const reading = readPaste(pasted);
  const loneKey = reading.servers.length === 0 && reading.key !== null;
  return replacesAll || loneKey || /\n/.test(pasted.trim())
    ? takeReading(form, reading)
    : null;
}

export function typeInBox(
  form: CustomConnectorForm,
  box: string,
): CustomConnectorForm {
  return changed(form, {
    box,
    found: null,
    warnings: [],
    errors: withoutErrors(form.errors, ["box"]),
    boxOffer: null,
    asCommand: form.asCommand && box.trim() !== "",
  });
}

/** Clears what was given for the site the address has left. */
function leaveSite(
  form: CustomConnectorForm,
  url: string,
): CustomConnectorForm {
  const from = siteOf(webAddress(form.read));
  const to = siteOf(url);
  if (from === null || from === to) return form;
  const { key } = form;
  const saved = key.kind !== "typed" || form.headers.some((row) => row.kept);
  const keyGoes =
    key.kind === "typed"
      ? key.value !== "" && key.origin !== null && key.origin !== to
      : true;
  const headersGo = form.headers.some((row) => row.kept || row.value !== "");
  const next = { ...form, keyWanted: false };
  if (!keyGoes && !headersGo) return next;
  return {
    ...next,
    key: keyGoes ? NO_KEY : key,
    headers: form.headers.map((row) => ({ ...row, value: "", kept: false })),
    found: null,
    warnings: [
      `New address, ${saved ? "saved " : ""}${listed([
        ...(keyGoes ? ["key"] : []),
        ...(headersGo ? ["header values"] : []),
      ])} cleared`,
    ],
  };
}

function settleAddress(
  form: CustomConnectorForm,
  text: string,
  url: string,
): CustomConnectorForm {
  const next = { ...leaveSite(form, url), read: text };
  const service =
    form.mode.kind === "add" && !form.asCustom
      ? serviceAt(url, form.services)
      : null;
  if (service !== null)
    return {
      ...next,
      target: { kind: "service", catalogueId: service, url },
      warnings:
        hasTypedKey(next) || next.keys.length > 0
          ? ["Key not used"]
          : next.warnings,
    };
  return {
    ...next,
    errors: {},
    boxOffer: null,
    target: {
      kind: "web",
      url,
      check: { kind: "checking" },
      open: fieldsOpen(form),
    },
  };
}

/** Reads the box once the person stops typing. Unread text stays as it is. */
export function settleBox(form: CustomConnectorForm): CustomConnectorForm {
  const text = boxText(form);
  if (holdsBrokenMark(text)) return { ...form, target: null, read: "" };
  if (text === form.read) return showSettled(form, text);
  if (looksLikeKey(text) && (!text.includes(".") || text.startsWith("eyJ")))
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
  if (form.asCommand || isCommandLine(text))
    return {
      ...showSettled(form, text),
      read: text,
      target: { kind: "command" },
      name: form.nameTyped ? form.name : commandName(commandWords(text)),
    };
  return text === "" ? { ...form, target: null, read: "" } : form;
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
  return form.target?.kind === "web" && Object.keys(form.marks).length > 0;
}

function detectedSignIn(
  form: CustomConnectorForm,
  check: AddressCheck,
): CustomConnectorSignIn | null {
  if (
    hasTypedKey(form) ||
    form.key.kind !== "typed" ||
    form.keys.length > 0 ||
    form.keyWanted
  )
    return "key";
  if (
    keyInAddress(form) ||
    form.headers.some((row) => sameHeaderName(row.name, "Authorization"))
  )
    return "none";
  return check.kind === "answered" ? check.signIn : null;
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
  return {
    ...form,
    target: { kind: "web", url, check, open: true },
    signIn: form.signInChosen ? form.signIn : detectedSignIn(form, check),
    name: form.nameTyped ? form.name : (answer?.name ?? nameFromAddress(url)),
  };
}

export function checkAddressAgain(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return form.target?.kind === "web"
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
  return server === undefined
    ? form
    : takeServer(changed(form, { serverIndex: index }), server);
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
        key: {
          kind: "typed",
          value: chosen.key,
          pasted: true,
          origin: targetSite(form),
        },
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
    keyTrial: null,
    errors: withoutErrors(form.errors, ["key", "secret"]),
  });
}

export function typeKey(
  form: CustomConnectorForm,
  value: string,
): CustomConnectorForm {
  return changeKey(form, {
    kind: "typed",
    value,
    pasted: false,
    origin: targetSite(form),
  });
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
    ...showText(form, text, isUnknownWord(text)),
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
    if (isUnknownWord(text)) return stopped("Not an address", "key");
    return stopped("Not an address", mayBeCommand(text) ? "command" : null);
  }
  if (target.kind === "command") {
    if (hasShellOperators(text)) return stopped("Paste one command only", null);
    if (INSTALL_COMMAND.test(text))
      return stopped("This only installs it", null);
  }
  if (target.kind === "web" && isGithubMcpUrl(target.url))
    return stopped(GITHUB_ACCOUNT_COPY.reserved, null);
  return null;
}

type Problems = Partial<Record<CustomConnectorField, string>>;

function nameProblems(
  form: CustomConnectorForm,
  taken: readonly string[],
): Problems {
  const name = form.name.trim();
  if (name === "") return { name: "Add a name" };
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
  if (form.signIn !== "key" || keyReplacedByHeader(form)) return {};
  const problems: Problems = {};
  if (form.keys.length > 0) problems.keys = "Choose a key";
  else if (form.key.kind === "picked") {
    if (form.key.secretId === null) problems.secret = "Choose a secret";
  } else if (form.key.kind === "typed" && form.key.value === "")
    problems.key = "Paste the key";
  const header = headerNameProblem(shownKeyHeader(form));
  if (header !== null) problems.keyHeader = header;
  return problems;
}

function headerProblems(headers: readonly CustomConnectorHeader[]): Problems {
  const problems: Problems = {};
  headers.forEach((row, index) => {
    const name = headerNameProblem(row.name);
    if (name !== null) problems[`headerName${row.id}`] = name;
    else if (
      headers
        .slice(0, index)
        .some((earlier) => sameHeaderName(earlier.name, row.name))
    )
      problems[`headerName${row.id}`] = "This name is taken";
    else if (!row.kept && row.value.trim() === "")
      problems[`headerValue${row.id}`] = "Add a value";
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
      ? value.replace(/^(?:authorization:\s*)?bearer\s+/i, "")
      : value,
  };
}

/** What Add, Save or Connect does next. */
export type CustomConnectorStep =
  /** Something is missing: `errors` says what. */
  | "stopped"
  /** The address is still being checked. Submit again on its answer. */
  | "waiting"
  /** Start the connection of `target.catalogueId`. */
  | "use-service"
  | "save";

export function submitCustomConnector(
  form: CustomConnectorForm,
  taken: readonly string[],
): { readonly form: CustomConnectorForm; readonly step: CustomConnectorStep } {
  const settled = settleBox({ ...form, pressed: false, formError: null });
  if (addressToCheck(settled) !== null)
    return { form: { ...settled, pressed: true }, step: "waiting" };
  const stopped = boxProblem(settled);
  if (stopped !== null) return { form: stopped, step: "stopped" };
  if (settled.target?.kind === "service")
    return { form: settled, step: "use-service" };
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
    step: Object.keys(errors).length > 0 ? "stopped" : "save",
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
 * The answer to trying the key and headers before a save, null when there was
 * none. Only a key that was not accepted stops the save, and the person may
 * add it anyway.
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

/** Authn refused the save. `secretName` names the picked secret, if any. */
export function saveRefused(
  form: CustomConnectorForm,
  code: string | null,
  secretName: string | null,
): CustomConnectorForm {
  const editing = form.mode.kind === "edit";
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
      if (editing)
        return {
          ...form,
          formError: "This connector changed. Reopen it to edit.",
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

/** The browser sign-in ended without connecting. */
export function signInNotFinished(
  form: CustomConnectorForm,
): CustomConnectorForm {
  return { ...form, formError: "Sign-in wasn’t finished" };
}
