import { describe, expect, it, onTestFinished } from "vitest";
import {
  commandLine,
  commandWords,
  hideSecrets,
  readPaste,
  revealSecrets,
} from "../custom-connector-paste";
import { ADDRESS, KEY, READ_CASES } from "./custom-connector-fixtures";

function reading(text: string) {
  const { servers, key } = readPaste(text);
  const [server] = servers;
  return {
    count: servers.length,
    address: server?.address,
    key: server?.key || key?.value || "",
    name: server?.name,
    kind: server?.kind,
    keyHeader: server?.keyHeader,
    headers: (server?.headers ?? []).map(({ name, value }) => [name, value]),
    variables: server?.variables,
    wantsKey: server?.wantsKey,
  };
}

describe("reading a paste", () => {
  it.each(READ_CASES)("reads $name", ({ paste, reading: expected }) => {
    expect(reading(paste)).toMatchObject(expected);
  });

  it.each([
    ["a single run of one letter", "a".repeat(200_000)],
    ["a repeated mix of letters and digits", "a1B2".repeat(50_000)],
  ])("reads %s as text with nothing in it", (_name, text) => {
    expect(readPaste(text)).toEqual({
      servers: [],
      key: null,
      keys: [],
      notes: [],
      text,
    });
  });
});

describe("reading a settings file", () => {
  /** The words of each command it holds, or the address of a web server. */
  function servers(text: string) {
    return readPaste(text).servers.map(({ kind, address }) =>
      kind === "command" ? commandWords(address) : address,
    );
  }

  it("reads a TOML table named __proto__ as a server like any other", () => {
    onTestFinished(() => {
      Reflect.deleteProperty(Object.prototype, "url");
    });
    const read = servers(
      [
        "[mcp_servers.__proto__]",
        `url = "${ADDRESS}"`,
        "[mcp_servers.acme]",
        'command = "npx"',
        'args = ["-y", "acme-mcp"]',
      ].join("\n"),
    );
    expect(Object.hasOwn(Object.prototype, "url")).toBe(false);
    expect(read).toEqual([ADDRESS, ["npx", "-y", "acme-mcp"]]);
  });

  it.each<[string, object, readonly string[]]>([
    [
      "a program's path with spaces, beside its arguments",
      { command: "C:\\Program Files\\nodejs\\node.exe", args: ["s.js"] },
      ["C:\\Program Files\\nodejs\\node.exe", "s.js"],
    ],
    ...[
      "/opt/my tools/acme",
      "~/my tools/acme",
      "./my tools/acme",
      "../my tools/acme",
      "\\\\nas\\my tools\\acme.exe",
    ].map((command): [string, object, readonly string[]] => [
      `${command}, a path with spaces, beside its arguments`,
      { command, args: ["--x"] },
      [command, "--x"],
    ]),
    [
      "a command line beside more arguments",
      { command: "npx -y acme-mcp", args: ["--x"] },
      ["npx", "-y", "acme-mcp", "--x"],
    ],
    [
      "a whole command line",
      { command: "npx -y acme-mcp" },
      ["npx", "-y", "acme-mcp"],
    ],
    [
      "a whole command line beside no arguments",
      { command: "npx -y acme-mcp", args: [] },
      ["npx", "-y", "acme-mcp"],
    ],
    [
      "an argument that ends like a list",
      { command: "npx", args: ["acme-mcp", ",]", ", }"] },
      ["npx", "acme-mcp", ",]", ", }"],
    ],
  ])("reads %s", (_name, server, words) => {
    const text = JSON.stringify({ mcpServers: { acme: server } });
    expect(servers(text)).toEqual([words]);
  });

  it("ends a server's TOML table at another section's heading", () => {
    const toml = [
      "[mcp_servers.acme]",
      `url = "${ADDRESS}"`,
      "[other]",
      'url = "https://api.other.test/mcp"',
    ].join("\n");
    expect(servers(toml)).toEqual([ADDRESS]);
  });

  it("keeps a `=` inside a TOML table's quoted value", () => {
    const [server] = readPaste(
      [
        "[mcp_servers.acme]",
        `url = "${ADDRESS}"`,
        `http_headers = { "X-Workspace" = "region=eu", X-Team = "a=", X-Plan = 'say "b=c"' }`,
      ].join("\n"),
    ).servers;
    expect(server?.headers).toEqual([
      { name: "X-Workspace", value: "region=eu" },
      { name: "X-Team", value: "a=" },
      { name: "X-Plan", value: 'say "b=c"' },
    ]);
  });

  it("reads a TOML array written over several lines", () => {
    const toml = [
      "[mcp_servers.acme]",
      'command = "npx"',
      "args = [ # the server",
      '  "-y",',
      '  "acme-mcp", "a]#b",',
      "]",
    ].join("\n");
    expect(servers(toml)).toEqual([["npx", "-y", "acme-mcp", "a]#b"]]);
  });

  it("leaves out a TOML comment after a value, and keeps a quoted `#`", () => {
    const toml = [
      "[mcp_servers.acme]",
      'command = "npx" # Run connector',
      'args = ["-y", "acme-mcp"]',
      "[mcp_servers.other]",
      "command = 'npx' # its own",
      'args = ["say #1"] # last',
    ].join("\n");
    expect(servers(toml)).toEqual([
      ["npx", "-y", "acme-mcp"],
      ["npx", "say #1"],
    ]);
  });

  it("reads a TOML array of single-quoted strings, on one line or several", () => {
    const toml = [
      "[mcp_servers.acme]",
      "command = 'npx'",
      "args = ['-y', 'acme-mcp']",
      "[mcp_servers.other]",
      'command = "npx"',
      "args = [ # the server's",
      "  'C:\\acme\\', # no escapes",
      `  'say "hi"', "it's",`,
      "]",
    ].join("\n");
    expect(servers(toml)).toEqual([
      ["npx", "-y", "acme-mcp"],
      ["npx", "C:\\acme\\", 'say "hi"', "it's"],
    ]);
  });

  it("leaves out trailing commas, and none inside an argument", () => {
    const text = `{"mcpServers":{"acme":{"command":"npx","args":["a\\",]", ",]",],},},}`;
    expect(servers(text)).toEqual([["npx", 'a",]', ",]"]]);
  });
});

describe("a command line", () => {
  it.each([
    ["spaces", ["npx", "--dir", "/work/acme web"]],
    ["double quotes", ["acme", 'say "hi"']],
    ["single quotes", ["acme", "it's"]],
    ["both kinds of quote", ["acme", `it's "here"`]],
    ["a trailing backslash", ["acme", "dir\\", "next"]],
    ["a Windows path", ["C:\\Program Files\\Acme\\acme.exe", "--port", "3"]],
    ["a semicolon", ["acme", "a;b"]],
    ["a dollar variable", ["acme", "$X"]],
    ["backticks", ["acme", "`id`"]],
    ["an empty word", ["acme", "", "last"]],
    ["a newline", ["acme", "one\ntwo"]],
    ["a backslash before a line break", ["acme", "one\\\ntwo"]],
  ])("gives back the same words with %s", (_name, words) => {
    expect(commandWords(commandLine(words))).toEqual(words);
  });
});

describe("hiding and revealing", () => {
  /** Another key with the ending of the first. */
  const SAME_ENDING = `other-${KEY.slice(-10)}`;

  it.each([
    ["an address", `https://${KEY}.mcp.acme.example/mcp`],
    ["an address without a scheme", `${KEY}.mcp.acme.example/mcp`],
    ["a host of an ending no list has", `wss://tools.${KEY}.zz/mcp`],
  ])("hides a key that is a label of %s's host", (_name, text) => {
    const hidden = hideSecrets(text, false);
    expect(hidden.text).not.toContain(KEY);
    expect(revealSecrets(hidden.text, hidden.marks)).toBe(text);
  });

  it("leaves a plain host readable", () => {
    const address = "https://mcp.acme.example/mcp";
    expect(hideSecrets(address, false).text).toBe(address);
  });

  it.each(["pw12", "12345678"])(
    "hides the password %s after an email login",
    (password) => {
      const login = `node server.js sam@acme.example:${password}`;
      expect(hideSecrets(login, false).text).not.toContain(password);
    },
  );

  it("leaves a port after an email login readable", () => {
    const port = "node server.js sam@acme.example:8080/v1";
    expect(hideSecrets(port, false).text).toBe(port);
  });

  it.each([
    ["overlap", `'https://${KEY}password=ks91@x.example/`, [KEY]],
    [
      "touch",
      "token=hunter22 pass=madeup99 hunter22madeup99",
      ["hunter22", "madeup99"],
    ],
    [
      "show the same ending",
      `a ${KEY} b token=${SAME_ENDING}`,
      [KEY, SAME_ENDING],
    ],
  ])("gives the text back when two secrets %s", (_name, text, secrets) => {
    const hidden = hideSecrets(text, false);
    expect(secrets.filter((secret) => hidden.text.includes(secret))).toEqual(
      [],
    );
    expect(revealSecrets(hidden.text, hidden.marks)).toBe(text);
  });
});
