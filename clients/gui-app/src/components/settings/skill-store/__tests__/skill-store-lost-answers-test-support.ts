import { act, waitFor } from "@testing-library/react";
import type { SkillsRoute } from "@traycer-clients/shared/host-client/skills-request";
import { toast } from "sonner";
import { expect } from "vitest";
import { NO_ANSWER } from "./skill-settings-test-support";
import {
  noticeIsShown,
  type SkillStoreShell,
} from "./skill-store-test-support";

/** The first line about a write whose answer was lost, whatever it was. */
export const NO_REACH = "Couldn't reach Traycer.";
export const MAY_BE_MADE = "The change may have been made.";
export const SOME_MAY_BE_MADE = "Some of the changes may have been made.";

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
 * Loses the answer of the first call to `route` alone, which `arrives` or does
 * not. Call it before the page is mounted, which binds the shell.
 */
export function loseTheFirst(
  shell: SkillStoreShell,
  route: SkillsRoute,
  arrives: boolean,
): void {
  const answer = shell.request;
  let lost = false;
  shell.request = async (called, body) => {
    if (called !== route || lost) return answer(called, body);
    lost = true;
    if (arrives) await answer(called, body);
    else
      shell.calls.push({
        route: called,
        body: Object.fromEntries(Object.entries(body)),
      });
    return NO_ANSWER;
  };
}

/**
 * Says that nobody knows what became of it: no line that a named action failed,
 * and no asking for a second try.
 */
export async function saysNotKnown(): Promise<void> {
  await waitFor(() => {
    expect(document.body.textContent).toContain(NO_REACH);
    expect(document.body.textContent).toContain(MAY_BE_MADE);
  });
  expect(document.body.textContent).not.toMatch(
    /Couldn't (add|approve|change|decline|delete|follow|import|open|restore|save|stop|turn|update)/,
  );
  expect(document.body.textContent).not.toContain("Try again");
}

/**
 * The store takes the call to `route` and shows it, its answer is lost, and the
 * page says that it may have been made and nothing of `success`.
 */
export async function toldAsUnknown(
  shell: SkillStoreShell,
  route: SkillsRoute,
  success: string,
  press: () => Promise<void>,
): Promise<void> {
  loseAnswersOnly(shell, route);

  await press();

  await saysNotKnown();
  expect(noticeIsShown(success)).toBe(false);
  expect(shell.callsTo(route)).toHaveLength(1);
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
