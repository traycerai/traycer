import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchTextMock: vi.fn(),
}));

vi.mock("../fetch-resource", () => ({
  fetchText: mocks.fetchTextMock,
}));

const { fetchTextMock } = mocks;

import {
  fetchCliVersions,
  readCliFeedCompatibilityEpoch,
} from "../cli-versions";
import { CliError } from "../../runner/errors";

function body(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2026-05-15T12:00:00Z",
    latest: "1.2.0",
    version: "1.2.0",
    releaseNotesUrl: "https://example.com/notes/1.2.0",
    platforms: {},
    ...overrides,
  });
}

describe("fetchCliVersions compatibilityEpoch", () => {
  beforeEach(() => {
    fetchTextMock.mockReset();
  });

  it("returns a stamped positive integer epoch", async () => {
    fetchTextMock.mockResolvedValue(body({ compatibilityEpoch: 2 }));
    expect((await fetchCliVersions()).compatibilityEpoch).toBe(2);
  });

  it("returns null for a malformed stamp rather than throwing", async () => {
    for (const stamp of ["3", 2.5, 0, -1, true, null]) {
      fetchTextMock.mockResolvedValueOnce(body({ compatibilityEpoch: stamp }));
      expect((await fetchCliVersions()).compatibilityEpoch).toBeNull();
    }
  });

  it("returns null when the stamp is absent", async () => {
    fetchTextMock.mockResolvedValue(body({}));
    expect((await fetchCliVersions()).compatibilityEpoch).toBeNull();
  });

  it("still throws on the existing shape violations", async () => {
    fetchTextMock.mockResolvedValue(body({ schemaVersion: 2 }));
    await expect(fetchCliVersions()).rejects.toBeInstanceOf(CliError);
    fetchTextMock.mockResolvedValue("{ not json");
    await expect(fetchCliVersions()).rejects.toBeInstanceOf(CliError);
  });
});

describe("fetchCliVersions version", () => {
  beforeEach(() => {
    fetchTextMock.mockReset();
  });

  it.each([
    ["a parent path", "../../x"],
    ["a version followed by a parent path", "1.5.5/../../x"],
    ["a version with backslash separators", "1.5.5\\..\\x"],
    ["an empty string", ""],
    ["a v prefix", "v1.5.5"],
  ])("refuses %s", async (_name, version) => {
    fetchTextMock.mockResolvedValue(body({ version }));

    await expect(fetchCliVersions()).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
      message: expect.stringContaining("has invalid shape"),
    });
  });

  it.each(["1.5.4", "1.5.5-staging.901", "2.0.0-staging.392"])(
    "accepts %s",
    async (version) => {
      fetchTextMock.mockResolvedValue(body({ version }));

      expect((await fetchCliVersions()).version).toBe(version);
    },
  );
});

describe("readCliFeedCompatibilityEpoch", () => {
  beforeEach(() => {
    fetchTextMock.mockReset();
  });

  it("returns the stamp when the feed is readable", async () => {
    fetchTextMock.mockResolvedValue(body({ compatibilityEpoch: 2 }));
    expect(
      await readCliFeedCompatibilityEpoch(new AbortController().signal),
    ).toBe(2);
  });

  it("returns null when the feed is unreachable, never throwing", async () => {
    fetchTextMock.mockRejectedValue(new Error("offline"));
    expect(
      await readCliFeedCompatibilityEpoch(new AbortController().signal),
    ).toBeNull();
  });
});
