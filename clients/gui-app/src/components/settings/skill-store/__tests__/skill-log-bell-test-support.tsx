import { screen } from "@testing-library/react";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import type { SkillStoreShell } from "./skill-store-test-support";

function callerEnvironmentOf(body: object): string {
  if (!("caller" in body)) return "";
  const { caller } = body;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

/** How a held write of the seen moment ends: it lands, or it fails. */
interface HeldSeenWrite {
  readonly land: () => void;
  readonly fail: () => void;
}

/**
 * Holds the next write of an environment's seen moment until the test lets it
 * land or fail, and records the environment of every write sent, so a press
 * that sends none can be told from one whose write is held. The shell holds a
 * route for every caller at once, and the lines of two environments are read
 * independently. Installed before the page mounts, which binds the shell's
 * answer; a write with nothing held for it answers at once.
 */
export function holdSeenWrites(shell: SkillStoreShell): {
  readonly sent: readonly string[];
  readonly holdNext: (environmentId: string) => HeldSeenWrite;
} {
  const sent: string[] = [];
  const held = new Map<string, PromiseWithResolvers<"land" | "fail">[]>();
  const answer = shell.request;
  shell.request = async (route, body): Promise<SkillsRequestResult> => {
    if (route !== "seen") return answer(route, body);
    const environmentId = callerEnvironmentOf(body);
    sent.push(environmentId);
    const gate = held.get(environmentId)?.shift();
    if (gate !== undefined && (await gate.promise) === "fail")
      return { kind: "no_response" };
    return answer(route, body);
  };
  return {
    sent,
    holdNext: (environmentId) => {
      const gate = Promise.withResolvers<"land" | "fail">();
      held.set(environmentId, [...(held.get(environmentId) ?? []), gate]);
      return {
        land: () => gate.resolve("land"),
        fail: () => gate.resolve("fail"),
      };
    },
  };
}

/** The line that names `skillId`. */
export function lineOf(skillId: string): HTMLElement {
  const text = screen.getByRole("button", {
    name: `Integration head updated ${skillId}`,
  });
  const line = text.closest('[data-testid="skill-change-line"]');
  if (!(line instanceof HTMLElement)) throw new Error(`No line for ${skillId}`);
  return line;
}

export const LINE_DOTS = "skill-change-line-mark-read-spinner";
