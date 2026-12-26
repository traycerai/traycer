const UPDATED_AT = Date.UTC(2026, 9, 24, 9, 30);

function secretRow(id: string, name: string, kind: string) {
  return {
    id,
    name,
    kind,
    protocol: "https",
    hosts: ["api.example.com"],
    currentVersionId: `${id}-v1`,
    updatedAt: UPDATED_AT,
    variables: [],
  };
}

const ROWS = [
  secretRow("row-1", "ANTHROPIC_API_KEY", "provider"),
  secretRow("row-2", "OPENAI_API_KEY", "provider"),
  secretRow("row-3", "STRIPE_KEY", "api_key"),
];

/** One environment's secrets list, as each authn answers `omit=holders,removed`. */
export const ENVIRONMENT_SECRETS_ANSWERS = [
  { server: "a server that trims the list", secrets: { secrets: ROWS } },
  {
    server: "an older server",
    secrets: {
      secrets: ROWS.map((row) => ({
        ...row,
        heldBy: [{ hostId: "host-a", name: "dev-box" }],
      })),
      removed: [
        {
          id: "row-4",
          name: "GEMINI_API_KEY",
          removal: {
            outcome: "cleanup_requested",
            revokedAt: UPDATED_AT,
            destroyedAt: null,
            targets: [],
          },
        },
      ],
    },
  },
];

/** What the providers read makes of either answer. */
export const ENVIRONMENT_PROVIDERS_RESULT = {
  kind: "ok",
  counts: { providerSecretCount: 2, connectedPlanCount: 1 },
};

/** A `fetch` answering the providers read's two requests, the list as given. */
export function environmentProvidersFetch(
  secrets: unknown,
): (input: string | URL | Request) => Promise<Response> {
  return (input) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const body = pathname.endsWith("/harness-connections")
      ? { connections: [{ status: "connected" }, { status: "absent" }] }
      : secrets;
    return Promise.resolve(new Response(JSON.stringify(body)));
  };
}
