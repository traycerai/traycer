import { describe, expect, test } from "vitest";

import { describeError, describeLogged } from "../describe";

const bundle = "address at /var/x/main.jsbundle";

/** An error whose stack is what Hermes would have written. */
function thrown(message: string, frames: readonly string[]): Error {
  const error = new Error(message);
  error.stack = [`Error: ${message}`, ...frames].join("\n");
  return error;
}

describe("describeError", () => {
  test("keeps a frame's name and place, without the bundle's path", () => {
    expect(
      describeError(thrown("broke", [`    at render (${bundle}:1:234567)`])),
    ).toBe("Error: broke @ render 1:234567");
  });

  test("marks an unnamed frame", () => {
    expect(
      describeError(thrown("broke", ["    at /var/x/main.jsbundle:1:42"])),
    ).toBe("Error: broke @ ? 1:42");
  });

  test("says the code and one level of cause", () => {
    const root = new Error("too deep");
    const cause = new TypeError("socket closed", { cause: root });
    const error = Object.assign(thrown("could not connect", []), {
      code: "E_CONNECT",
      cause,
    });
    expect(describeError(error)).toBe(
      "Error E_CONNECT: could not connect (because TypeError: socket closed)",
    );
  });

  test("keeps where a schema refused a value, never the value", () => {
    const received = "what the person typed";
    const error = Object.assign(thrown(`received ${received}`, []), {
      issues: [
        {
          code: "invalid_type",
          path: ["chat", 0, "title"],
          received,
          message: `got ${received}`,
        },
      ],
    });
    const line = describeError(error);
    expect(line).toBe("Error: invalid_type at chat.0.title");
    expect(line).not.toContain(received);
  });
});

describe("describeLogged", () => {
  test("keeps scalar fields and drops the personal ones", () => {
    const logged = describeLogged(
      JSON.stringify({
        level: "warn",
        message: "sign-in failed",
        fields: {
          status: 401,
          retry: false,
          email: "person@example.test",
          userName: "Made Up",
          title: "Private plan",
          stack: "at secretly",
          request: { attempt: 2, email: "nested@example.test" },
        },
      }),
    );
    expect(logged).toEqual({
      level: "warn",
      text: "sign-in failed status=401 retry=false attempt=2",
    });
  });

  test("drops fields that name a person or their computer", () => {
    const logged = describeLogged(
      JSON.stringify({
        level: "info",
        message: "connected",
        fields: {
          label: "Made Up's laptop",
          hostLabel: "Made Up's Mac",
          phoneNumber: "555 010 9999",
          message: "what was written",
          user: "Made Up",
          handle: "madeup",
          login: "madeup-login",
          branch: "made-up-branch",
          repo: "made-up-repo",
          host: "Made-Up-Mac",
          device: "Made Up's phone",
          errorMessage: "what was typed",
          hostId: "host-1",
          code: "E_GONE",
          attempt: 1,
        },
      }),
    );
    expect(logged?.text).toBe("connected hostId=host-1 code=E_GONE attempt=1");
  });

  test("prints an error's name and message, but not a person's", () => {
    const logged = describeLogged(
      JSON.stringify({
        level: "error",
        message: "request failed",
        fields: {
          error: { name: "TypeError", message: "socket closed" },
          sender: { name: "Made Up", message: "what was written" },
        },
      }),
    );
    expect(logged?.text).toBe("request failed error=TypeError: socket closed");
  });

  test("returns null for text that is not JSON", () => {
    expect(describeLogged("sign-in failed {")).toBeNull();
  });
});
