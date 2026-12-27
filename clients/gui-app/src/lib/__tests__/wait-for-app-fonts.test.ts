import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForAppFonts } from "@/lib/wait-for-app-fonts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("ends the wait as soon as the font arrives", async () => {
  const arrival = Promise.withResolvers<FontFace[]>();
  const ended = vi.fn();
  void waitForAppFonts({ load: () => arrival.promise }, 1000).then(ended);

  await vi.advanceTimersByTimeAsync(400);
  expect(ended).not.toHaveBeenCalled();

  arrival.resolve([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toHaveBeenCalledOnce();
});

it("ends the wait at the limit when the font never arrives", async () => {
  const arrival = Promise.withResolvers<FontFace[]>();
  const ended = vi.fn();
  void waitForAppFonts({ load: () => arrival.promise }, 1000).then(ended);

  await vi.advanceTimersByTimeAsync(999);
  expect(ended).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledOnce();
});

it("takes a font that arrives after the limit without ending twice", async () => {
  const arrival = Promise.withResolvers<FontFace[]>();
  const ended = vi.fn();
  void waitForAppFonts({ load: () => arrival.promise }, 1000).then(ended);

  await vi.advanceTimersByTimeAsync(1000);
  arrival.resolve([]);
  await vi.advanceTimersByTimeAsync(0);

  expect(ended).toHaveBeenCalledOnce();
});

it("ends the wait when the font fails to load", async () => {
  const ended = vi.fn();
  void waitForAppFonts(
    { load: () => Promise.reject(new Error("font file unreadable")) },
    1000,
  ).then(ended);

  await vi.advanceTimersByTimeAsync(0);

  expect(ended).toHaveBeenCalledOnce();
});

it("ends the wait when the load throws at once", async () => {
  const ended = vi.fn();
  void waitForAppFonts(
    {
      load: () => {
        throw new Error("not a font shorthand");
      },
    },
    1000,
  ).then(ended);

  await vi.advanceTimersByTimeAsync(0);

  expect(ended).toHaveBeenCalledOnce();
});

it("ends the wait where the page has no font set", async () => {
  const ended = vi.fn();
  // jsdom has no `document.fonts`.
  void waitForAppFonts(document.fonts, 1000).then(ended);

  await vi.advanceTimersByTimeAsync(0);

  expect(ended).toHaveBeenCalledOnce();
});

it("keeps waiting for one font file after the other fails", async () => {
  const latin = Promise.withResolvers<FontFace[]>();
  const ended = vi.fn();
  void waitForAppFonts(
    {
      load: (_font, sample) =>
        sample === "A"
          ? latin.promise
          : Promise.reject(new Error("font file unreadable")),
    },
    1000,
  ).then(ended);

  await vi.advanceTimersByTimeAsync(400);
  expect(ended).not.toHaveBeenCalled();

  latin.resolve([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toHaveBeenCalledOnce();
});
