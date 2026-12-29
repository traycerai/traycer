import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { epicListHtmlArtifactVersionsUpgradeV10ToV11 } from "@traycer/protocol/host/epic/html-artifact-versions";

const VERSION = {
  id: "a".repeat(64),
  versionNumber: 1,
  entryPath: "index.html",
  manifest: {
    files: {
      "index.html": {
        sha256: "b".repeat(64),
        byteLength: 10,
        mediaType: "text/html",
      },
    },
    capturedAt: 1,
  },
};

const UNMARKED = {
  versions: [VERSION],
  nextCursor: null,
  currentVersionNumber: 1,
};

const MARKED = { ...UNMARKED, versions: [{ ...VERSION, shownInChat: true }] };

const registered = hostRpcRegistry["epic.listHtmlArtifactVersions"][1].versions;
const answerV10 = registered[0].contract.responseSchema;
const answerV11 = registered[1].contract.responseSchema;

describe("epic.listHtmlArtifactVersions@1.1", () => {
  it("says a version was shown in chat, and takes one that says nothing", () => {
    expect(answerV11.parse(MARKED)).toStrictEqual(MARKED);
    expect(answerV11.parse(UNMARKED)).toStrictEqual(UNMARKED);
    expect(
      answerV11.safeParse({
        ...UNMARKED,
        versions: [{ ...VERSION, shownInChat: false }],
      }).success,
    ).toBe(false);
  });

  it("1.0 strips the mark, and upgrading its answer adds none", () => {
    const answer = answerV10.parse(MARKED);

    expect(answer).toStrictEqual(UNMARKED);
    expect(
      epicListHtmlArtifactVersionsUpgradeV10ToV11.upgradeResponse(answer),
    ).toStrictEqual(UNMARKED);
  });
});
