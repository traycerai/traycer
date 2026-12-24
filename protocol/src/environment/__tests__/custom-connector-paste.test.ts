import { describe, expect, it } from "vitest";
import {
  commandLine,
  commandWords,
  readPaste,
} from "../custom-connector-paste";
import { READ_CASES } from "./custom-connector-fixtures";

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
  ])("gives back the same words with %s", (_name, words) => {
    expect(commandWords(commandLine(words))).toEqual(words);
  });
});
