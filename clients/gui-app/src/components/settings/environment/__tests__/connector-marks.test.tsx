import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectorMarkBox, ConnectorMarkImage } from "../connector-mark";

/**
 * `id light dark size ground`: the files, the mark's side in a 36 px box, and
 * what it sits on. `tint` is the app's own; a trailing `+` is a hairline in the
 * light theme.
 */
const TABLE = `
github github-light.svg github-dark.svg 24 tint
gitlab gitlab.png gitlab.png 22 tint
linear linear-light.svg linear-dark.svg 22 tint
atlassian atlassian-dark.svg atlassian-dark.svg 22 #1868DB
jira jira.svg jira.svg 20 tint
notion notion.png notion.png 24 tint
slack slack.svg slack.svg 22 tint
sentry sentry-light.svg sentry-dark.svg 24 tint
datadog datadog.png datadog.png 36 tint+
posthog posthog-light.svg posthog-light.svg 26 white+
vercel vercel-light.svg vercel-dark.svg 20 tint
cloudflare cloudflare.svg cloudflare.svg 26 tint
supabase supabase.svg supabase.svg 22 tint
neon neon-light.svg neon-dark.svg 24 tint
planetscale planetscale-light.svg planetscale-dark.svg 22 tint
prisma-postgres prisma-postgres.svg prisma-postgres.svg 22 tint
stripe stripe.svg stripe.svg 36 tint
figma figma.svg figma.svg 36 white-or-black+
context7 context7.png context7.png 38 tint
hugging-face hugging-face.svg hugging-face.svg 26 tint
canva canva.svg canva.svg 30 tint
asana asana.ico asana.ico 24 tint
monday monday.png monday.png 36 tint+
clickup clickup.svg clickup.svg 24 tint
airtable airtable.svg airtable.svg 36 tint+
intercom intercom.svg intercom.svg 38 tint
hubspot hubspot.png hubspot.png 36 tint
box box.png box.png 36 tint
netlify netlify-light.svg netlify-dark.svg 24 tint
circleci circleci.png circleci.png 26 tint
pagerduty pagerduty.svg pagerduty.svg 36 tint
zapier zapier-mcp.svg zapier-mcp.svg 36 tint
honeycomb honeycomb.png honeycomb.png 26 white+
render render-light.svg render-dark.svg 36 tint
webflow webflow.png webflow.png 36 tint
dropbox dropbox-glyph.svg dropbox-glyph.svg 34 tint
granola granola.svg granola.svg 38 tint
buildkite buildkite.svg buildkite.svg 24 tint
launchdarkly launchdarkly-light.svg launchdarkly-dark.svg 24 tint
mixpanel mixpanel.svg mixpanel.svg 24 tint
amplitude amplitude.svg amplitude.svg 28 white+
expo expo-light.svg expo-dark.png 22 tint
square square.png square.png 36 tint
paypal paypal.svg paypal.svg 24 white+
grafana-cloud grafana-cloud.svg grafana-cloud.svg 24 tint
statsig statsig-dark.svg statsig-dark.svg 36 tint
jam jam.png jam.png 38 tint+
plain plain.svg plain.svg 36 tint
discord discord-dark.svg discord-dark.svg 22 #5865F2
teams teams.svg teams.svg 24 tint
telegram telegram.svg telegram.svg 28 tint
`;

/** The classes that paint each ground. */
const GROUNDS: Readonly<Record<string, readonly string[]>> = {
  tint: [],
  white: ["bg-white"],
  "white-or-black": ["bg-white", "dark:bg-black"],
  "#1868DB": ["bg-[#1868DB]"],
  "#5865F2": ["bg-[#5865F2]"],
};

const HAIRLINE = ["outline-1", "outline-border", "dark:outline-none"];

const MARKS = TABLE.trim()
  .split("\n")
  .map((line) => {
    const [id, light, dark, size, ground] = line.split(" ");
    const hairline = ground.endsWith("+");
    return {
      id,
      light,
      dark,
      size: Number(size),
      ground: hairline ? ground.slice(0, -1) : ground,
      hairline,
    };
  });

type Mark = (typeof MARKS)[number];

/** The files drawn, without the folder and the query the bundler adds. */
function drawn(images: readonly HTMLImageElement[]): (string | undefined)[] {
  return images.map((image) =>
    image.getAttribute("src")?.split("?")[0].split("/").at(-1),
  );
}

function filesOf(mark: Mark): string[] {
  return mark.light === mark.dark ? [mark.light] : [mark.light, mark.dark];
}

/** One image for both themes, or one for each. */
function expectThemes(images: readonly HTMLImageElement[], mark: Mark): void {
  expect(drawn(images)).toEqual(filesOf(mark));
  if (mark.light === mark.dark) return;
  expect([...images[0].classList]).toContain("dark:hidden");
  expect([...images[1].classList]).toEqual(
    expect.arrayContaining(["hidden", "dark:block"]),
  );
}

/** The box around a mark: its ground, and how large the mark is in it. */
function expectBox(box: Element, mark: Mark, tinted: boolean): void {
  const classes = [...box.classList];
  const painted = classes.filter(
    (name) => /^(dark:)?bg-/.test(name) || HAIRLINE.includes(name),
  );
  expect(painted.toSorted()).toEqual(
    [
      ...GROUNDS[mark.ground],
      ...(tinted && mark.ground === "tint" ? ["bg-foreground/6"] : []),
      ...(mark.hairline ? HAIRLINE : []),
    ].toSorted(),
  );
  // What is larger than the box is cut at its edge.
  expect(classes).toContain("overflow-hidden");
  const side = box.getAttribute("style")?.match(/--mark-side:\s*([\d.]+)%/);
  expect(Number(side?.[1])).toBeCloseTo((mark.size / 36) * 100, 5);
  for (const image of box.querySelectorAll("img"))
    expect([...image.classList]).toEqual(
      expect.arrayContaining(["size-[var(--mark-side)]", "max-w-none"]),
    );
}

describe.each(MARKS)("the mark of $id", (mark) => {
  it("is drawn in a box from its bundled files", () => {
    const { container } = render(
      <ConnectorMarkBox id={mark.id} className="size-9" fallback="?" />,
    );

    const box = container.firstElementChild;
    if (box === null) throw new Error("nothing was drawn");
    expectThemes([...box.querySelectorAll("img")], mark);
    expectBox(box, mark, true);
    expect(box.textContent).toBe("");
  });

  // A mark with a colour of its own, or one that fills its box, needs a box.
  const boxed = mark.ground !== "tint" || mark.size >= 36;

  it(`is ${boxed ? "a small rounded box" : "a plain image"} where none is drawn around it`, () => {
    const { container } = render(
      <ConnectorMarkImage id={mark.id} className="size-6" fallback="?" />,
    );

    const images = [...container.querySelectorAll("img")];
    expectThemes(images, mark);
    if (!boxed) {
      expect(images).toEqual([...container.children]);
      for (const image of images)
        expect([...image.classList]).toContain("size-6");
      return;
    }
    const [box, ...others] = container.children;
    expect(others).toEqual([]);
    expect([...box.classList]).toEqual(
      expect.arrayContaining(["shrink-0", "size-6", "rounded-[22%]"]),
    );
    expectBox(box, mark, false);
  });
});

describe("the mark of webhook", () => {
  it("draws the webhook icon in a box and where no box surrounds it", () => {
    const boxed = render(
      <ConnectorMarkBox id="webhook" className="size-9" fallback="?" />,
    );
    const box = boxed.container.firstElementChild;
    if (box === null) throw new Error("nothing was drawn");
    expect([...box.classList]).toContain("bg-foreground/6");
    expect(box.querySelector("svg")).not.toBeNull();
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toBe("");

    const bare = render(
      <ConnectorMarkImage id="webhook" className="size-6" fallback="?" />,
    );
    const icon = bare.container.firstElementChild;
    expect(icon?.tagName.toLowerCase()).toBe("svg");
    expect([...(icon?.classList ?? [])]).toContain("size-6");
    expect(bare.container.textContent).toBe("");
  });
});

describe("the bundled mark files", () => {
  const folder = resolve(__dirname, "../../../../assets/connector-marks");
  const files = readdirSync(folder)
    .filter((name) => name !== "NOTICE.md")
    .toSorted();

  it("are each drawn for some id", () => {
    const used = new Set(MARKS.flatMap(filesOf));

    expect(files).toEqual([...used].toSorted());
  });

  it("each have their checksum in NOTICE.md", () => {
    const listed = [
      ...readFileSync(resolve(folder, "NOTICE.md"), "utf8").matchAll(
        /\| ([\w.-]+\.(?:svg|png|ico)) +\| `([0-9a-f]{64})`/g,
      ),
    ]
      .map(([, name, sum]) => `${name} ${sum}`)
      .toSorted();

    expect(listed).toEqual(
      files.map(
        (name) =>
          `${name} ${createHash("sha256")
            .update(readFileSync(resolve(folder, name)))
            .digest("hex")}`,
      ),
    );
  });
});
