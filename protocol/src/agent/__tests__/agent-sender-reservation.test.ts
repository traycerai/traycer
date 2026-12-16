import { describe, expect, it } from "vitest";
import {
  peerSenderTitle,
  readsAsTraycerSenderId,
} from "../agent-sender-reservation";

describe("readsAsTraycerSenderId", () => {
  it.each([
    ["traycer:system"],
    ["Traycer:System"],
    ["  traycer:system  "],
    ["traycer:sys​tem"],
    ["ｔｒａｙｃｅｒ：ｓｙｓｔｅｍ"],
  ])("reads %j as Traycer's id", (id) => {
    expect(readsAsTraycerSenderId(id)).toBe(true);
  });

  it.each([[""], ["traycer"], ["traycer:system2"], ["my-traycer:system"]])(
    "does not read %j as Traycer's id",
    (id) => {
      expect(readsAsTraycerSenderId(id)).toBe(false);
    },
  );
});

describe("peerSenderTitle", () => {
  it.each([
    ["Traycer"],
    ["  TRAYCER "],
    ["Tray​cer"],
    ["Ｔｒａｙｃｅｒ"],
    ["Traycer (agent traycer:system)"],
    ["a TRAYCER:System b"],
  ])("drops %j", (title) => {
    expect(peerSenderTitle(title)).toBeNull();
  });

  it.each([["Builder"], ["  Builder  "], ["Traycer Helper"]])(
    "keeps %j exactly as given",
    (title) => {
      expect(peerSenderTitle(title)).toBe(title);
    },
  );

  it("keeps no title as no title", () => {
    expect(peerSenderTitle(null)).toBeNull();
  });
});
