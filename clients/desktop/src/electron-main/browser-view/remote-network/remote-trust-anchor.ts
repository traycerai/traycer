import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { composeRequestAbort } from "@traycer-clients/shared/auth/request-abort";
import { z } from "zod";
import { describeLogError, log } from "../../app/logger";

const READ_TIMEOUT_MS = 10_000;
/** The least time between two reads while there is no certificate. */
const REREAD_AFTER_MS = 60_000;
/** How long a certificate check waits for a read that is under way. */
const CHECK_WAIT_MS = READ_TIMEOUT_MS;

/** Chromium's `net::ERR_CERT_AUTHORITY_INVALID`. */
const CERT_AUTHORITY_INVALID = -202;
/** `setCertificateVerifyProc` answers. */
const ACCEPT = 0;
const USE_CHROMIUM_RESULT = -3;

const trustAnchorResponseSchema = z.object({ certificate_pem: z.string() });

/**
 * `GET /api/v3/hosts/:hostId/trust-anchor` for the machine's owner. `null` when
 * the machine has no certificate, or the account service does not know the
 * route.
 */
export async function fetchHostTrustAnchor(
  authnBaseUrl: string,
  bearerToken: string,
  hostId: string,
): Promise<string | null> {
  const url = new URL(
    `api/v3/hosts/${encodeURIComponent(hostId)}/trust-anchor`,
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  );
  const abort = composeRequestAbort(null, READ_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        Accept: "application/json",
      },
      redirect: "manual",
      signal: abort.signal,
    });
    if (response.status === 404) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`the account service answered ${response.status}`);
    }
    return trustAnchorResponseSchema.parse(await response.json())
      .certificate_pem;
  } finally {
    abort.clear();
  }
}

/**
 * The public certificate that signs what the gateway answers for one machine's
 * covered sites. It comes from the account service and never from the machine,
 * which could name an authority of its own.
 */
export class RemoteTrustAnchor {
  private certificate: X509Certificate | null = null;
  private reading: Promise<void> | null = null;
  private lastReadAt: number | null = null;

  constructor(private readonly fetchPem: () => Promise<string | null>) {}

  /** Starts a read, unless there is a certificate or one was read for lately. */
  read(): void {
    if (this.certificate !== null || this.reading !== null) return;
    const now = performance.now();
    if (this.lastReadAt !== null && now - this.lastReadAt < REREAD_AFTER_MS) {
      return;
    }
    this.lastReadAt = now;
    const reading: Promise<void> = this.readNow().then((certificate) => {
      // One that was forgotten meanwhile is not taken back.
      if (this.reading !== reading) return;
      this.reading = null;
      this.certificate = certificate;
    });
    this.reading = reading;
  }

  /**
   * Drops the certificate, one still being read included: the machine is no
   * longer this owner's. The next check asks the account service again.
   */
  forget(): void {
    this.certificate = null;
    this.reading = null;
    this.lastReadAt = null;
  }

  /** Whether it signed `certificatePem`, or is not read and may have. */
  mayHaveSigned(certificatePem: string): boolean {
    if (this.certificate === null) return true;
    const signed = parseCertificate(certificatePem);
    return signed !== null && isSignedBy(signed, this.certificate);
  }

  /** The certificate, waiting a while for a read that is under way. */
  async current(): Promise<X509Certificate | null> {
    this.read();
    const reading = this.reading;
    if (reading !== null) {
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CHECK_WAIT_MS);
      });
      await Promise.race([reading, waited]);
      clearTimeout(timer);
    }
    return this.certificate;
  }

  private async readNow(): Promise<X509Certificate | null> {
    try {
      const pem = await this.fetchPem();
      return pem === null ? null : new X509Certificate(pem);
    } catch (error) {
      log.warn("[remote-network] machine certificate not read", {
        error: describeLogError(error),
      });
      return null;
    }
  }
}

/** What Electron hands a certificate check, as far as it is read here. */
export interface CertificateCheck {
  readonly hostname: string;
  readonly certificate: { readonly data: string };
  readonly errorCode: number;
}

/**
 * The certificate check of one machine's partitions. It only ever turns
 * Chromium's "unknown authority" into an acceptance, for a certificate this
 * machine's anchor signed. Chromium reports the first problem it finds, so the
 * name and the dates are checked here too.
 */
export function verifyAgainstTrustAnchor(
  anchor: RemoteTrustAnchor,
): (check: CertificateCheck, callback: (result: number) => void) => void {
  return (check, callback) => {
    if (check.errorCode !== CERT_AUTHORITY_INVALID) {
      callback(USE_CHROMIUM_RESULT);
      return;
    }
    void anchor.current().then((authority) => {
      callback(
        authority !== null && isValidUnder(authority, check)
          ? ACCEPT
          : USE_CHROMIUM_RESULT,
      );
    });
  };
}

function isValidUnder(
  authority: X509Certificate,
  check: CertificateCheck,
): boolean {
  const certificate = parseCertificate(check.certificate.data);
  if (certificate === null) return false;
  const now = Date.now();
  return (
    isSignedBy(certificate, authority) &&
    namesSite(certificate, check.hostname) &&
    Date.parse(certificate.validFrom) <= now &&
    now <= Date.parse(certificate.validTo)
  );
}

function parseCertificate(pem: string): X509Certificate | null {
  try {
    return new X509Certificate(pem);
  } catch {
    return null;
  }
}

function isSignedBy(
  certificate: X509Certificate,
  authority: X509Certificate,
): boolean {
  return (
    certificate.checkIssued(authority) &&
    certificate.verify(authority.publicKey)
  );
}

function namesSite(certificate: X509Certificate, hostname: string): boolean {
  const name = hostname.replace(/^\[(.*)\]$/, "$1");
  return isIP(name) === 0
    ? certificate.checkHost(name, { subject: "never" }) !== undefined
    : certificate.checkIP(name) !== undefined;
}
