import { describe, expect, it } from "vitest";
import {
  CALL_RESPONSE_PARSERS,
  RUNTIME_WORKER_CALL_KINDS,
  type ScopedChatRefreshTarget,
} from "../bridge-protocol";

const target: ScopedChatRefreshTarget = {
  chatId: "chat-1",
  ownerUserId: "user-a",
  originHostId: "host-1",
  revision: 3,
  rowSeq: 7,
  token: 11,
};

describe("the scoped chat call responses", () => {
  it("are calls the worker answers", () => {
    expect(RUNTIME_WORKER_CALL_KINDS).toContain(
      "chat-records/apply-scoped-snapshot",
    );
    expect(RUNTIME_WORKER_CALL_KINDS).toContain(
      "chat-records/settle-scoped-refresh",
    );
  });

  describe("chat-records/apply-scoped-snapshot", () => {
    const parse = CALL_RESPONSE_PARSERS["chat-records/apply-scoped-snapshot"];

    it("passes a refused answer and an accepted one through", () => {
      expect(parse({ applied: null })).toEqual({ applied: null });
      expect(
        parse({ applied: { omitted: [target], observed: [0, 2] } }),
      ).toEqual({ applied: { omitted: [target], observed: [0, 2] } });
    });

    it.each([
      ["a missing receipt", {}],
      ["a receipt that is not a record", { applied: [] }],
      [
        "omitted that is not a list",
        { applied: { omitted: {}, observed: [] } },
      ],
      [
        "a target missing its token",
        {
          applied: {
            omitted: [{ ...target, token: undefined }],
            observed: [],
          },
        },
      ],
      [
        "a target with a zero row sequence",
        { applied: { omitted: [{ ...target, rowSeq: 0 }], observed: [] } },
      ],
      [
        "an observed index that is negative",
        { applied: { omitted: [], observed: [-1] } },
      ],
      [
        "an observed index that is not an integer",
        { applied: { omitted: [], observed: [1.5] } },
      ],
      ["a missing observed list", { applied: { omitted: [] } }],
    ])("refuses %s", (_name, value) => {
      expect(parse(value)).toBeNull();
    });
  });

  describe("chat-records/settle-scoped-refresh", () => {
    const parse = CALL_RESPONSE_PARSERS["chat-records/settle-scoped-refresh"];

    it("passes the accepted ids through", () => {
      expect(parse({ accepted: ["a", "b"] })).toEqual({ accepted: ["a", "b"] });
      expect(parse({ accepted: [] })).toEqual({ accepted: [] });
    });

    it.each([
      ["a missing list", {}],
      ["a list holding a number", { accepted: ["a", 1] }],
      ["the other call's answer", { applied: null }],
    ])("refuses %s", (_name, value) => {
      expect(parse(value)).toBeNull();
    });
  });

  describe("chat-records/apply-archive-page", () => {
    const parse = CALL_RESPONSE_PARSERS["chat-records/apply-archive-page"];

    it("copies accepted indexes and distinguishes an empty page from a refusal", () => {
      expect(parse({ observed: [0, 2] })).toEqual({ observed: [0, 2] });
      expect(parse({ observed: [] })).toEqual({ observed: [] });
      expect(parse({ observed: null })).toEqual({ observed: null });
      expect(parse({ observed: [0, -1] })).toBeNull();
      expect(parse({ accepted: [] })).toBeNull();
    });
  });
});
