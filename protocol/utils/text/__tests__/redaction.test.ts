import { describe, expect, it } from "vitest";
import {
  redactHomeDirectoryNames,
  redactSensitiveText,
  reduceRequestTargetToPath,
  reduceUrlToOriginAndPath,
  SENSITIVE_KEY_PATTERN,
} from "../redaction";

describe("redactSensitiveText session cookies", () => {
  /**
   * The reason the pattern is case-sensitive. `sessionId` is Traycer's own
   * camelCase field name and appears on nearly every trace and telemetry
   * line; a case-insensitive cookie pattern redacted all of them, which
   * destroyed support-bundle correlation while protecting nothing - no cookie
   * is ever named `sessionId`.
   */
  it("leaves Traycer's own camelCase sessionId alone", () => {
    expect(redactSensitiveText('{"sessionId":"s-7"}')).toBe(
      '{"sessionId":"s-7"}',
    );
    expect(redactSensitiveText("epic=e1 sessionId=s-7 sessionCount=3")).toBe(
      "epic=e1 sessionId=s-7 sessionCount=3",
    );
  });

  /**
   * One pattern, not a quoted/unquoted pair: both spellings are the same
   * match, so no consumer can apply half the rule.
   */
  it("redacts real cookie names in both the bare and the JSON spelling", () => {
    expect(redactSensitiveText('{"sessionid": "x"}')).toBe(
      '{"sessionid": <redacted>}',
    );
    expect(redactSensitiveText("csrftoken=x")).toBe("csrftoken=<redacted>");
    expect(redactSensitiveText("_acme_session=x")).toBe(
      "_acme_session=<redacted>",
    );
  });
});

describe("redactSensitiveText union coverage", () => {
  /**
   * These three shapes existed in exactly one of the four former copies (the
   * host's provider redactor), which is what "the detection set must not
   * differ by call site" was about.
   */
  it("redacts Cookie headers, Digest response= and AWS4 Signature=", () => {
    expect(redactSensitiveText("Cookie: a=1; b=2")).toBe("Cookie: <redacted>");
    expect(redactSensitiveText('response="deadbeef"')).toBe(
      "response=<redacted>",
    );
    expect(redactSensitiveText("Credential=AKIA, Signature=abc123")).toBe(
      "Credential=<redacted>, Signature=<redacted>",
    );
  });

  /** Fix 1: the value class excludes quotes, so an unquoted key with a
   * quoted value used to fall through both auth patterns entirely. */
  it("redacts a quoted value under an unquoted Authorization key", () => {
    expect(redactSensitiveText('authorization: "abc def"')).toBe(
      "authorization: <redacted>",
    );
    expect(redactSensitiveText("authorization: 'abc def'")).toBe(
      "authorization: <redacted>",
    );
    expect(redactSensitiveText('authorization: "abcdef"')).toBe(
      "authorization: <redacted>",
    );
  });

  it("is idempotent on the quoted-JSON authorization form", () => {
    const once = redactSensitiveText('{"authorization":"Bearer abc.def"}');
    expect(once).toBe('{"authorization":"Bearer <redacted>"}');
    expect(redactSensitiveText(once)).toBe(once);
  });

  it("redacts a quoted authorization key with an unquoted value", () => {
    expect(
      redactSensitiveText('{"authorization": ghs_aaaaaaaaaaaaaaaaaaaaaaaa}'),
    ).toBe('{"authorization": <redacted>}');
  });

  it("redacts the quoted-JSON cookie form", () => {
    expect(redactSensitiveText('{"Set-Cookie":"sid=abc"}')).toBe(
      '{"Set-Cookie":<redacted>}',
    );
  });

  it("redacts a Basic credential but leaves ordinary prose alone", () => {
    expect(redactSensitiveText("Basic dXNlcjpwYXNzd29yZDEyMw==")).toBe(
      "Basic <redacted>",
    );
    expect(redactSensitiveText("Basic setup fails")).toBe("Basic setup fails");
  });

  it("redacts a naked provider token with no key around it", () => {
    expect(
      redactSensitiveText("pasted sk-ant-abcdefghijklmnopqrstuvwxyz here"),
    ).toBe("pasted <redacted> here");
    expect(redactSensitiveText("AKIAIOSFODNN7EXAMPLE")).toBe("<redacted>");
  });

  it("redacts a naked webhook key", () => {
    const key = `whk_${"a1B2".repeat(6)}`;
    expect(redactSensitiveText(`refused ${key} at intake`)).toBe(
      "refused <redacted> at intake",
    );
  });

  it("keeps the auth scheme and drops the credential", () => {
    expect(
      redactSensitiveText("Authorization: token ghs_aaaaaaaaaaaaaaaaaaaaaaaa"),
    ).toBe("Authorization: token <redacted>");
    expect(redactSensitiveText("Bearer abc.def-ghi")).toBe("Bearer <redacted>");
  });

  it("strips URL userinfo and signed query parameters", () => {
    expect(redactSensitiveText("https://u:p@example.com/a?token=t")).toBe(
      "https://<redacted>@example.com/a?token=<redacted>",
    );
  });
});

describe("URL reduction", () => {
  it("keeps origin and pathname only", () => {
    expect(
      reduceUrlToOriginAndPath("https://x.test:8443/a/b?sig=s#access_token=t"),
    ).toBe("https://x.test:8443/a/b");
  });

  /** The one defined non-URL fallback the three former copies disagreed on. */
  it("redacts non-URL text rather than passing it through", () => {
    expect(reduceUrlToOriginAndPath("not a url token=secret1")).toBe(
      "not a url token=<redacted>",
    );
  });

  it("cuts a relative request target at its query", () => {
    expect(reduceRequestTargetToPath("/v1/pay?token=abc")).toBe("/v1/pay");
  });

  it("redacts a Telegram attach ticket segment while stripping the query string", () => {
    expect(
      reduceUrlToOriginAndPath(
        "https://api.traycer.test/api/connector-bindings/telegram/ticket/ticket_0123456789-abcdef?retry=1",
      ),
    ).toBe(
      "https://api.traycer.test/api/connector-bindings/telegram/ticket/<redacted>",
    );
  });
});

describe("Telegram attach ticket paths", () => {
  it("masks the dashboard path, the attach body and the proof in traces", () => {
    expect(
      redactSensitiveText("/api/user/telegram-ticket/abcdefghijklmnop/attach"),
    ).toBe("/api/user/telegram-ticket/<redacted>/attach");
    expect(redactSensitiveText('{"ticket":"abcdefghijklmnop"}')).toBe(
      '{"ticket":<redacted>}',
    );
    expect(redactSensitiveText("DPoP: malformed")).toBe("DPoP: <redacted>");
    expect(SENSITIVE_KEY_PATTERN.test("http.request.header.dpop")).toBe(true);
    expect(SENSITIVE_KEY_PATTERN.test("ticket")).toBe(true);
  });
  it("redacts 16-64 character tickets under /telegram/ticket/, including trailing - or _, and is idempotent", () => {
    const sixteen = "0123456789abcdef";
    const sixtyFour = `${"a".repeat(62)}-_`;
    const trailingHyphen =
      "https://api.traycer.test/api/connector-bindings/telegram/ticket/ticket_0123456789-";
    const trailingUnderscore =
      "https://api.traycer.test/api/connector-bindings/telegram/ticket/ticket_0123456789_";

    expect(redactSensitiveText(`/telegram/ticket/${sixteen}`)).toBe(
      "/telegram/ticket/<redacted>",
    );
    expect(redactSensitiveText(`/telegram/ticket/${sixtyFour}`)).toBe(
      "/telegram/ticket/<redacted>",
    );
    const once = redactSensitiveText(trailingHyphen);
    expect(once).toBe(
      "https://api.traycer.test/api/connector-bindings/telegram/ticket/<redacted>",
    );
    expect(redactSensitiveText(once)).toBe(once);
    expect(redactSensitiveText(trailingUnderscore)).toBe(
      "https://api.traycer.test/api/connector-bindings/telegram/ticket/<redacted>",
    );
  });

  it("redacts /connect/telegram/ tickets in https:// and traycer:// URLs", () => {
    expect(
      redactSensitiveText(
        "https://app.traycer.test/connect/telegram/ticket_0123456789-abcdef",
      ),
    ).toBe("https://app.traycer.test/connect/telegram/<redacted>");
    expect(
      redactSensitiveText(
        "traycer://connect/telegram/ticket_0123456789_abcdef",
      ),
    ).toBe("traycer://connect/telegram/<redacted>");
  });

  it("redacts the ticket of a traycer:// address reduced to its null origin", () => {
    const reduced = "null/telegram/<redacted>";
    expect(
      reduceUrlToOriginAndPath(
        "traycer://connect/telegram/ticket_0123456789-abcdef",
      ),
    ).toBe(reduced);
    expect(
      redactSensitiveText("GET null/telegram/ticket_0123456789-abcdef failed"),
    ).toBe(`GET ${reduced} failed`);
  });

  it("leaves segments shorter than 16 characters after /telegram/ticket/ untouched", () => {
    const fifteen = "short_ticket_15";
    expect(fifteen).toHaveLength(15);
    expect(
      redactSensitiveText(
        `https://api.traycer.test/api/connector-bindings/telegram/ticket/${fifteen}`,
      ),
    ).toBe(
      `https://api.traycer.test/api/connector-bindings/telegram/ticket/${fifteen}`,
    );
  });
});

describe("arbitrary-key stem classifier", () => {
  /**
   * The one capability no enumerated key list has: the key is classified by
   * stem, so any prefix or suffix around it still redacts.
   */
  it("redacts an arbitrarily prefixed sensitive key", () => {
    expect(redactSensitiveText("OPENAI_API_KEY=sk-live-x")).toBe(
      "OPENAI_API_KEY=<redacted>",
    );
    expect(redactSensitiveText("GITHUB_TOKEN=abc123")).toBe(
      "GITHUB_TOKEN=<redacted>",
    );
    expect(redactSensitiveText('{"MY_SECRET_TOKEN": "abc123"}')).toBe(
      '{"MY_SECRET_TOKEN": <redacted>}',
    );
  });

  /** A `*_tokens` usage COUNT is the most common number in CLI diagnostics. */
  it("leaves token counts alone", () => {
    expect(redactSensitiveText("max_tokens=4096")).toBe("max_tokens=4096");
    expect(redactSensitiveText("cache_read_input_tokens: 12")).toBe(
      "cache_read_input_tokens: 12",
    );
  });

  it("does not eat the auth scheme the header pattern kept", () => {
    expect(redactSensitiveText("Authorization: token ghs_x")).toBe(
      "Authorization: token <redacted>",
    );
  });
});

describe("redactHomeDirectoryNames", () => {
  it.each([
    [
      "/Users/synthetic-user/.traycer/host/install/host-main.cjs",
      "/Users/<redacted>/.traycer/host/install/host-main.cjs",
    ],
    [
      "/home/synthetic-user/.traycer/host/install/host-runtime/spawn-broker-worker.cjs",
      "/home/<redacted>/.traycer/host/install/host-runtime/spawn-broker-worker.cjs",
    ],
    [
      "C:\\Users\\SyntheticUser\\.traycer\\host\\install\\host-main.cjs",
      "C:\\Users\\<redacted>\\.traycer\\host\\install\\host-main.cjs",
    ],
    ["C:/Users/SyntheticUser/x", "C:/Users/<redacted>/x"],
    ["/homes/SyntheticUser/x", "/homes/<redacted>/x"],
    ["C:\\\\Users\\\\SyntheticUser\\\\x", "C:\\\\Users\\\\<redacted>\\\\x"],
    ["file:///Users/synthetic-user/x.js", "file:///Users/<redacted>/x.js"],
    ["/Users/Synthetic User/.traycer/x", "/Users/<redacted>/.traycer/x"],
    ["/Users/Synthetic  User/.traycer/x", "/Users/<redacted>/.traycer/x"],
    ["/Users/Synthetic\tUser/.traycer/x", "/Users/<redacted>/.traycer/x"],
    [
      "C:\\Users\\Synthetic  User\\.traycer\\cli\\main.js",
      "C:\\Users\\<redacted>\\.traycer\\cli\\main.js",
    ],
    ["/home/synthetic-user", "/home/<redacted>"],
    ["open '/home/synthetic-user'", "open '/home/<redacted>'"],
    ["/var/home/synthetic-user/x", "/var/home/<redacted>/x"],
    ["c:\\users\\SyntheticUser\\x", "c:\\users\\<redacted>\\x"],
    ["/homework/x", "/homework/x"],
    ["/myhome/x", "/myhome/x"],
    ["/opt/traycer/x", "/opt/traycer/x"],
    ["/Users", "/Users"],
    ["/Users/<redacted>/x", "/Users/<redacted>/x"],
    // Windows folder names may carry an apostrophe or parentheses; a
    // following separator ends the name, so all of it goes.
    [
      "C:\\Users\\Syn'thetic\\.traycer\\x",
      "C:\\Users\\<redacted>\\.traycer\\x",
    ],
    [
      "C:\\Users\\Synthetic (Work)\\.traycer\\x",
      "C:\\Users\\<redacted>\\.traycer\\x",
    ],
    ["/Users/Syn'thetic/.traycer/x", "/Users/<redacted>/.traycer/x"],
    ["/home/Syn'thetic", "/home/<redacted>"],
    // Leading whitespace is part of a separator-closed name.
    ["/Users/ Synthetic/.traycer/x", "/Users/<redacted>/.traycer/x"],
    ["/home/\tSynthetic/.traycer/x", "/home/<redacted>/.traycer/x"],
    [
      "C:\\Users\\ Synthetic\\.traycer\\x",
      "C:\\Users\\<redacted>\\.traycer\\x",
    ],
    [
      "C:\\Users\\\tSynthetic\\.traycer\\x",
      "C:\\Users\\<redacted>\\.traycer\\x",
    ],
    // A home root in prose with no name after it is left alone.
    ["under /Users/ and /home/ only", "under /Users/ and /home/ only"],
    // Prose after a quoted home path is not taken for the name.
    [
      "open '/home/synthetic-user' failed, see /tmp/x",
      "open '/home/<redacted>' failed, see /tmp/x",
    ],
    // Home roots behind a mount, drive or volume prefix, and after a delimiter.
    ["/mnt/c/Users/Syn/x", "/mnt/c/Users/<redacted>/x"],
    ["/c/Users/Syn/x", "/c/Users/<redacted>/x"],
    ["/cygdrive/c/Users/Syn/x", "/cygdrive/c/Users/<redacted>/x"],
    [
      "/System/Volumes/Data/Users/Syn/x",
      "/System/Volumes/Data/Users/<redacted>/x",
    ],
    [
      "/Volumes/Macintosh HD/Users/Syn/x",
      "/Volumes/Macintosh HD/Users/<redacted>/x",
    ],
    ["/usr/home/syn/x", "/usr/home/<redacted>/x"],
    ["\\\\wsl$\\Ubuntu\\home\\syn\\x", "\\\\wsl$\\Ubuntu\\home\\<redacted>\\x"],
    [
      "\\\\wsl.localhost\\Ubuntu\\home\\syn\\x",
      "\\\\wsl.localhost\\Ubuntu\\home\\<redacted>\\x",
    ],
    ["    at f (/Users/syn/x.js:1:1)", "    at f (/Users/<redacted>/x.js:1:1)"],
    ["    at /home/syn/x.js:1:1", "    at /home/<redacted>/x.js:1:1"],
    ['{"cwd":"/home/syn/x"}', '{"cwd":"/home/<redacted>/x"}'],
    ["cwd=/home/syn/x", "cwd=/home/<redacted>/x"],
    ["file:///C:/Users/Syn/x.js", "file:///C:/Users/<redacted>/x.js"],
    ["file:///mnt/c/Users/Syn/x.js", "file:///mnt/c/Users/<redacted>/x.js"],
    [
      '{"p":"C:\\\\Users\\\\Syn\\\\x"}',
      '{"p":"C:\\\\Users\\\\<redacted>\\\\x"}',
    ],
    ["\\\\?\\C:\\Users\\Syn\\x", "\\\\?\\C:\\Users\\<redacted>\\x"],
    ["PATH=/usr/bin:/home/syn/bin", "PATH=/usr/bin:/home/<redacted>/bin"],
    ["null/Users/syn/x.html", "null/Users/<redacted>/x.html"],
    ["[/home/syn/x]", "[/home/<redacted>/x]"],
    ["a\n/home/syn/x", "a\n/home/<redacted>/x"],
    // A users or home segment inside a web route, a URL path or a module id is
    // no home root.
    [
      "https://credit.test/api/collab/users/lookup",
      "https://credit.test/api/collab/users/lookup",
    ],
    ["POST /api/collab/users/lookup", "POST /api/collab/users/lookup"],
    ["/api/collab/users/lookup", "/api/collab/users/lookup"],
    ["https://api.test/users/42", "https://api.test/users/42"],
    ["http://localhost:3000/users/42", "http://localhost:3000/users/42"],
    ["/x/users/42", "/x/users/42"],
    ["/a/home/feed", "/a/home/feed"],
    ["https://home/feed", "https://home/feed"],
    [
      "@/components/home/landing-draft-surface",
      "@/components/home/landing-draft-surface",
    ],
    // A multiword name ends at the delimiter that closes its quote or bracket.
    [
      "ENOENT: no such file or directory, scandir '/Users/Syn Thetic'",
      "ENOENT: no such file or directory, scandir '/Users/<redacted>'",
    ],
    [
      "EACCES: permission denied, lstat '/home/Syn Thetic'",
      "EACCES: permission denied, lstat '/home/<redacted>'",
    ],
    [
      "ENOENT: no such file or directory, watch 'C:\\Users\\Syn Thetic'",
      "ENOENT: no such file or directory, watch 'C:\\Users\\<redacted>'",
    ],
    ['open "/Users/Syn Thetic"', 'open "/Users/<redacted>"'],
    ["(/Users/Syn Thetic)", "(/Users/<redacted>)"],
    ["`/Users/Syn Thetic`", "`/Users/<redacted>`"],
    ["[/Users/Syn Thetic]", "[/Users/<redacted>]"],
    ["{/home/Syn Thetic}", "{/home/<redacted>}"],
    ['{"cwd":"/home/Syn Thetic"}', '{"cwd":"/home/<redacted>"}'],
    ["'C:\\Users\\Syn (Work)'", "'C:\\Users\\<redacted>'"],
    // A closer still closes when punctuation or text follows it.
    [
      '{"cwd":"/home/Syn Thetic","pid":1}',
      '{"cwd":"/home/<redacted>","pid":1}',
    ],
    [
      '{"cwd":"C:\\\\Users\\\\Syn Thetic","pid":1}',
      '{"cwd":"C:\\\\Users\\\\<redacted>","pid":1}',
    ],
    [
      "failed to open '/Users/Syn Thetic'.",
      "failed to open '/Users/<redacted>'.",
    ],
    ["[ '/Users/Syn Thetic', '/tmp' ]", "[ '/Users/<redacted>', '/tmp' ]"],
    ["(/home/Syn Thetic), then", "(/home/<redacted>), then"],
    ["<C:\\Users\\Syn Thetic>.", "<C:\\Users\\<redacted>>."],
    ['"/Users/Syn Thetic"x', '"/Users/<redacted>"x'],
    ["{/home/Syn Thetic}x", "{/home/<redacted>}x"],
    ["'C:\\Users\\Syn (Work)',", "'C:\\Users\\<redacted>',"],
    // Two quoted paths on one line: each path's name is its own.
    [
      "copy '/home/syn a' to '/home/syn b/x'",
      "copy '/home/<redacted>' to '/home/<redacted>/x'",
    ],
    [
      "copy '/home/syna' to '/home/synb/x'",
      "copy '/home/<redacted>' to '/home/<redacted>/x'",
    ],
    [
      "'/home/syn' and '/home/other/x'",
      "'/home/<redacted>' and '/home/<redacted>/x'",
    ],
    [
      "(/home/syn a) and (/home/syn b/x)",
      "(/home/<redacted>) and (/home/<redacted>/x)",
    ],
    // An apostrophe or parentheses inside a name stay part of it.
    ["'/Users/O'Brien Syn/x'", "'/Users/<redacted>/x'"],
    ["'/Users/O'Brien'", "'/Users/<redacted>'"],
    ["'/Users/O'Brien Syn'", "'/Users/<redacted>'"],
    ["'/Users/O'Brien Syn',", "'/Users/<redacted>',"],
    ["'/Users/O'Brien'.", "'/Users/<redacted>'."],
    ["'/Users/O'Brien", "'/Users/<redacted>"],
    ["C:\\Users\\Syn (Work) Two\\x", "C:\\Users\\<redacted>\\x"],
    ["C:\\Users\\a(b)\\x", "C:\\Users\\<redacted>\\x"],
    // A name a separator ends keeps every bracket, brace and parenthesis,
    // with the spaces inside them.
    [
      "C:\\Users\\Syn (Work Account)\\.traycer\\cli\\main.js",
      "C:\\Users\\<redacted>\\.traycer\\cli\\main.js",
    ],
    ["/Users/Syn (Work Account)/x", "/Users/<redacted>/x"],
    ["C:\\Users\\Syn [Thetic]\\x", "C:\\Users\\<redacted>\\x"],
    ["/home/Syn [Thetic]/x", "/home/<redacted>/x"],
    ["/home/Syn {Thetic}/x", "/home/<redacted>/x"],
    ["C:\\Users\\Syn (Thetic\\x", "C:\\Users\\<redacted>\\x"],
    ["/home/Syn (Thetic/x", "/home/<redacted>/x"],
    ["C:\\Users\\Syn x)\\y", "C:\\Users\\<redacted>\\y"],
    ["C:\\Users\\'Syn x\\y", "C:\\Users\\<redacted>\\y"],
    ["/Users/(Syn) Thetic/x", "/Users/<redacted>/x"],
    ["'C:\\Users\\Syn (Work Account)'", "'C:\\Users\\<redacted>'"],
    ["(C:\\Users\\Syn (Work Account))", "(C:\\Users\\<redacted>)"],
    [
      '{"cwd":"C:\\\\Users\\\\Syn (Work Account)\\\\x"}',
      '{"cwd":"C:\\\\Users\\\\<redacted>\\\\x"}',
    ],
    // Paths next to each other stay apart, whatever their brackets.
    [
      "copy '/home/syn (a)' to '/home/syn [b]/x'",
      "copy '/home/<redacted>' to '/home/<redacted>/x'",
    ],
    ["[/home/a] [/home/b/x]", "[/home/<redacted>] [/home/<redacted>/x]"],
    ["(/home/a) (/home/b c/x)", "(/home/<redacted>) (/home/<redacted>/x)"],
    ["copy '/home/syn a' to 'x/y'", "copy '/home/<redacted>' to 'x/y'"],
    // A closer that pairs with no opener ends only the bare name; a route keeps its segment.
    ["at /Users/syn is gone)", "at /Users/<redacted> is gone)"],
    ["at /Users/syn is gone).", "at /Users/<redacted> is gone)."],
    ["POST /api/collab/users/lookup'", "POST /api/collab/users/lookup'"],
    ["POST /api/collab/users/lookup',", "POST /api/collab/users/lookup',"],
    [
      "'https://credit.test/api/collab/users/lookup'",
      "'https://credit.test/api/collab/users/lookup'",
    ],
  ])("rewrites %j to %j", (input, expected) => {
    expect(redactHomeDirectoryNames(input)).toBe(expected);
    expect(redactHomeDirectoryNames(expected)).toBe(expected);
  });
});
