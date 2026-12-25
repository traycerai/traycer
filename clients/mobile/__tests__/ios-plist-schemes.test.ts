// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const mobileRoot = resolve(import.meta.dirname, "..");

function queriedSchemesIn(relativePath: string): readonly string[] {
  const plist = readFileSync(resolve(mobileRoot, relativePath), "utf8");
  const block =
    /<key>LSApplicationQueriesSchemes<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(
      plist,
    );
  if (block === null) return [];
  return [...block[1].matchAll(/<string>([^<]+)<\/string>/g)].map(
    (match) => match[1],
  );
}

describe("iOS Info.plist queried URL schemes", () => {
  it.each(["ios/App/App/Info.plist", "ios/App/App/Info-Dev.plist"])(
    "declares tg under LSApplicationQueriesSchemes in %s",
    (relativePath) => {
      expect(queriedSchemesIn(relativePath)).toContain("tg");
    },
  );
});
