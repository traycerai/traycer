import type {
  CustomConnectorCheckAnswer,
  CustomConnectorCheckBody,
  CustomConnectorCredentialPatch,
  CustomConnectorSignIn,
  CustomHeaderChanges,
} from "./custom-connector-requests";
import {
  boxText,
  defaultKeyHeader,
  keyReplacedByHeader,
  onSavedSite,
  sameHeaderName,
  shownKeyHeader,
  type CustomConnectorForm,
  type CustomConnectorHeader,
  type CustomConnectorKey,
  type SavedCustomConnector,
} from "./custom-connector-form";
import { commandWords } from "./custom-connector-paste";

/**
 * What the custom connector form sends to authn, from a form that
 * `submitCustomConnector` let through. authn puts a key and headers together;
 * nothing here does.
 */

/** Where the connector runs: the part a released app's save sends as well. */
export interface CustomConnectorDefinition {
  readonly name: string;
  readonly transport: "http" | "stdio";
  readonly url: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
}

/** The credential part of a create. Its absent fields are a released app's too. */
export interface CustomConnectorCreateCredential {
  readonly pat: string | null;
  readonly customHeaders: Readonly<Record<string, string>> | null;
  readonly patSecretId?: string;
  readonly keyHeader?: string;
  readonly oauth?: true;
}

/** A command has no credential, so an edit to one clears what was saved. */
export type CustomConnectorPatchCredential =
  | CustomConnectorCredentialPatch
  | { readonly pat: null; readonly customHeaders: null }
  /** A service's own row takes its key as a released app sends it. */
  | {
      readonly customHeaders: null;
      readonly pat?: string;
      readonly patSecretId?: string;
    }
  | Readonly<Record<string, never>>;

export function customConnectorDefinition(
  form: CustomConnectorForm,
): CustomConnectorDefinition {
  const { mode, name, target } = form;
  if (target?.kind === "web")
    return {
      name,
      transport: "http",
      url: target.url,
      command: null,
      args: [],
    };
  const saved = mode.kind === "edit" ? mode.saved : null;
  const [command = "", ...args] = commandWords(boxText(form));
  // An untouched command goes back as it was saved, not as the box spells it.
  const unchanged =
    saved?.command != null &&
    [command, ...args].join("\0") === [saved.command, ...saved.args].join("\0");
  return {
    name,
    transport: "stdio",
    url: null,
    command: unchanged ? saved.command : command,
    args: unchanged ? saved.args : args,
  };
}

/** The sign-in a save leaves the connector with. */
function savedSignIn(form: CustomConnectorForm): CustomConnectorSignIn {
  // A header sent in place of the key leaves the key without a use.
  return keyReplacedByHeader(form) ? "none" : (form.signIn ?? "none");
}

/** Null for the address's own default, which is what a released app saves. */
export function savedKeyHeader(form: CustomConnectorForm): string | null {
  const name = shownKeyHeader(form).trim();
  return sameHeaderName(name, defaultKeyHeader(form)) ? null : name;
}

function typedHeaders(
  headers: readonly CustomConnectorHeader[],
): Record<string, string> {
  return Object.fromEntries(
    headers
      .filter((row) => !row.kept)
      .map((row) => [row.name.trim(), row.value.trim()]),
  );
}

function keyFields(key: CustomConnectorKey): {
  readonly pat?: string;
  readonly patSecretId?: string;
} {
  if (key.kind === "typed") return { pat: key.value };
  return key.kind === "picked" && key.secretId !== null
    ? { patSecretId: key.secretId }
    : {};
}

export function createCredential(
  form: CustomConnectorForm,
): CustomConnectorCreateCredential {
  if (form.target?.kind !== "web") return { pat: null, customHeaders: null };
  const headers = typedHeaders(form.headers);
  const extra = {
    pat: null,
    customHeaders: Object.keys(headers).length > 0 ? headers : null,
  };
  switch (savedSignIn(form)) {
    case "none":
      return extra;
    case "browser":
      return { ...extra, oauth: true };
    case "key": {
      const keyHeader = savedKeyHeader(form);
      return {
        ...extra,
        ...keyFields(form.key),
        ...(keyHeader === null ? {} : { keyHeader }),
      };
    }
  }
}

function headerChanges(
  form: CustomConnectorForm,
  saved: readonly string[],
): CustomHeaderChanges | null {
  const set = typedHeaders(form.headers);
  const kept = form.headers.filter((row) => row.kept);
  const rename = kept.flatMap(({ name, savedName }) =>
    savedName === null || name.trim() === savedName
      ? []
      : [{ from: savedName, to: name.trim() }],
  );
  const remove = saved.filter(
    (name) =>
      !kept.some((row) => row.savedName === name) &&
      !Object.keys(set).some((typed) => sameHeaderName(typed, name)),
  );
  return Object.keys(set).length + rename.length + remove.length === 0
    ? null
    : { set, remove, ...(rename.length === 0 ? {} : { rename }) };
}

/**
 * The credential part of an edit. Empty when neither the sign-in, the key nor
 * a header changed: authn then keeps the credential it has.
 */
export function patchCredential(
  form: CustomConnectorForm,
): CustomConnectorPatchCredential {
  // `customHeaders: null` removes headers and the key's own header: a connector
  // that has either takes the key as an edit, which keeps what it does not name.
  if (form.mode.kind === "key-only") {
    if (form.headers.length === 0 && savedKeyHeader(form) === null)
      return { customHeaders: null, ...keyFields(form.key) };
    // An older app saved the key as a header: the new key takes its place.
    const remove = form.headers
      .filter(({ name }) => sameHeaderName(name, shownKeyHeader(form)))
      .map(({ name }) => name);
    return {
      signIn: "key",
      keyHeader: savedKeyHeader(form),
      ...keyFields(form.key),
      ...(remove.length === 0
        ? {}
        : { customHeaderChanges: { set: {}, remove } }),
    };
  }
  const saved = form.mode.kind === "edit" ? form.mode.saved : null;
  if (form.target?.kind !== "web")
    return saved?.url == null ? {} : { pat: null, customHeaders: null };
  const before = saved?.signIn ?? null;
  const signIn = savedSignIn(form);
  const changes = headerChanges(form, before?.headerNames ?? []);
  const customHeaderChanges =
    changes === null ? {} : { customHeaderChanges: changes };
  if (signIn !== "key")
    return before?.signIn === signIn && changes === null
      ? {}
      : { signIn, ...customHeaderChanges };
  const keyHeader = savedKeyHeader(form);
  const sameKey =
    onSavedSite(form) &&
    (form.key.kind === "kept" ||
      (form.key.kind === "picked" && form.key.secretId === before?.secret?.id));
  return sameKey &&
    before?.signIn === "key" &&
    before.keyHeader === keyHeader &&
    changes === null
    ? {}
    : {
        signIn,
        keyHeader,
        ...(sameKey ? {} : keyFields(form.key)),
        ...customHeaderChanges,
      };
}

/**
 * The credential part of a second Add. The first one saved `added`, whose
 * browser sign-in did not finish or whose command did not start, and the form
 * may have changed since.
 */
export function patchAddedCredential(
  form: CustomConnectorForm,
  added: CustomConnectorForm,
): CustomConnectorPatchCredential {
  const saved: SavedCustomConnector = {
    ...customConnectorDefinition(added),
    signIn:
      added.target?.kind === "web"
        ? {
            signIn: "browser",
            keyHeader: null,
            secret: null,
            headerNames: Object.keys(typedHeaders(added.headers)),
          }
        : null,
    connected: false,
  };
  return patchCredential({ ...form, mode: { kind: "edit", saved } });
}

/**
 * What to try before saving, or null when nothing about the connection needs
 * it or can be tried: a saved header's value is never here to send, and the
 * connector's own saved key is not one authn tries by its id. Half of what
 * would be sent is never tried. A test that names a saved secret belongs to a
 * press on Add or Save only.
 */
export function trialBody(
  form: CustomConnectorForm,
): CustomConnectorCheckBody | null {
  const { target } = form;
  if (
    target?.kind !== "web" ||
    target.check.kind === "local" ||
    target.check.kind === "failed" ||
    form.headers.some((row) => row.kept) ||
    (form.mode.kind === "edit" &&
      form.mode.saved.url === target.url &&
      Object.keys(patchCredential(form)).length === 0)
  )
    return null;
  const signIn = savedSignIn(form);
  const headers = typedHeaders(form.headers);
  const withHeaders = Object.keys(headers).length > 0 ? { headers } : {};
  if (signIn === "none")
    return Object.keys(headers).length > 0
      ? { url: target.url, ...withHeaders }
      : null;
  if (signIn === "browser") return null;
  const { pat, patSecretId } = keyFields(form.key);
  if (pat === undefined && patSecretId === undefined) return null;
  return {
    url: target.url,
    ...(pat === undefined ? {} : { key: pat }),
    ...(patSecretId === undefined ? {} : { secretId: patSecretId }),
    keyHeader: savedKeyHeader(form),
    ...withHeaders,
  };
}

/** How a saved command did on a computer that was asked to start it. */
export type CommandStart =
  | { readonly kind: "started"; readonly tools: number }
  | { readonly kind: "needs-key" }
  | { readonly kind: "needs-sign-in" }
  /** Still starting, or no computer could say. */
  | { readonly kind: "not-checked" };

/** How the added connector stands, as the form's last screen says it. */
export type CustomConnectorOutcome =
  | { readonly kind: "saved" }
  /** A command that no computer was asked to start. */
  | { readonly kind: "added" }
  | {
      readonly kind: "command";
      readonly start: CommandStart;
      readonly edited: boolean;
    }
  | { readonly kind: "connected"; readonly tools: number | null }
  | { readonly kind: "key-refused" }
  /** Only headers were sent, and the server refused them. */
  | { readonly kind: "headers-refused" }
  | { readonly kind: "not-checked" };

export type CustomConnectorTrial = Pick<
  CustomConnectorCheckAnswer,
  "accepted" | "tools"
>;

/** How the last try ended, for "Add anyway", which tries nothing again. */
export function lastTrial(
  form: CustomConnectorForm,
): CustomConnectorTrial | null {
  return form.keyTrial === null
    ? null
    : { accepted: form.keyTrial === "refused" ? false : null, tools: null };
}

/** `trial` is the answer to `trialBody`, null when nothing was tried. */
export function customConnectorOutcome(
  form: CustomConnectorForm,
  trial: CustomConnectorTrial | null,
): CustomConnectorOutcome {
  const { mode, target } = form;
  if (mode.kind === "edit") return { kind: "saved" };
  if (target?.kind !== "web") return { kind: "added" };
  if (trial !== null) {
    if (trial.accepted === true)
      return { kind: "connected", tools: trial.tools };
    if (trial.accepted === null) return { kind: "not-checked" };
    return savedSignIn(form) === "key"
      ? { kind: "key-refused" }
      : { kind: "headers-refused" };
  }
  return target.check.kind === "answered" &&
    target.check.signIn === "none" &&
    savedSignIn(form) === "none"
    ? { kind: "connected", tools: target.check.tools }
    : { kind: "not-checked" };
}
