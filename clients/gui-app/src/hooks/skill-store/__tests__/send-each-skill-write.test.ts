import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { sendEachSkillWrite } from "../send-each-skill-write";

describe("one press on several skills whose sign-in ends", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends no more, and fails only once the last write on its way is back", async () => {
    let signedIn = true;
    const write: WritePress = {
      signIn: { isCurrent: () => signedIn },
      notice: { shows: () => false, hold: () => undefined },
      legs: new PressLegs(),
    };
    const skills = Array.from({ length: 9 }, (_, at) => `skill-${String(at)}`);
    const sent: string[] = [];
    let ended: unknown = null;

    // Each is back a second after the one before. The first finds the sign-in gone.
    sendEachSkillWrite(write, skills, (skill) => {
      sent.push(skill);
      const backAfterMs = sent.length * 1_000;
      return new Promise<"done">((resolve, reject) => {
        setTimeout(() => {
          if (skill !== "skill-0") {
            resolve("done");
            return;
          }
          signedIn = false;
          reject(new Error("aborted"));
        }, backAfterMs);
      });
    }).catch((error: unknown) => {
      ended = error;
    });
    expect(sent).toEqual(skills.slice(0, 6));

    await vi.advanceTimersByTimeAsync(5_999);
    expect(ended).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBeInstanceOf(SettingsSaveSignInEndedError);
    expect(sent).toHaveLength(6);
  });
});
