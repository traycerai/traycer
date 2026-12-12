import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { hostDescriptorUrls, parseHostDescriptorBinding } from "../descriptor";

const valid = {
  version: "1.2.3",
  platformKey: "linux-x64",
  sha256: "a".repeat(64),
  sizeBytes: 10,
};

function parse(value: unknown) {
  return parseHostDescriptorBinding(Buffer.from(JSON.stringify(value)));
}

describe("parseHostDescriptorBinding", () => {
  it("accepts the four fields", () => {
    expect(parse(valid)).toEqual(valid);
  });

  it("drops unknown keys", () => {
    expect(parse({ ...valid, futureField: { a: 1 } })).toStrictEqual(valid);
  });

  it.each([
    ["missing version", { ...valid, version: undefined }],
    ["empty version", { ...valid, version: "" }],
    ["missing platformKey", { ...valid, platformKey: undefined }],
    ["unknown platform key", { ...valid, platformKey: "freebsd-x64" }],
    ["missing sha256", { ...valid, sha256: undefined }],
    ["non-hex sha256", { ...valid, sha256: "g".repeat(64) }],
    ["short sha256", { ...valid, sha256: "a".repeat(63) }],
    ["missing sizeBytes", { ...valid, sizeBytes: undefined }],
    ["zero sizeBytes", { ...valid, sizeBytes: 0 }],
    ["negative sizeBytes", { ...valid, sizeBytes: -5 }],
    ["fractional sizeBytes", { ...valid, sizeBytes: 1.5 }],
  ])("refuses %s", (_name, value) => {
    expect(() => parse(value)).toThrow(
      expect.objectContaining({
        name: "ReleaseVerifyError",
        code: "HOST_VERIFY_FAILED",
        reason: "descriptor-invalid",
      }),
    );
  });

  it("refuses invalid JSON", () => {
    expect(() => parseHostDescriptorBinding(Buffer.from("{not json"))).toThrow(
      expect.objectContaining({
        name: "ReleaseVerifyError",
        reason: "descriptor-invalid",
      }),
    );
  });
});

describe("hostDescriptorUrls", () => {
  const base = {
    version: "2.0.1",
    platformKey: "darwin-arm64",
    releaseRepo: "acme/repo",
  } as const;
  const github =
    "https://github.com/acme/repo/releases/download/host-v2.0.1/host-runtime-darwin-arm64.descriptor.json";

  it("lists the CDN before GitHub", () => {
    expect(
      hostDescriptorUrls({ ...base, releaseCdnBaseUrl: "https://cdn.example" }),
    ).toEqual([
      "https://cdn.example/host/2.0.1/host-runtime-darwin-arm64.descriptor.json",
      github,
    ]);
  });

  it("does not double a trailing slash", () => {
    expect(
      hostDescriptorUrls({
        ...base,
        releaseCdnBaseUrl: "https://cdn.example//",
      })[0],
    ).toBe(
      "https://cdn.example/host/2.0.1/host-runtime-darwin-arm64.descriptor.json",
    );
  });

  it("gives GitHub alone without a CDN", () => {
    expect(hostDescriptorUrls({ ...base, releaseCdnBaseUrl: "" })).toEqual([
      github,
    ]);
  });
});
