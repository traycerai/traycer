import { describe, expect, it } from "vitest";
import { frameEvent, mayLoad } from "../app/page";

const DOMAINS = ["https://example.com", "*.cdn.example.test"];

describe("mayLoad", () => {
  it("never lets the top frame leave its first page", () => {
    expect(mayLoad("about:blank", true, DOMAINS)).toBe(true);
    expect(mayLoad("https://example.com/", true, DOMAINS)).toBe(false);
  });

  it.each([
    "about:srcdoc",
    "about:blank",
    "https://example.com/page?from=frame",
    "https://files.cdn.example.test/a.js",
  ])("lets a subframe load %s", (url) => {
    expect(mayLoad(url, false, DOMAINS)).toBe(true);
  });

  it.each([
    "https://example.com.evil.test/",
    "https://evilexample.com/",
    "https://evilcdn.example.test/",
    "https://example.com@evil.test/",
    "http://example.com/",
    "sample-app://example.com/",
    "javascript:alert(1)",
  ])("refuses %s in a subframe", (url) => {
    expect(mayLoad(url, false, DOMAINS)).toBe(false);
  });
});

describe("frameEvent", () => {
  it("passes on a load and a message", () => {
    expect(frameEvent('{"kind":"load"}')).toEqual({ kind: "load" });
    expect(frameEvent('{"kind":"message","data":{"id":1}}')).toEqual({
      kind: "message",
      data: { id: 1 },
    });
  });

  it.each([
    "not json",
    "null",
    "42",
    "{}",
    '{"kind":"other","data":1}',
    '{"kind":"message"}',
  ])("ignores %s", (text) => {
    expect(frameEvent(text)).toBeNull();
  });
});
