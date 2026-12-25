import "../../../__tests__/storage";
import type { BotSettingsFieldWrite } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { beforeEach, describe, expect, it } from "vitest";
import { MASCOT_FIELD, MENTION_NAME_FIELD, unsavedFields } from "../save";

let sent: string[] = [];
beforeEach(() => {
  sent = [];
});

const picture = () => {
  sent.push("picture");
  return Promise.resolve();
};

function write(
  field: string,
  phase: BotSettingsFieldWrite["phase"],
  lands: boolean,
): BotSettingsFieldWrite {
  return {
    field,
    phase,
    write: () => {
      sent.push(field);
      return Promise.resolve(lands);
    },
  };
}

describe("unsavedFields", () => {
  it("sends the phases in order, the picture before the installs", async () => {
    await expect(
      unsavedFields(
        [
          write("Install", "install", true),
          write(MASCOT_FIELD, undefined, true),
          write("Mentions", "mentions", true),
          write(MENTION_NAME_FIELD, "mention-name", true),
          write("Audience", "restriction", true),
          write("Triggers", "trigger", true),
        ],
        picture,
      ),
    ).resolves.toEqual([]);
    expect(sent).toEqual([
      "Triggers",
      "Audience",
      MENTION_NAME_FIELD,
      "Mentions",
      MASCOT_FIELD,
      "picture",
      "Install",
    ]);
  });

  it("sends nothing after a mention name that failed, and answers it all", async () => {
    const failed = await unsavedFields(
      [
        write("Triggers", "trigger", true),
        write(MENTION_NAME_FIELD, "mention-name", false),
        write("Mentions", "mentions", true),
        write(MASCOT_FIELD, undefined, true),
        write("Install", "install", true),
      ],
      picture,
    );
    expect(sent).toEqual(["Triggers", MENTION_NAME_FIELD]);
    expect([...failed].sort()).toEqual(
      [MENTION_NAME_FIELD, "Mentions", MASCOT_FIELD, "Install"].sort(),
    );
  });

  it("holds back only the writes that open a destination after a failed restriction", async () => {
    const failed = await unsavedFields(
      [
        write("Audience", "restriction", false),
        { ...write("Channels", undefined, true), activatesDestination: true },
        write("Title", undefined, true),
      ],
      picture,
    );
    expect(sent).toEqual(["Audience", "Title", "picture"]);
    expect([...failed].sort()).toEqual(["Audience", "Channels"]);
  });

  it("sends no picture and no install after a mascot that failed", async () => {
    const failed = await unsavedFields(
      [
        write(MASCOT_FIELD, undefined, false),
        write("Install", "install", true),
      ],
      picture,
    );
    expect(sent).toEqual([MASCOT_FIELD]);
    expect([...failed].sort()).toEqual(["Install", MASCOT_FIELD]);
  });

  it("counts a write that throws as not saved", async () => {
    await expect(
      unsavedFields(
        [
          {
            field: "Title",
            write: () => Promise.reject(new Error("no")),
          },
        ],
        picture,
      ),
    ).resolves.toEqual(["Title"]);
  });
});
