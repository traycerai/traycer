import { act, waitFor } from "@testing-library/react";
import type { SkillsRoute } from "@traycer-clients/shared/host-client/skills-request";
import { toast } from "sonner";
import { expect } from "vitest";
import { NO_ANSWER, UNREACHABLE } from "./skill-settings-test-support";
import { versionOf, type SkillStoreShell } from "./skill-store-test-support";

/**
 * From here on the calls to `route` are lost before they arrive, so that
 * nothing is made, and the reads in `unread` get no answer either.
 */
export function loseBeforeArrival(
  shell: SkillStoreShell,
  route: SkillsRoute,
  unread: readonly SkillsRoute[],
): void {
  shell.failing.clear();
  for (const lost of [route, ...unread]) shell.failing.set(lost, NO_ANSWER);
}

/** From here on the calls to `route` arrive, and only their answers are lost. */
export function loseAnswersOnly(
  shell: SkillStoreShell,
  route: SkillsRoute,
): void {
  shell.failing.clear();
  shell.losing.add(route);
}

/**
 * Puts `version` in the store with `text` as its `SKILL.md`, by the fingerprint
 * the store would give it, which the page compares with its own.
 */
export async function storeVersion(
  shell: SkillStoreShell,
  version: string,
  name: string,
  text: string,
): Promise<void> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  shell.versions.set(version, {
    ...versionOf(version, { "SKILL.md": text }, { name }),
    files: [{ path: "SKILL.md", sha256 }],
  });
}

/** Says `line` and why, wherever the page puts a failure. */
export async function saysFailed(line: string): Promise<void> {
  await waitFor(() => {
    expect(document.body.textContent).toContain(line);
    expect(document.body.textContent).toContain(UNREACHABLE);
  });
}

/** Says that nobody knows what became of it, and asks for no second try. */
export async function saysNotKnown(): Promise<void> {
  await waitFor(() => {
    expect(document.body.textContent).toContain("Couldn't reach Traycer.");
    expect(document.body.textContent).toContain(
      "The change may have been made.",
    );
  });
  expect(document.body.textContent).not.toContain("Try again");
}

/** Takes every notice off the screen, so that what shows next is of the next press. */
export async function dismissNotices(): Promise<void> {
  act(() => {
    toast.dismiss();
  });
  await waitFor(() => {
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });
}
