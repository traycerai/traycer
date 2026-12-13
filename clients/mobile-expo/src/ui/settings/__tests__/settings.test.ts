import { afterEach, expect, it, vi } from "vitest";
import { createAccountReads } from "../accountReads";
import { initialArea, visibleSections } from "../sections";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("opens the matching area from a multi-word settings search", () => {
  const query = "  permissionS   Browser ";
  expect(
    visibleSections(false, query).map(([name]) => [
      name,
      initialArea(name, query),
    ]),
  ).toEqual([["Permissions", "Browser"]]);
});

it("offers Members only for the selected team, including in search", () => {
  expect(visibleSections(false, "member")).toEqual([]);
  expect(visibleSections(true, "member").map(([name]) => name)).toEqual([
    "Members",
  ]);
});

it("keeps the phone-only deletion entry and omits desktop account routes", () => {
  expect(
    visibleSections(false, "")
      .filter(([, , group]) => group === "Account")
      .map(([name]) => name),
  ).toEqual(["Sessions", "Usage", "Credits", "Delete account"]);
});

it("opens palette searches on Themes", () => {
  expect(
    visibleSections(false, "AMOLED").map(([name]) => [
      name,
      initialArea(name, "AMOLED"),
    ]),
  ).toEqual([["Appearance", "Themes"]]);
});

it("distinguishes an empty list from a refused session read", async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sessions: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", http);
  const reads = createAccountReads(
    "https://example.invalid",
    "sample",
    new AbortController().signal,
  );
  await expect(reads.sessions()).resolves.toEqual([]);
  await expect(reads.sessions()).rejects.toThrow("Couldn't load sessions.");
});

it("discards an account response when the account lifetime has ended", async () => {
  const lifetime = new AbortController();
  vi.stubGlobal("fetch", async () => {
    lifetime.abort();
    return Response.json({ campaigns: [] });
  });
  const reads = createAccountReads(
    "https://example.invalid",
    "sample",
    lifetime.signal,
  );
  await expect(reads.offers()).rejects.toThrow("Couldn't load credit offers.");
});
