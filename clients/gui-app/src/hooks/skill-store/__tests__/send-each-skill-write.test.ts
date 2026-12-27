import { describe, expect, it } from "vitest";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { sendEachSkillWrite } from "../send-each-skill-write";

describe("one press on several skills whose sign-in ends", () => {
  it("sends no more, and fails only once the writes on their way are back", async () => {
    let signedIn = true;
    const write: WritePress = {
      signIn: { isCurrent: () => signedIn },
      notice: { shows: () => false, hold: () => undefined },
      legs: new PressLegs(),
    };
    const skills = Array.from({ length: 9 }, (_, at) => `skill-${String(at)}`);
    const sent = new Map<string, PromiseWithResolvers<"done">>();
    let ended = false;

    const press = sendEachSkillWrite(write, skills, (skill) => {
      const answer = Promise.withResolvers<"done">();
      sent.set(skill, answer);
      return answer.promise;
    });
    const settled = press.catch((error: unknown) => {
      ended = true;
      return error;
    });
    expect([...sent.keys()]).toEqual(skills.slice(0, 6));

    signedIn = false;
    sent.get("skill-0")?.reject(new Error("aborted"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);

    for (const answer of sent.values()) answer.resolve("done");
    expect(await settled).toBeInstanceOf(SettingsSaveSignInEndedError);
    expect(sent.size).toBe(6);
  });
});
