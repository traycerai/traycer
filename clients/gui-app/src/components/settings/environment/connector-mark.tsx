import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Bundled URLs of the marks, keyed by their path under the app root. Never
 * inlined, so each file ships byte for byte.
 */
const MARK_URLS = import.meta.glob<string>(
  "/src/assets/connector-marks/*.{svg,png,jpg,ico}",
  { eager: true, query: "?no-inline", import: "default" },
);

/**
 * Each service's own published mark, byte for byte, from
 * `assets/connector-marks/`; sources and checksums are in its NOTICE.md.
 * A pair is the vendor's variant for the light and the dark theme.
 */
const MARKS: Readonly<Record<string, readonly [light: string, dark: string]>> =
  {
    github: ["github-light.svg", "github-dark.svg"],
    gitlab: ["gitlab-light.svg", "gitlab-dark.svg"],
    linear: ["linear-light.svg", "linear-dark.svg"],
    atlassian: ["atlassian-light.svg", "atlassian-dark.svg"],
    notion: ["notion.png", "notion.png"],
    slack: ["slack.svg", "slack.svg"],
    sentry: ["sentry-light.svg", "sentry-dark.svg"],
    datadog: ["datadog-light.svg", "datadog-dark.svg"],
    posthog: ["posthog-light.svg", "posthog-dark.svg"],
    vercel: ["vercel-light.svg", "vercel-dark.svg"],
    cloudflare: ["cloudflare.svg", "cloudflare.svg"],
    supabase: ["supabase.svg", "supabase.svg"],
    neon: ["neon-light.svg", "neon-dark.svg"],
    planetscale: ["planetscale-light.svg", "planetscale-dark.svg"],
    "prisma-postgres": ["prisma-postgres.svg", "prisma-postgres.svg"],
    stripe: ["stripe-light.svg", "stripe-dark.svg"],
    figma: ["figma.svg", "figma.svg"],
    context7: ["context7.png", "context7.png"],
    "hugging-face": ["hugging-face.svg", "hugging-face.svg"],
    canva: ["canva.svg", "canva.svg"],
    asana: ["asana-vertical.jpg", "asana-vertical.jpg"],
    monday: ["monday-light.png", "monday-dark.png"],
    clickup: ["clickup.svg", "clickup.svg"],
    airtable: ["airtable.svg", "airtable.svg"],
    intercom: ["intercom.svg", "intercom.svg"],
    hubspot: ["hubspot-light.svg", "hubspot-dark.svg"],
    box: ["box.png", "box.png"],
    netlify: ["netlify-light.svg", "netlify-dark.svg"],
    circleci: ["circleci.png", "circleci.png"],
    pagerduty: ["pagerduty.svg", "pagerduty.svg"],
    zapier: ["zapier-mcp.svg", "zapier-mcp.svg"],
    honeycomb: ["honeycomb.png", "honeycomb.png"],
    render: ["render-light.svg", "render-dark.svg"],
    webflow: ["webflow-blue.svg", "webflow-white.svg"],
    dropbox: ["dropbox-glyph.svg", "dropbox-glyph.svg"],
    granola: ["granola.svg", "granola.svg"],
    buildkite: ["buildkite.svg", "buildkite.svg"],
    launchdarkly: ["launchdarkly-light.svg", "launchdarkly-dark.svg"],
    mixpanel: ["mixpanel-light.svg", "mixpanel-dark.svg"],
    amplitude: ["amplitude-light.svg", "amplitude-dark.svg"],
    expo: ["expo-light.svg", "expo-dark.png"],
    square: ["square.ico", "square.ico"],
    paypal: ["paypal.png", "paypal.png"],
    "grafana-cloud": ["grafana-cloud.svg", "grafana-cloud.svg"],
    statsig: ["statsig-light.svg", "statsig-dark.svg"],
    jam: ["jam.png", "jam.png"],
    plain: ["plain.svg", "plain.svg"],
    discord: ["discord-light.svg", "discord-dark.svg"],
    teams: ["teams.svg", "teams.svg"],
    telegram: ["telegram.svg", "telegram.svg"],
  };

/** Figma's brand book sets its icon on white or black only. */
const TILE_MARKS = new Set(["figma"]);

/** Wordmarks and lockups fill more of the box than a symbol does. */
const MARK_SIZES: Readonly<Record<string, string>> = {
  figma: "size-10",
  zapier: "size-9",
  monday: "size-9",
  asana: "size-9",
  paypal: "size-9",
  stripe: "size-8",
};

export type ConnectorMarkSubject =
  | { readonly kind: "catalogue"; readonly id: string }
  | { readonly kind: "custom"; readonly url: string | null };

function markUrl(file: string): string {
  const key = `/src/assets/connector-marks/${file}`;
  if (!Object.hasOwn(MARK_URLS, key))
    throw new Error(`Connector mark ${file} is not bundled`);
  return MARK_URLS[key];
}

/** A catalogue or service id's mark in both themes, else the fallback. */
export function ConnectorMarkImage(props: {
  readonly id: string;
  readonly className: string;
  readonly fallback: ReactNode;
}): ReactNode {
  if (!Object.hasOwn(MARKS, props.id)) return props.fallback;
  const [lightFile, darkFile] = MARKS[props.id];
  const light = markUrl(lightFile);
  const dark = markUrl(darkFile);
  const className = cn(props.className, "object-contain");
  return light === dark ? (
    <img alt="" src={light} className={className} />
  ) : (
    <>
      <img alt="" src={light} className={cn(className, "dark:hidden")} />
      <img alt="" src={dark} className={cn(className, "hidden dark:block")} />
    </>
  );
}

/**
 * A custom server shows its site's icon, as Remote MCP servers did: the
 * favicon of its host without an `mcp.` prefix, or its initial.
 */
function faviconUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const host = new URL(url).hostname.replace(/^mcp\./iu, "");
    return host
      ? `https://www.google.com/s2/favicons?sz=32&domain_url=${encodeURIComponent(`https://${host}`)}`
      : null;
  } catch {
    return null;
  }
}

/** A row's mark: the service's own, a custom server's site icon, or its initial. */
export function ConnectorMark(props: {
  readonly name: string;
  readonly subject: ConnectorMarkSubject;
}): ReactNode {
  const initial = props.name.trim().slice(0, 1).toUpperCase();
  const id = props.subject.kind === "catalogue" ? props.subject.id : null;
  let content: ReactNode = initial;
  if (id !== null && Object.hasOwn(MARKS, id)) {
    content = (
      <ConnectorMarkImage
        id={id}
        className={Object.hasOwn(MARK_SIZES, id) ? MARK_SIZES[id] : "size-6"}
        fallback={null}
      />
    );
  } else if (props.subject.kind === "custom") {
    const favicon = faviconUrl(props.subject.url);
    if (favicon !== null)
      content = <SiteIcon key={favicon} src={favicon} initial={initial} />;
  }
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-lg text-ui-sm font-semibold text-muted-foreground",
        id !== null && TILE_MARKS.has(id)
          ? "bg-white dark:bg-black"
          : "bg-foreground/6",
      )}
    >
      {content}
    </span>
  );
}

function SiteIcon(props: {
  readonly src: string;
  readonly initial: string;
}): ReactNode {
  const [failed, setFailed] = useState(false);
  if (failed) return props.initial;
  return (
    <img
      alt=""
      src={props.src}
      loading="lazy"
      referrerPolicy="no-referrer"
      draggable={false}
      className="size-5 object-contain"
      onError={() => setFailed(true)}
    />
  );
}
