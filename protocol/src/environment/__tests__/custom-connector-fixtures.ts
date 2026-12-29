import {
  addressChecked,
  addressToCheck,
  openAddForm,
  pasteIntoBox,
  settleBox,
  typeInBox,
  type CustomConnectorForm,
  type SavedCustomConnector,
} from "../custom-connector-form";
import type {
  CustomConnectorSignIn,
  CustomConnectorSignInAnswer,
} from "../custom-connector-requests";

/**
 * Made-up secrets. They are put together here because the repository's secret
 * scan takes a whole one in a file for a real key.
 */
export const KEY = ["sk", "acme", "83hd72ks91"].join("-");
export const LIVE_KEY = ["sk", "live", "83hd72ks91"].join("-");
export const TEST_KEY = ["sk", "test", "11ab22cd33"].join("-");
export const TOKEN = ["7Hq2ZpXw", "9LmT4vR8"].join("");
export const DOTTED_KEY = ["ab12cd", "ef34gh", "ij56kl"].join(".");
export const SLASHED_KEY = ["aB3+dE9", "fG12hJ=="].join("/");
/** Forty characters of base64 that start as a path does. */
export const SLASH_KEY = [
  "",
  "aB3dE9fG12hJ4kLm",
  "N7pQ8rS5tUvWx2yZ6bCdEf",
].join("/");
/** Ids that may be an address's own key. */
export const HEX_ID = ["01f0a1b2c3d4", "e5f6a7b8c9d0", "e1f2a3b4"].join("");
export const UUID = ["3f2a91c4", "7b1e", "4d05", "9c6a", "52e8b0d7f416"].join(
  "-",
);
export const JWT = [
  "eyJhbGciOiJIUzI1NiJ9",
  "eyJzdWIiOiIxMjM0In0",
  "SflKxwRJSMeKKF2QT4",
].join(".");
export const BASIC_LOGIN = ["dXNl", "cjpw", "YXNz"].join("");
export const PASSWORD = ["madeup", "12345"].join("");
export const PEM_LABEL = ["PRIVATE", "KEY"].join(" ");
export const ADDRESS = "https://tools.acme.example/mcp";
export const SECRET_ID = "550e8400-e29b-41d4-a716-446655440000";

export const SERVICES = ["linear", "slack", "github", "square", "notion"];

/** A paste over the whole box. */
export function paste(
  form: CustomConnectorForm,
  text: string,
): CustomConnectorForm {
  const next = pasteIntoBox(form, text, true);
  if (next === null) throw new Error("the paste was left to the browser");
  return next;
}

export function pasted(text: string): CustomConnectorForm {
  return paste(openAddForm(SERVICES), text);
}

/** Typed into the box, then left alone until it is read. */
export function typed(
  form: CustomConnectorForm,
  text: string,
): CustomConnectorForm {
  return settleBox(typeInBox(form, text));
}

/** The answer to the address being checked. A null sign-in: none was given. */
export function answered(
  form: CustomConnectorForm,
  signIn: CustomConnectorSignIn | null,
): CustomConnectorForm {
  const url = addressToCheck(form);
  if (url === null) throw new Error("no address is being checked");
  return addressChecked(form, url, { signIn, name: null, tools: 12 });
}

export function savedConnector(
  change: Partial<SavedCustomConnector>,
  signIn: Partial<CustomConnectorSignInAnswer>,
): SavedCustomConnector {
  return {
    name: "Acme tools",
    url: ADDRESS,
    command: null,
    args: [],
    connected: false,
    signIn: {
      signIn: "key",
      keyHeader: null,
      secret: { id: SECRET_ID, name: "Acme key", owned: true },
      headerNames: ["X-Workspace"],
      ...signIn,
    },
    ...change,
  };
}

export interface ExpectedReading {
  readonly count?: number;
  readonly address?: string;
  readonly key?: string;
  readonly name?: string;
  readonly kind?: "web" | "command";
  readonly keyHeader?: string;
  readonly headers?: readonly (readonly [string, string])[];
  readonly variables?: readonly string[];
  readonly wantsKey?: boolean;
}

interface ReadCase {
  readonly name: string;
  readonly paste: string;
  readonly reading: ExpectedReading;
}

function read(name: string, text: string, reading: ExpectedReading): ReadCase {
  return { name, paste: text, reading };
}

const A = ADDRESS;
const K = KEY;

export const READ_CASES: readonly ReadCase[] = [
  read("an address", A, { count: 1, address: A, key: "" }),
  read("an address without a scheme", "tools.acme.example/mcp", {
    address: A,
  }),
  read("a bare host", "mcp.acme.com", { address: "https://mcp.acme.com" }),
  read("localhost", "http://localhost:3000/mcp", {
    address: "http://localhost:3000/mcp",
  }),
  read("localhost without a scheme", "localhost:3000/mcp", {
    address: "http://localhost:3000/mcp",
  }),
  read("a script's file name", "node /x/stdio-notes-mcp.cjs", {
    kind: "command",
    address: "node /x/stdio-notes-mcp.cjs",
    name: "Stdio notes",
  }),
  read("an email", `Hi! Here is the server:\n${A}\nYour API key: ${K}`, {
    count: 1,
    address: A,
    key: K,
  }),
  read(
    "a guide link before the server",
    `Setup guide: https://docs.acme.example/setup\nServer: ${A}\nKey: ${K}`,
    { count: 1, address: A, key: K },
  ),
  read(
    "a website in the signature",
    `From Sam, https://www.acme.example\n\nThe server is ${A} and your token is ${K}.\n\nSam\nacme.example`,
    { count: 1, address: A, key: K },
  ),
  read(
    "the word confidential before the key",
    `Please keep your key confidential. It is ${K}\n${A}`,
    { key: K, address: A },
  ),
  read(
    "the words bearer authentication",
    `It uses bearer authentication: ${A}`,
    {
      key: "",
      address: A,
    },
  ),
  read("a key kept in a vault", `${A}\nThe key: see-1password-vault`, {
    key: "",
    address: A,
    wantsKey: true,
  }),
  read("a key with plus and slash", `${A}\nAPI key: ${SLASHED_KEY}`, {
    key: SLASHED_KEY,
  }),
  read(
    "your key for X is",
    `Address: tools.acme.example/mcp\nYour key for Acme tools is ${K}`,
    { address: A, key: K },
  ),
  read("a markdown link", `Use [our server](${A}) with key \`${K}\``, {
    address: A,
    key: K,
    count: 1,
  }),
  read("an address in backticks", `\`${A}\``, { address: A }),
  read(
    "a config with a placeholder key",
    `{"mcpServers":{"acme":{"url":"${A}","headers":{"Authorization":"Bearer YOUR_API_KEY"}}}}`,
    { key: "", wantsKey: true, name: "acme", count: 1 },
  ),
  read(
    "a config with a placeholder variable",
    `{"mcpServers":{"acme":{"url":"${A}","headers":{"X-API-Key":"\${ACME_KEY}"}}}}`,
    { key: "", wantsKey: true, keyHeader: "X-API-Key", name: "acme" },
  ),
  read(
    "two servers in one config",
    `{"mcpServers":{"a":{"url":"${A}"},"b":{"command":"npx","args":["-y","@playwright/mcp"]}}}`,
    { count: 2, name: "a" },
  ),
  read(
    "a config in a code fence with trailing commas",
    `Add this:\n\`\`\`json\n{"mcpServers":{"acme-tools":{"url":"${A}","headers":{"X-API-Key":"${K}","X-Workspace":"acme"},},}}\n\`\`\`\nThanks`,
    {
      address: A,
      key: K,
      keyHeader: "X-API-Key",
      headers: [["X-Workspace", "acme"]],
      name: "acme-tools",
    },
  ),
  read(
    "the inner part of a config",
    `"acme": {\n "url": "${A}",\n "headers": {"Authorization": "Bearer ${K}"}\n}`,
    { address: A, key: K, name: "acme" },
  ),
  read("an inner part with a trailing comma", `"acme": {"url": "${A}"},`, {
    address: A,
    name: "acme",
  }),
  read("a bare entry", `{"type":"http","url":"${A}"}`, { address: A }),
  read(
    "a VS Code config",
    `{"servers":{"acme":{"type":"http","url":"${A}"}}}`,
    { address: A, name: "acme" },
  ),
  read(
    "a command config with variables",
    `{"mcpServers":{"acme":{"command":"npx","args":["-y","acme-mcp","--dir","/a b"],"env":{"ACME_TOKEN":"${K}","REGION":"eu"}}}}`,
    {
      kind: "command",
      address: 'npx -y acme-mcp --dir "/a b"',
      variables: ["ACME_TOKEN", "REGION"],
      name: "acme",
    },
  ),
  read(
    "a forwarder to a web server",
    `{"mcpServers":{"acme":{"command":"npx","args":["-y","mcp-remote","${A}","--header","Authorization: Bearer \${T}"],"env":{"T":"${K}"}}}}`,
    { kind: "web", address: A, key: K, name: "acme" },
  ),
  read(
    "a forwarder after the variable that holds its key",
    `ACME_TOKEN=${K} npx mcp-remote ${A} --header 'Authorization: Bearer \${ACME_TOKEN}'`,
    { kind: "web", address: A, key: K },
  ),
  read(
    "TOML naming a variable for the key",
    `[mcp_servers.acme]\nurl = "${A}"\nbearer_token_env_var = "ACME_TOKEN"\n`,
    { address: A, key: "", wantsKey: true, name: "acme" },
  ),
  read(
    "TOML headers",
    `[mcp_servers.acme]\nurl = "${A}"\nhttp_headers = { "X-Workspace" = "acme" }`,
    { address: A, headers: [["X-Workspace", "acme"]], name: "acme" },
  ),
  read(
    "a TOML command",
    `[mcp_servers.pw]\ncommand = "npx"\nargs = ["-y", "@playwright/mcp"]\n[mcp_servers.pw.env]\nA_B = "c1"`,
    {
      kind: "command",
      address: "npx -y @playwright/mcp",
      variables: ["A_B"],
      name: "pw",
    },
  ),
  read(
    "claude mcp add with a header",
    `claude mcp add --transport http acme-docs https://docs.acme.example/mcp --header "X-Workspace: acme"`,
    {
      address: "https://docs.acme.example/mcp",
      name: "acme-docs",
      headers: [["X-Workspace", "acme"]],
    },
  ),
  read(
    "claude mcp add over several lines",
    `claude mcp add --transport http \\\n acme ${A} \\\n -H "Authorization: Bearer ${K}"`,
    { address: A, key: K, name: "acme" },
  ),
  read(
    "claude mcp add of a command",
    `claude mcp add pw -e TOKEN=${K} -- npx -y @playwright/mcp`,
    {
      kind: "command",
      address: "npx -y @playwright/mcp",
      name: "pw",
      variables: ["TOKEN"],
    },
  ),
  read("codex mcp add", `codex mcp add acme --url ${A}`, {
    address: A,
    name: "acme",
  }),
  read(
    "curl with a bearer key",
    `curl -X POST ${A} -H "Authorization: Bearer ${K}" -H "Content-Type: application/json" -d '{"a":1}'`,
    { address: A, key: K, headers: [] },
  ),
  read(
    "curl with a basic login",
    `curl ${A} -H "Authorization: Basic ${BASIC_LOGIN}"`,
    { key: "", headers: [["Authorization", `Basic ${BASIC_LOGIN}`]] },
  ),
  read(
    "curl with another key before the bearer key",
    `curl ${A} -H "apikey: ${TOKEN}" -H "Authorization: Bearer ${K}"`,
    { key: K, keyHeader: "Authorization", headers: [["apikey", TOKEN]] },
  ),
  read(
    "a forwarder's own option for the key",
    `npx -y supergateway --streamableHttp ${A} --oauth2Bearer ${K}`,
    { kind: "web", address: A, key: K },
  ),
  read("an npx command", "npx -y @playwright/mcp", {
    kind: "command",
    name: "Playwright",
  }),
  read("a uv command", "uv run --directory /srv/x acme-server", {
    kind: "command",
    name: "Acme",
  }),
  read("a program by its path", "/usr/local/bin/acme-mcp --port 3", {
    kind: "command",
    name: "Acme",
  }),
  read("a command with a key option", `npx acme-mcp --api-key ${K}`, {
    kind: "command",
    name: "Acme",
  }),
  read("a docker command", "docker run -i --rm -e TOKEN mcp/github", {
    kind: "command",
    name: "Github",
  }),
  read("a variable before a command", `ACME_TOKEN=${K} npx acme-mcp`, {
    kind: "command",
    address: "npx acme-mcp",
    variables: ["ACME_TOKEN"],
  }),
  read("a key alone", K, { count: 0, key: K }),
  read("a token of three parts", JWT, { count: 0, key: JWT }),
  read("a dotted key", DOTTED_KEY, {
    count: 0,
    key: DOTTED_KEY,
  }),
  read("a key after the word Bearer", `Bearer ${K}`, { count: 0, key: K }),
  read("a sentence with nothing to read", "please connect Acme tools", {
    count: 0,
    key: "",
  }),
  read("one word", "slack", { count: 0, key: "" }),
  read(
    "two addresses",
    "Try https://one.acme.example/mcp or https://two.acme.example/mcp",
    { count: 2 },
  ),
  read("header lines", `${A}\nX-Auth-Token: ${K}\nX-Workspace: acme`, {
    key: K,
    keyHeader: "X-Auth-Token",
    headers: [["X-Workspace", "acme"]],
  }),
  read("a key in the query", "https://mcp.acme.com/sse?key=abc12345", {
    address: "https://mcp.acme.com/sse?key=abc12345",
  }),
  read("an email address", `Write to help@acme.com. Server: ${A}`, {
    count: 1,
    address: A,
  }),
  read("a short key", `${A}\nKey: a1b2c3d4`, { key: "a1b2c3d4" }),
  read(
    "two keys",
    `${A}\nTest key: sk-test-1111aaa\nLive key: sk-live-2222bbb`,
    { key: "", wantsKey: true },
  ),
];
