// @vitest-environment node
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  fetchHostTrustAnchor,
  RemoteTrustAnchor,
  verifyAgainstTrustAnchor,
} from "../remote-trust-anchor";

vi.mock("../../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

const AUTHORITY_INVALID = -202;
const ACCEPT = 0;
const USE_CHROMIUM_RESULT = -3;

interface Certificates {
  readonly anchor: string;
  /** Signed by the anchor. */
  readonly leaf: string;
  /** Signed by another machine's authority. */
  readonly foreignLeaf: string;
  /** Signed by an authority that only has the anchor's name. */
  readonly impostorLeaf: string;
}

let directory = "";
let certificates: Certificates;

function openssl(args: readonly string[]): void {
  execFileSync("openssl", args, { cwd: directory, stdio: "pipe" });
}

const NEW_KEY = [
  "-newkey",
  "ec",
  "-pkeyopt",
  "ec_paramgen_curve:P-256",
  "-nodes",
];

function makeAuthority(file: string, name: string): void {
  openssl([
    "req",
    "-x509",
    ...NEW_KEY,
    "-days",
    "30",
    "-subj",
    `/CN=${name}`,
    "-keyout",
    `${file}.key`,
    "-out",
    `${file}.pem`,
  ]);
}

/** A leaf with no key identifiers, so only its signature ties it to a key. */
function makeLeaf(file: string, authority: string): string {
  openssl([
    "req",
    "-new",
    ...NEW_KEY,
    "-subj",
    "/CN=subject-only.example",
    "-keyout",
    `${file}.key`,
    "-out",
    `${file}.csr`,
  ]);
  openssl([
    "x509",
    "-req",
    "-days",
    "10",
    "-in",
    `${file}.csr`,
    "-CA",
    `${authority}.pem`,
    "-CAkey",
    `${authority}.key`,
    "-CAcreateserial",
    "-extfile",
    "leaf.ext",
    "-out",
    `${file}.pem`,
  ]);
  return readFileSync(join(directory, `${file}.pem`), "utf8");
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "trust-anchor-"));
  writeFileSync(
    join(directory, "leaf.ext"),
    [
      "subjectKeyIdentifier=none",
      "authorityKeyIdentifier=none",
      "subjectAltName=DNS:site.example,DNS:alias.example,DNS:*.wild.example,IP:10.1.2.3",
      "",
    ].join("\n"),
  );
  makeAuthority("anchor", "Machine A");
  makeAuthority("foreign", "Machine B");
  makeAuthority("impostor", "Machine A");
  certificates = {
    anchor: readFileSync(join(directory, "anchor.pem"), "utf8"),
    leaf: makeLeaf("leaf", "anchor"),
    foreignLeaf: makeLeaf("foreign-leaf", "foreign"),
    impostorLeaf: makeLeaf("impostor-leaf", "impostor"),
  };
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function check(
  anchor: RemoteTrustAnchor,
  hostname: string,
  certificate: string,
  errorCode: number,
): Promise<number> {
  return new Promise((resolve) => {
    verifyAgainstTrustAnchor(anchor)(
      { hostname, certificate: { data: certificate }, errorCode },
      resolve,
    );
  });
}

describe("verifyAgainstTrustAnchor", () => {
  it.each([0, -200, -201, -203])(
    "keeps Chromium's answer for error %i, without reading the certificate",
    async (errorCode) => {
      const fetchPem = vi.fn(async () => certificates.anchor);
      const anchor = new RemoteTrustAnchor(fetchPem);

      await expect(
        check(anchor, "site.example", certificates.leaf, errorCode),
      ).resolves.toBe(USE_CHROMIUM_RESULT);
      expect(fetchPem).not.toHaveBeenCalled();
    },
  );

  it.each(["site.example", "alias.example", "any.wild.example", "10.1.2.3"])(
    "accepts a certificate the anchor signed for %s",
    async (hostname) => {
      const anchor = new RemoteTrustAnchor(async () => certificates.anchor);

      await expect(
        check(anchor, hostname, certificates.leaf, AUTHORITY_INVALID),
      ).resolves.toBe(ACCEPT);
    },
  );

  it.each(["other.example", "subject-only.example", "10.1.2.4"])(
    "refuses a certificate that does not name %s",
    async (hostname) => {
      const anchor = new RemoteTrustAnchor(async () => certificates.anchor);

      await expect(
        check(anchor, hostname, certificates.leaf, AUTHORITY_INVALID),
      ).resolves.toBe(USE_CHROMIUM_RESULT);
    },
  );

  it.each<[string, () => string]>([
    ["another machine's authority", () => certificates.foreignLeaf],
    [
      "an authority that only copies the anchor's name",
      () => certificates.impostorLeaf,
    ],
  ])("refuses a certificate signed by %s", async (_label, leaf) => {
    const anchor = new RemoteTrustAnchor(async () => certificates.anchor);

    await expect(
      check(anchor, "site.example", leaf(), AUTHORITY_INVALID),
    ).resolves.toBe(USE_CHROMIUM_RESULT);
  });

  it.each<[string, (leaf: X509Certificate) => number]>([
    ["has expired", (leaf) => Date.parse(leaf.validTo) + 1_000],
    ["is not yet valid", (leaf) => Date.parse(leaf.validFrom) - 1_000],
  ])("refuses a certificate that %s", async (_label, at) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at(new X509Certificate(certificates.leaf)));
    const anchor = new RemoteTrustAnchor(async () => certificates.anchor);

    await expect(
      check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID),
    ).resolves.toBe(USE_CHROMIUM_RESULT);
  });

  it("refuses when the machine has no certificate", async () => {
    const anchor = new RemoteTrustAnchor(async () => null);

    await expect(
      check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID),
    ).resolves.toBe(USE_CHROMIUM_RESULT);
  });

  it("makes a check that starts during a read wait for it", async () => {
    const read = Promise.withResolvers<string | null>();
    const anchor = new RemoteTrustAnchor(() => read.promise);
    anchor.read();
    const answered = vi.fn();

    const answer = check(
      anchor,
      "site.example",
      certificates.leaf,
      AUTHORITY_INVALID,
    ).then(answered);
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).not.toHaveBeenCalled();
    read.resolve(certificates.anchor);
    await answer;

    expect(answered).toHaveBeenCalledWith(ACCEPT);
  });

  it("waits no more than 10 seconds for a read", async () => {
    vi.useFakeTimers();
    const anchor = new RemoteTrustAnchor(
      () => new Promise<string | null>(() => {}),
    );
    const answered = vi.fn();

    void check(
      anchor,
      "site.example",
      certificates.leaf,
      AUTHORITY_INVALID,
    ).then(answered);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(answered).toHaveBeenCalledWith(USE_CHROMIUM_RESULT);
  });

  it.each<[string, () => Promise<string | null>]>([
    ["had none", async () => null],
    [
      "failed",
      async () => {
        throw new Error("offline");
      },
    ],
  ])(
    "reads again a minute after a read that %s, then stops once it has one",
    async (_label, firstAnswer) => {
      vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
      const fetchPem = vi
        .fn<() => Promise<string | null>>()
        .mockImplementationOnce(firstAnswer)
        .mockResolvedValue(certificates.anchor);
      const anchor = new RemoteTrustAnchor(fetchPem);
      const ask = () =>
        check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID);

      await expect(ask()).resolves.toBe(USE_CHROMIUM_RESULT);
      await vi.advanceTimersByTimeAsync(59_999);
      await expect(ask()).resolves.toBe(USE_CHROMIUM_RESULT);
      expect(fetchPem).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(ask()).resolves.toBe(ACCEPT);
      await vi.advanceTimersByTimeAsync(600_000);
      await expect(ask()).resolves.toBe(ACCEPT);
      expect(fetchPem).toHaveBeenCalledTimes(2);
    },
  );
});

describe("RemoteTrustAnchor.mayHaveSigned", () => {
  it("says so of any certificate while the machine's own is unread, and of its own after", async () => {
    const anchor = new RemoteTrustAnchor(async () => certificates.anchor);
    expect(anchor.mayHaveSigned(certificates.foreignLeaf)).toBe(true);

    await anchor.current();

    expect(anchor.mayHaveSigned(certificates.leaf)).toBe(true);
    expect(anchor.mayHaveSigned(certificates.foreignLeaf)).toBe(false);
    expect(anchor.mayHaveSigned(certificates.impostorLeaf)).toBe(false);
  });
});

describe("RemoteTrustAnchor.forget", () => {
  it("refuses a certificate that was accepted before, and asks the account service again at once", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
    const fetchPem = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(certificates.anchor)
      .mockResolvedValue(null);
    const anchor = new RemoteTrustAnchor(fetchPem);
    const ask = () =>
      check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID);
    await expect(ask()).resolves.toBe(ACCEPT);

    anchor.forget();

    await expect(ask()).resolves.toBe(USE_CHROMIUM_RESULT);
    expect(fetchPem).toHaveBeenCalledTimes(2);
  });

  it("reads again before the minute is out when the last read found nothing", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
    const fetchPem = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(certificates.anchor);
    const anchor = new RemoteTrustAnchor(fetchPem);
    const ask = () =>
      check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID);
    await expect(ask()).resolves.toBe(USE_CHROMIUM_RESULT);
    await vi.advanceTimersByTimeAsync(1_000);

    anchor.forget();

    await expect(ask()).resolves.toBe(ACCEPT);
    expect(fetchPem).toHaveBeenCalledTimes(2);
  });

  it("does not take back a certificate whose read was under way when it was forgotten", async () => {
    const underWay = Promise.withResolvers<string | null>();
    const fetchPem = vi
      .fn<() => Promise<string | null>>()
      .mockReturnValueOnce(underWay.promise)
      .mockResolvedValue(null);
    const anchor = new RemoteTrustAnchor(fetchPem);
    anchor.read();

    anchor.forget();
    underWay.resolve(certificates.anchor);
    await underWay.promise;
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      check(anchor, "site.example", certificates.leaf, AUTHORITY_INVALID),
    ).resolves.toBe(USE_CHROMIUM_RESULT);
    expect(fetchPem).toHaveBeenCalledTimes(2);
  });
});

describe("fetchHostTrustAnchor", () => {
  function answer(status: number, body: string) {
    const fetchMock = vi.fn(
      async (_url: URL, _init: RequestInit) => new Response(body, { status }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("asks for the machine's certificate with the bearer and returns it", async () => {
    const fetchMock = answer(200, JSON.stringify({ certificate_pem: "PEM" }));

    await expect(
      fetchHostTrustAnchor("https://authn.example/base", "token-1", "a/b"),
    ).resolves.toBe("PEM");

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url?.href).toBe(
      "https://authn.example/base/api/v3/hosts/a%2Fb/trust-anchor",
    );
    expect(init?.headers).toMatchObject({ Authorization: "Bearer token-1" });
  });

  it("answers null for a 404", async () => {
    answer(404, "{}");

    await expect(
      fetchHostTrustAnchor("https://authn.example", "token-1", "host-1"),
    ).resolves.toBeNull();
  });

  it.each([
    ["another status", 500, JSON.stringify({ certificate_pem: "PEM" })],
    ["a body without the certificate", 200, JSON.stringify({ pem: "PEM" })],
    ["a body that is not JSON", 200, "<html>"],
  ])("rejects %s", async (_label, status, body) => {
    answer(status, body);

    await expect(
      fetchHostTrustAnchor("https://authn.example", "token-1", "host-1"),
    ).rejects.toThrow();
  });
});
