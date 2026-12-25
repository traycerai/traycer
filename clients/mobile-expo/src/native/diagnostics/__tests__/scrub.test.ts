import { describe, expect, test } from "vitest";

import { scrubLine } from "../scrub";

// Built from parts, so that no secret scanner takes them for live ones.
const bearer = ["made", "up", "bearer", "value"].join(".");
const jwt = [`ey${"J"}mYWtlIjoxfQ`, "bm90LXJlYWwtZGF0YQ", "c2lnbmF0dXJl"].join(
  ".",
);
const queryToken = ["query", "credential", "value"].join("-");
const queryCode = ["one", "time", "code"].join("-");
const hexId = "0a1b2c3d4e5f".repeat(2);
const apiKey = ["zz", "madeUp", "A1b2C3d4E5f6G7h8"].join("_");
const firstUuid = ["1234abcd", "0000", "4000", "8000", "00000000000a"].join(
  "-",
);
const otherUuid = ["1234abcd", "0000", "4000", "8000", "00000000000b"].join(
  "-",
);

describe("scrubLine", () => {
  test.each([
    {
      kind: "a bearer header",
      text: `Authorization: Bearer ${bearer} was refused`,
      secrets: [bearer],
    },
    {
      kind: "a bare JWT",
      text: `rejected ${jwt} as expired`,
      secrets: jwt.split("."),
    },
    {
      kind: "a token and a code in a query",
      text: `GET https://api.example.test/cb?token=${queryToken}&code=${queryCode} failed`,
      secrets: [queryToken, queryCode],
    },
    {
      kind: "an id in a URL path",
      text: `GET https://api.example.test/tasks/${hexId}/chats failed`,
      secrets: [hexId],
    },
    {
      kind: "an email address",
      text: "no account for some.person+lab@mail.example.test here",
      secrets: ["some.person", "mail.example.test"],
    },
    {
      kind: "a long hex id",
      text: `host ${hexId} is away`,
      secrets: [hexId],
    },
    {
      kind: "an API key",
      text: `provider refused ${apiKey}`,
      secrets: [apiKey],
    },
    {
      kind: "a path under a home folder with a space",
      text: "cannot read /Users/made up/Side Project/secret plan.txt",
      secrets: ["made up", "Side Project", "secret plan"],
    },
    {
      kind: "a long quoted sentence",
      text: 'could not send "please fire the whole purple team on Monday" to it',
      secrets: ["purple team", "Monday"],
    },
    {
      kind: "a long quote after a short one",
      text: 'code "a" then "please fire the whole purple team on Monday" end',
      secrets: ["purple team"],
    },
    {
      kind: "a sentence in single quotes",
      text: "could not send 'please fire the whole purple team' to it",
      secrets: ["purple team"],
    },
    {
      kind: "a query behind brackets and apostrophes",
      text: "https://a.example.test/cb?x=a)firsttail&q=it's-secondtail failed",
      secrets: ["firsttail", "secondtail"],
    },
    {
      kind: "the query of a deep link and of a bare www address",
      text: "traycer://auth/callback?state=deepstate www.a.example.test/cb?next=barenext",
      secrets: ["deepstate", "barenext"],
    },
    {
      kind: "a code in JSON",
      text: '{"code":"JsonCode7Value"}',
      secrets: ["JsonCode7Value"],
    },
    {
      kind: "a user code, an IP address, a phone number and a short path id",
      text: "WXYZ-9Q2A at 192.0.2.20, +1 555 010 9999, https://a.example.test/invite/Xk9fQ2mZ",
      secrets: ["WXYZ-9Q2A", "192.0.2.20", "555 010 9999", "Xk9fQ2mZ"],
    },
    {
      kind: "a relative path",
      text: "cannot read Documents/Secret Client/notes.txt",
      secrets: ["Secret", "Client", "notes"],
    },
    {
      kind: "a branch without quotes",
      text: "worktree someone/fix-login not found",
      secrets: ["someone", "fix-login"],
    },
    {
      kind: "a short quoted title",
      text: 'opened "Buy milk" twice',
      secrets: ["Buy milk"],
    },
    {
      kind: "a name in an address path",
      text: "GET https://a.example.test/tasks/Fix%20the%20login failed",
      secrets: ["Fix", "login"],
    },
    {
      kind: "a user and password in an address",
      text: "https://someuser:somepassword@a.example.test/x refused",
      secrets: ["someuser", "somepassword"],
    },
    {
      kind: "a quote that is never closed",
      text: 'said "unclosed walrus plan',
      secrets: ["walrus"],
    },
    {
      kind: "a quoted message too long to read whole",
      text: `said "overlong otter plan ${"w ".repeat(1100)}" end`,
      secrets: ["otter"],
    },
    {
      kind: "a query without a scheme",
      text: "callback?state=barestate&next=barefollow",
      secrets: ["barestate", "barefollow"],
    },
    {
      kind: "the query of a JSON-escaped address",
      text: String.raw`https:\/\/a.example.test\/cb?state=escapedstate`,
      secrets: ["escapedstate"],
    },
    {
      kind: "the route on a server that is not ours",
      text: "https://a.example.test/users/pathperson/x",
      secrets: ["pathperson"],
    },
    {
      kind: "a computer's name",
      text: "reached Robin-MacBook-Pro.local",
      secrets: ["Robin"],
    },
    {
      kind: "an account on a computer",
      text: "ssh sshperson@sshbox failed",
      secrets: ["sshperson", "sshbox"],
    },
    {
      kind: "a branch named in words",
      text: "branch fix-login-for-acme not found",
      secrets: ["acme"],
    },
    {
      kind: "words in low and curly quotes",
      text: "said „feuert das Team“ then",
      secrets: ["feuert"],
    },
    {
      kind: "words in angle quotes",
      text: "said « virez la bande » then",
      secrets: ["virez"],
    },
    {
      kind: "words in corner brackets",
      text: "said 「紫のチーム」 then",
      secrets: ["紫のチーム"],
    },
    {
      kind: "words between escaped quotes",
      text: String.raw`{"note":"say \"heron\" then"}`,
      secrets: ["heron"],
    },
    {
      kind: "a capitalised one-word quote",
      text: 'opened "Nightingale"',
      secrets: ["Nightingale"],
    },
    {
      kind: "a short name in JSON",
      text: '{"n":"Jane"}',
      secrets: ["Jane"],
    },
    {
      kind: "passwords and one-time codes",
      text: "password is hunter2, pwd=swordfish pin=4931 otp: 804217",
      secrets: ["hunter2", "swordfish", "4931", "804217"],
    },
    {
      kind: "sign-in codes in lower case or unhyphenated",
      text: "try wxyz-9q2a or QRST7K3M",
      secrets: ["wxyz-9q2a", "QRST7K3M"],
    },
    {
      kind: "a phone number without a plus",
      text: "call 555-010-4477",
      secrets: ["555-010-4477"],
    },
    {
      kind: "encoded and non-Latin email addresses",
      text: "encoded%40example.test jöhn@exämple.test",
      secrets: ["encoded", "jöhn", "exämple"],
    },
    {
      kind: "a long number",
      text: "chat 314159265358979 is gone",
      secrets: ["314159265358979"],
    },
    {
      kind: "a password with an unescaped slash",
      text: "https://slashuser:p@headpart/tailpart@a.example.test/x",
      secrets: ["slashuser", "headpart", "tailpart"],
    },
  ])("removes $kind", ({ text, secrets }) => {
    const line = scrubLine(text);
    for (const secret of secrets) expect(line).not.toContain(secret);
  });

  test("numbers ids so that lines can be matched up", () => {
    const first = scrubLine(`chat ${firstUuid}`);
    const other = scrubLine(`chat ${otherUuid}`);
    expect(first).not.toContain(firstUuid);
    expect(other).not.toContain(otherUuid);
    expect(scrubLine(`chat ${firstUuid}`)).toBe(first);
    expect(other).not.toBe(first);
  });

  test("keeps what a failure is diagnosed by", () => {
    const line = scrubLine(
      `401 from https://api.traycer.test/v1/me?token=${queryToken}: state "ready", cannot read property 'foo' of undefined`,
    );
    expect(line).toContain("401");
    expect(line).toContain("https://api.traycer.test/v1/me");
    expect(line).toContain('"ready"');
    expect(line).toContain("'foo'");
  });

  test.each([
    "2/5",
    "application/json",
    "(reading 'Manager')",
    "12:34:56",
    "1:234567",
    "status code: 1006 code=ECONNRESET",
    "auth-code host-gone remote-session-closed",
    "cannot read property 'Foo' of undefined",
    "it's not the user's",
  ])("leaves %s as it is", (text) => {
    expect(scrubLine(`failed ${text} here`)).toBe(`failed ${text} here`);
  });

  test("keeps the place after a quote that is never closed", () => {
    const line = scrubLine('said "unclosed badger plan @ flush 1:2345');
    expect(line).not.toContain("badger");
    expect(line).toContain("@ flush 1:2345");
  });

  test("cuts a very long line", () => {
    const line = scrubLine("word ".repeat(1000));
    expect(line.length).toBeLessThanOrEqual(501);
    expect(line.endsWith("…")).toBe(true);
  });
});
