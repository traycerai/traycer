import { describe, expect, it, vi } from "vitest";
import { LIST_CHECK_HEADER, listAnswerDigest } from "../list-check";
import {
  ListCheckReader,
  listCheckUnsupported,
  readListCheckResponse,
  type ListCheckResponse,
  type ListCheckScope,
} from "../list-check-reader";

const SERVER_REFUSAL = {
  serviceRefusal: true,
  code: null,
  spentTeamHost: false,
  hasCodeHeader: false,
};
const PROXY = { ...SERVER_REFUSAL, serviceRefusal: false };
const TEAM_HOST = { ...SERVER_REFUSAL, spentTeamHost: true };
const UNSUPPORTED_CODE = {
  ...SERVER_REFUSAL,
  code: "LIST_CHECK_UNSUPPORTED",
};

describe("readListCheckResponse", () => {
  const answer = (text: () => Promise<string>) => ({
    status: 200,
    headers: new Headers({ [LIST_CHECK_HEADER]: "chats/1" }),
    text,
  });

  it("hands over parsed JSON before any transform", async () => {
    const body = {
      title: "2026-12-29T00:00:00.000Z",
      future: { none: null },
    };
    expect(
      await readListCheckResponse(answer(async () => JSON.stringify(body))),
    ).toEqual({ kind: "response", status: 200, body, hint: "chats/1" });
  });

  it("tells completed invalid JSON from an interrupted body", async () => {
    expect(
      await readListCheckResponse(answer(async () => '{"rev":')),
    ).toMatchObject({ kind: "response", body: undefined });
    await expect(
      readListCheckResponse(
        answer(async () => {
          throw new Error("interrupted");
        }),
      ),
    ).rejects.toThrow("interrupted");
  });
});

describe("listCheckUnsupported", () => {
  it.each([404, 405, 413])("recovers from any %i", (status) => {
    for (const evidence of [SERVER_REFUSAL, PROXY]) {
      expect(listCheckUnsupported("sandboxes", status, evidence)).toBe(true);
    }
  });

  it("takes an unsupported 400 only from the service", () => {
    expect(listCheckUnsupported("hosts", 400, UNSUPPORTED_CODE)).toBe(true);
    expect(
      listCheckUnsupported("hosts", 400, {
        ...UNSUPPORTED_CODE,
        serviceRefusal: false,
      }),
    ).toBe(false);
    expect(listCheckUnsupported("hosts", 400, SERVER_REFUSAL)).toBe(false);
  });

  it.each(["sandboxes", "chats", "status"] as const)(
    "reads a legacy team-host 401 on %s as a missing route",
    (operation) => {
      expect(listCheckUnsupported(operation, 401, TEAM_HOST)).toBe(true);
      for (const evidence of [
        SERVER_REFUSAL,
        { ...TEAM_HOST, hasCodeHeader: true },
        { ...TEAM_HOST, serviceRefusal: false },
      ]) {
        expect(listCheckUnsupported(operation, 401, evidence)).toBe(false);
      }
    },
  );

  it("leaves a sign-in 401 to the caller", () => {
    expect(listCheckUnsupported("hosts", 401, TEAM_HOST)).toBe(false);
  });

  it.each([302, 307, 308, 403, 408, 429, 500, 502, 504])(
    "does not recover from a %i",
    (status) => {
      expect(
        listCheckUnsupported("chats", status, {
          ...TEAM_HOST,
          code: "FORBIDDEN",
        }),
      ).toBe(false);
    },
  );
});

function response(body: unknown, hint: string | null): ListCheckResponse {
  return { kind: "response", status: 200, body, hint };
}

/** A read that answers each send with the next reply. */
function request(scope: ListCheckScope, ...replies: ListCheckResponse[]) {
  return {
    scope,
    current: () => true,
    send: vi.fn(async (_attempt: unknown, dispatch: () => boolean) => {
      const reply = replies.shift();
      if (reply === undefined || !dispatch()) throw new Error("no send");
      return reply;
    }),
    decode: vi.fn((raw: unknown) => raw),
    fallback: vi.fn(),
  };
}

async function seed(scope: ListCheckScope, data: object) {
  const reader = new ListCheckReader({ bytes: 1_000_000, count: 8 });
  const first = request(scope, response(data, scope.operation + "/1"));
  (await reader.read(first))?.commit();
  return reader;
}

const SCOPE = {
  service: "https://api.example",
  authority: ["user-1", 1],
};
const STATUS: ListCheckScope = {
  ...SCOPE,
  operation: "status",
  query: { taskId: "task-1", ids: ["a", "b"] },
};
const CHATS: ListCheckScope = {
  ...SCOPE,
  operation: "chats",
  query: {
    taskId: "task-1",
    includeTombstones: true,
    changes: { since: null },
  },
};

describe("ListCheckReader over its transport", () => {
  it("drops a failure that lands after sign-out without decoding it", async () => {
    const reader = await seed(CHATS, {
      chats: [],
      tombstones: [],
      changeCursor: "k1",
    });
    const pending = request(CHATS);
    pending.send.mockImplementation(async (_attempt, dispatch) => {
      dispatch();
      reader.clear();
      throw new Error("forbidden");
    });
    expect(await reader.read(pending)).toBeNull();
    expect(pending.decode).not.toHaveBeenCalled();
    expect(pending.send).toHaveBeenCalledTimes(1);
  });

  it("falls back once when status entries leave the query's order", async () => {
    const held = { entries: [{ id: "a" }, { id: "b" }] };
    const reversed = { entries: [{ id: "b" }, { id: "a" }] };
    const reader = await seed(STATUS, held);
    const digest = (data: object) =>
      listAnswerDigest("status", STATUS.query, data);
    const next = request(
      STATUS,
      response(
        {
          rev: 1,
          base: digest(held),
          digest: digest(reversed),
          kind: "whole",
          data: reversed,
        },
        null,
      ),
      response(held, "status/1"),
    );
    expect((await reader.read(next))?.value).toEqual(held);
    expect(next.send).toHaveBeenCalledTimes(2);
    expect(next.fallback.mock.calls).toEqual([["invalid"]]);
  });

  it("delivers and keeps the fresh cursor of an unchanged chat list", async () => {
    const data = { chats: [{ chatId: "c" }], tombstones: [] };
    const reader = await seed(CHATS, { ...data, changeCursor: "k1" });
    const digest = listAnswerDigest("chats", CHATS.query, data);
    const result = await reader.read(
      request(
        CHATS,
        response(
          {
            rev: 1,
            base: digest,
            digest,
            kind: "unchanged",
            changeCursor: "k2",
          },
          null,
        ),
      ),
    );
    expect(result?.value).toEqual({ ...data, changeCursor: "k2" });
    result?.commit();
    expect(reader.snapshot(CHATS)).toEqual({ ...data, changeCursor: "k2" });
  });
});
