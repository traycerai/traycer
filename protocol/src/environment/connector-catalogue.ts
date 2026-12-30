import type { ConnectorProviderId } from "./connector-bindings";
import { connectorProviderLabel } from "./connector-provider-labels";

export type ConnectorSignIn = "browser" | "browser_fixed_client" | "none";

export interface ConnectorCatalogueEntry {
  id: string;
  name: string;
  url: string;
  /** Where the service was before. A connection made there keeps working and
   * stays the service's own; a new one is made at `url`. */
  formerUrls?: readonly string[];
  signIn: ConnectorSignIn;
  category: string;
}

export const CONNECTOR_CATALOGUE: readonly ConnectorCatalogueEntry[] = [
  {
    id: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    signIn: "browser_fixed_client",
    category: "Development",
  },
  {
    id: "gitlab",
    name: "GitLab",
    url: "https://gitlab.com/api/v4/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "atlassian",
    name: "Atlassian (Jira, Confluence)",
    url: "https://mcp.atlassian.com/v2/mcp",
    formerUrls: ["https://mcp.atlassian.com/v1/mcp"],
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "notion",
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "slack",
    name: "Slack",
    url: "https://mcp.slack.com/mcp",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "sentry",
    name: "Sentry",
    url: "https://mcp.sentry.dev/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "datadog",
    name: "Datadog",
    url: "https://mcp.datadoghq.com/v1/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "posthog",
    name: "PostHog",
    url: "https://mcp.posthog.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "vercel",
    name: "Vercel",
    url: "https://mcp.vercel.com",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    url: "https://mcp.cloudflare.com/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "supabase",
    name: "Supabase",
    url: "https://mcp.supabase.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "neon",
    name: "Neon",
    url: "https://mcp.neon.tech/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "planetscale",
    name: "PlanetScale",
    url: "https://mcp.pscale.dev/mcp/planetscale",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "prisma-postgres",
    name: "Prisma Postgres",
    url: "https://mcp.prisma.io/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "stripe",
    name: "Stripe",
    url: "https://mcp.stripe.com",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "figma",
    name: "Figma",
    url: "https://mcp.figma.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "context7",
    name: "Context7 (library docs)",
    url: "https://mcp.context7.com/mcp",
    signIn: "none",
    category: "Development",
  },
  {
    id: "hugging-face",
    name: "Hugging Face",
    url: "https://huggingface.co/mcp",
    signIn: "none",
    category: "Development",
  },
  {
    id: "canva",
    name: "Canva",
    url: "https://api.canva.com/connect/v1/mcp",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "asana",
    name: "Asana",
    url: "https://mcp.asana.com/v2/mcp",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "monday",
    name: "monday.com",
    url: "https://mcp.monday.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "clickup",
    name: "ClickUp",
    url: "https://mcp.clickup.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "airtable",
    name: "Airtable",
    url: "https://mcp.airtable.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "intercom",
    name: "Intercom",
    url: "https://mcp.intercom.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "hubspot",
    name: "HubSpot",
    url: "https://mcp.hubspot.com",
    signIn: "browser_fixed_client",
    category: "Business",
  },
  {
    id: "box",
    name: "Box",
    url: "https://mcp.box.com",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "netlify",
    name: "Netlify",
    url: "https://netlify-mcp.netlify.app/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "circleci",
    name: "CircleCI",
    url: "https://mcp.circleci.com/v1/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "pagerduty",
    name: "PagerDuty",
    url: "https://mcp.pagerduty.com/mcp",
    signIn: "browser_fixed_client",
    category: "Observability",
  },
  {
    id: "zapier",
    name: "Zapier",
    url: "https://mcp.zapier.com/api/mcp/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "honeycomb",
    name: "Honeycomb",
    url: "https://mcp.honeycomb.io/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "render",
    name: "Render",
    url: "https://mcp.render.com/mcp",
    signIn: "browser_fixed_client",
    category: "Development",
  },
  {
    id: "webflow",
    name: "Webflow",
    url: "https://mcp.webflow.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "dropbox",
    name: "Dropbox",
    url: "https://mcp.dropbox.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "granola",
    name: "Granola",
    url: "https://mcp.granola.ai/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "buildkite",
    name: "Buildkite",
    url: "https://mcp.buildkite.com/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "launchdarkly",
    name: "LaunchDarkly",
    url: "https://mcp.launchdarkly.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "mixpanel",
    name: "Mixpanel",
    url: "https://mcp.mixpanel.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "amplitude",
    name: "Amplitude",
    url: "https://mcp.amplitude.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "expo",
    name: "Expo",
    url: "https://mcp.expo.dev/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "square",
    name: "Square",
    url: "https://mcp.squareup.com/sse",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "paypal",
    name: "PayPal",
    url: "https://mcp.paypal.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "grafana-cloud",
    name: "Grafana Cloud",
    url: "https://mcp.grafana.com/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "statsig",
    name: "Statsig",
    url: "https://api.statsig.com/v1/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "jam",
    name: "Jam",
    url: "https://mcp.jam.dev/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "plain",
    name: "Plain",
    url: "https://mcp.plain.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
];

/** A service with direct events and no MCP server; absent from MCP lists. */
export interface ConnectorServiceOnlyEntry {
  id: ConnectorProviderId;
  name: string;
  connectScope: "environment" | "bot";
  /** Null for a service the Connectors list does not offer. */
  category: string | null;
}

const SERVICE_ONLY_PLACES = {
  discord: { connectScope: "environment", category: "Productivity" },
  telegram: { connectScope: "bot", category: "Productivity" },
  teams: { connectScope: "environment", category: "Productivity" },
  webhook: { connectScope: "bot", category: "Development" },
  // Nobody connects it, and only the bot of an assistant task is offered it.
  traycer: { connectScope: "bot", category: null },
} as const satisfies Partial<
  Record<
    ConnectorProviderId,
    Pick<ConnectorServiceOnlyEntry, "connectScope" | "category">
  >
>;

/**
 * These services haven't approved Traycer for new connections. In particular,
 * PagerDuty's app for Traycer isn't open to other accounts yet.
 */
const CLOSED_TO_TRAYCER: ReadonlySet<string> = new Set([
  "figma",
  "intercom",
  "circleci",
  "dropbox",
  "pagerduty",
]);

/** Whether a service may be offered to somebody who hasn't connected it. */
export function connectorOffered(catalogueId: string): boolean {
  return !CLOSED_TO_TRAYCER.has(catalogueId);
}

export const CONNECTOR_SERVICE_ONLY_CATALOGUE: readonly ConnectorServiceOnlyEntry[] =
  (["discord", "telegram", "teams", "webhook", "traycer"] as const).map(
    (id) => ({
      id,
      name: connectorProviderLabel(id),
      ...SERVICE_ONLY_PLACES[id],
    }),
  );

/** The direct-install provider behind each catalogue id that has one. */
export const CONNECTOR_CATALOGUE_PROVIDERS: Readonly<
  Partial<Record<string, ConnectorProviderId>>
> = {
  slack: "slack",
  github: "github",
  sentry: "sentry",
  linear: "linear",
  gitlab: "gitlab",
  atlassian: "jira",
  pagerduty: "pagerduty",
  discord: "discord",
  telegram: "telegram",
  teams: "teams",
  webhook: "webhook",
  traycer: "traycer",
};

/** An MCP-only catalogue id, or an id no catalogue lists, has no provider. */
export function connectorCatalogueProvider(
  catalogueId: string,
): ConnectorProviderId | null {
  return Object.hasOwn(CONNECTOR_CATALOGUE_PROVIDERS, catalogueId)
    ? (CONNECTOR_CATALOGUE_PROVIDERS[catalogueId] ?? null)
    : null;
}

/** Reverse-maps a direct-install provider (such as `jira`) to its catalogue id (`atlassian`). */
export function connectorCatalogueIdForProvider(
  provider: string,
): string | null {
  for (const [catalogueId, mapped] of Object.entries(
    CONNECTOR_CATALOGUE_PROVIDERS,
  )) {
    if (mapped === provider) return catalogueId;
  }
  return null;
}

/** The display name across both catalogues; an unlisted id has none. */
export function connectorCatalogueName(catalogueId: string): string | null {
  return (
    CONNECTOR_CATALOGUE.find((entry) => entry.id === catalogueId)?.name ??
    CONNECTOR_SERVICE_ONLY_CATALOGUE.find((entry) => entry.id === catalogueId)
      ?.name ??
    null
  );
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256HexUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const sum1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + sum1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const sum0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => (word >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

export interface CanonicalMcpEndpoint {
  readonly canonicalUrl: string;
  readonly hostname: string;
  readonly endpointHash: string;
}

/**
 * Canonicalizes an HTTP(S) MCP server URL for dependency matching: lowercases
 * origin, preserves pathname case, and strips trailing slashes, userinfo,
 * query parameters, and fragments. Query parameters do not distinguish
 * endpoints here so custom URLs configured with query flags still match
 * redacted source observations, while raw paths never need to travel over RPC
 * or persist in storage (`endpointHash` is SHA-256 of `canonicalUrl`).
 */
export function canonicalizeMcpEndpointUrl(
  raw: string | null | undefined,
): CanonicalMcpEndpoint | null {
  if (raw === null || raw === undefined) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname.length === 0 || hostname.length > 255) return null;
  const canonicalUrl = `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/u, "")}`;
  if (canonicalUrl.length > 2_048) return null;
  return {
    canonicalUrl,
    hostname,
    endpointHash: sha256HexUtf8(canonicalUrl),
  };
}

/** Keep the reserved endpoint out of custom connectors, including toolset routes. */
export function isGithubMcpUrl(value: string | null): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
    if (
      decodeURIComponent(url.hostname).toLowerCase().replace(/\.+$/, "") !==
      "api.githubcopilot.com"
    )
      return false;
  } catch {
    return false;
  }
  let path = url.pathname;
  for (let i = 0; i < 4; i++) {
    if (/^\/+mcp(?:\/|$)/i.test(path.replaceAll("\\", "/"))) return true;
    if (!path.includes("%")) return false;
    try {
      path = new URL(url.origin + decodeURIComponent(path)).pathname;
    } catch {
      return true;
    }
  }
  return true;
}

/** Every address at which a connection is the entry's own. */
export function catalogueEntryUrls(
  entry: ConnectorCatalogueEntry,
): readonly string[] {
  return [entry.url, ...(entry.formerUrls ?? [])];
}

/** Matches an HTTP(S) MCP URL to its built-in MCP catalogue entry, if any. */
export function mcpCatalogueEntryForUrl(
  raw: string | null | undefined,
): ConnectorCatalogueEntry | null {
  const target = canonicalizeMcpEndpointUrl(raw);
  if (target === null) return null;
  return (
    CONNECTOR_CATALOGUE.find((entry) =>
      catalogueEntryUrls(entry).some(
        (url) =>
          canonicalizeMcpEndpointUrl(url)?.canonicalUrl === target.canonicalUrl,
      ),
    ) ?? null
  );
}

/** Matches a case-folded id or display name strictly against MCP-capable catalogue entries. */
export function mcpCatalogueEntryForName(
  name: string,
): ConnectorCatalogueEntry | null {
  const folded = name.trim().toLowerCase();
  if (folded.length === 0) return null;
  return (
    CONNECTOR_CATALOGUE.find(
      (entry) =>
        entry.id.toLowerCase() === folded ||
        entry.name.toLowerCase() === folded,
    ) ?? null
  );
}
