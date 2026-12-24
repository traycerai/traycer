import { describe, expect, it } from "vitest";
import {
  customConnectorCheckAnswerReaderSchema,
  customConnectorCheckAnswerSchema,
  customConnectorCheckBodySchema,
  customConnectorCredentialPatchSchema,
  customConnectorSignInAnswerReaderSchema,
  customConnectorSignInAnswerSchema,
  customHeaderNameSchema,
} from "../custom-connector-requests";
import { ADDRESS, KEY, SECRET_ID } from "./custom-connector-fixtures";

describe("a header name", () => {
  it.each([
    "Accept",
    "accept-encoding",
    "Connection",
    "Content-Length",
    "Content-Type",
    "Cookie",
    "Expect",
    "HOST",
    "Keep-Alive",
    "Last-Event-ID",
    "Mcp-Session-Id",
    "Origin",
    "Proxy-Authorization",
    "Referer",
    "TE",
    "Trailer",
    "Transfer-Encoding",
    "Upgrade",
    "User-Agent",
    "X-MCP-Tools",
    "X Workspace",
    "X:Workspace",
    "",
  ])("is refused: %j", (name) => {
    expect(customHeaderNameSchema.safeParse(name).success).toBe(false);
  });

  it.each(["Authorization", "X-API-Key", "Hostname", "Accept-Language"])(
    "is accepted: %s",
    (name) => {
      expect(customHeaderNameSchema.safeParse(name).success).toBe(true);
    },
  );
});

describe("a credential patch", () => {
  it.each([
    ["browser", { keyHeader: null }],
    ["browser", { pat: KEY }],
    ["none", { patSecretId: SECRET_ID }],
  ])("refuses a key field beside the %s sign-in", (signIn, field) => {
    expect(
      customConnectorCredentialPatchSchema.safeParse({ signIn, ...field })
        .success,
    ).toBe(false);
  });

  it("refuses a typed key together with a saved one", () => {
    expect(
      customConnectorCredentialPatchSchema.safeParse({
        signIn: "key",
        pat: KEY,
        patSecretId: SECRET_ID,
      }).success,
    ).toBe(false);
  });

  it("refuses a check of a typed key together with a saved one", () => {
    expect(
      customConnectorCheckBodySchema.safeParse({
        url: ADDRESS,
        key: KEY,
        secretId: SECRET_ID,
      }).success,
    ).toBe(false);
  });
});

describe("an answer from a newer authn", () => {
  it("is read without the fields it added, at each level", () => {
    const answer = {
      signIn: "key",
      keyHeader: null,
      secret: { id: SECRET_ID, name: "Acme key", owned: true },
      headerNames: ["X-Workspace"],
    };
    const newer = {
      ...answer,
      later: true,
      secret: { ...answer.secret, later: true },
    };
    expect(customConnectorSignInAnswerSchema.safeParse(newer).success).toBe(
      false,
    );
    expect(customConnectorSignInAnswerReaderSchema.parse(newer)).toEqual(
      answer,
    );
  });

  it("is read without a field the check's answer added", () => {
    const answer = { signIn: null, name: null, accepted: null, tools: null };
    const newer = { ...answer, later: true };
    expect(customConnectorCheckAnswerSchema.safeParse(newer).success).toBe(
      false,
    );
    expect(customConnectorCheckAnswerReaderSchema.parse(newer)).toEqual(answer);
  });
});
