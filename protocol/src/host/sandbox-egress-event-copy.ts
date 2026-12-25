import {
  sandboxEgressRefusalCopyFor,
  type SandboxEgressRefusalSubject,
} from "@traycer/protocol/host/sandbox-egress-refusal-copy";

/**
 * The words for a sandbox's network events and route states, for the sandbox
 * card. A code with its own row in the refusal table keeps that sentence.
 * Every other code the host or the egress gateway reports has one of a few
 * kinds, because a person can act on the kind and not on the code.
 *
 * A kind's line is true of the whole kind. The host announces an unlisted
 * destination before it connects, and an SSH login can succeed after the
 * agent declined to sign, so neither line says how the connection ended.
 *
 * The transcript does not read this file. It looks up any error code a turn
 * ends with, and a word such as `draining` there is not always about a
 * sandbox's network.
 */
export interface SandboxEgressEventCopy {
  readonly headline: string;
  readonly description: string;
  /** False when the connection was let through, so nothing went wrong. */
  readonly failed: boolean;
}

interface EventKind {
  readonly headline: string;
  readonly describe: (destination: string) => string;
  readonly failed: boolean;
  readonly codes: readonly string[];
}

const TEMPORARY_FAULT: EventKind = {
  headline: "Temporary problem",
  describe: (destination) =>
    `A connection to ${destination} did not go through. Retry shortly.`,
  failed: true,
  codes: [
    "agent_answer_oversized",
    "broker_unavailable",
    "cancel_handle_unknown",
    "connector_capacity",
    "credential_revoked",
    "draining",
    "gateway_unreachable",
    "kill_handle_unknown",
    "quota_grant_sessions",
    "quota_route_sessions",
    "quota_sandbox_sessions",
    "relay_unanswered",
    "route_unknown",
    "ssh_flow_closed",
    "ssh_prologue_timeout",
    "ssh_sign_rate_exceeded",
    "stale_generation",
    "tls_hello_timeout",
    "worker_not_ready",
  ],
};

const EVENT_KINDS: readonly EventKind[] = [
  {
    headline: "Blocked by your network policy",
    describe: (destination) => `A connection to ${destination} was refused.`,
    failed: true,
    codes: ["egress_denied"],
  },
  {
    headline: "Not on your allowed list",
    describe: (destination) => `A connection to ${destination} was allowed.`,
    failed: false,
    codes: ["egress_unlisted"],
  },
  {
    headline: "Key not filled in",
    describe: (destination) =>
      `A connection to ${destination} went out without your saved key.`,
    failed: false,
    codes: ["key_not_filled_in"],
  },
  {
    headline: "Secret could not be used",
    describe: (destination) =>
      `A connection to ${destination} could not use its secret.`,
    failed: true,
    codes: [
      "auth_source_mismatch",
      "client_certificate_unavailable",
      "database_consent_missing",
      "database_not_in_grant",
      "endpoint_not_enrolled",
      "facade_token_unavailable",
      "foreign_credential",
      "signing_clock_skew",
      "signing_operation_excluded",
      "signing_operation_unknown",
      "signing_scope_not_granted",
      "ssh_bind_missing",
      "ssh_flow_grant_mismatch",
      "ssh_flow_unknown",
      "ssh_host_key_mismatch",
      "ssh_key_not_granted",
      "ssh_login_not_granted",
      "token_virtualisation_failed",
      "upstream_login_unavailable",
    ],
  },
  {
    headline: "Destination not allowed",
    describe: (destination) => `A connection to ${destination} was refused.`,
    failed: true,
    codes: [
      "connector_resolve_mismatch",
      "control_tls_unverified",
      "destination_not_allowed",
      "destination_not_public",
      "destination_unknown",
      "host_mismatch",
    ],
  },
  {
    headline: "Connection not supported",
    describe: (destination) =>
      `A connection to ${destination} was refused because it used something sandboxes do not support.`,
    failed: true,
    codes: [
      "alpn_required",
      "auth_mechanism_unsupported",
      "auth_plugin_unsupported",
      "auth_switch_refused",
      "body_encoding_unsupported",
      "body_too_large",
      "channel_binding_unavailable",
      "client_certificate_requested",
      "connector_version_unsupported",
      "datagram_backhaul_version_unsupported",
      "engine_revision_unsupported",
      "extended_connect_unsupported",
      "h2c_upgrade_unsupported",
      "h3_route_not_admitted",
      "not_http",
      "pipeline_hold_exceeded",
      "protocol_mismatch",
      "quic_migration_refused",
      "reauth_refused",
      "replication_not_brokered",
      "shared_key_version_unsupported",
      "signing_body_too_large",
      "signing_canonicalisation_divergent",
      "signing_chunk_oversized",
      "ssh_agent_forwarding_refused",
      "ssh_client_unsupported",
      "ssh_hostkey_algorithm_unsupported",
      "ssh_kex_unsupported",
      "ssh_method_unsupported",
      "ssh_prologue_oversized",
      "ssh_service_unsupported",
      "ssh_signature_algorithm_unsupported",
      "ssh_userauth_malformed",
      "tls_hello_malformed",
      "tls_hello_not_tls",
      "tls_hello_too_many_records",
      "tls_required",
      "tls_required_by_route",
      "ws_frame_boundary_invalid",
      "ws_subprotocol_unsupported",
    ],
  },
  {
    headline: "Destination did not answer",
    describe: (destination) =>
      `A connection to ${destination} could not be made.`,
    failed: true,
    codes: [
      "destination_unreachable",
      "upstream_certificate_unverified",
      "upstream_unreachable",
    ],
  },
  TEMPORARY_FAULT,
];

const KIND_BY_CODE: ReadonlyMap<string, EventKind> = new Map(
  EVENT_KINDS.flatMap((kind) =>
    kind.codes.map((code): [string, EventKind] => [code, kind]),
  ),
);

/**
 * What a host reports when the gateway's answer named no code. Only a status
 * that a retry can clear has a kind.
 */
const RETRYABLE_STATUS_CODE = /^http_(?:408|429|500|502|503|504)$/;

/**
 * The copy for `code`, or `null` for one this build does not know, such as a
 * newer host's. The caller then claims nothing about what happened.
 */
export function sandboxEgressEventCopyFor(
  code: string,
  subject: SandboxEgressRefusalSubject,
): SandboxEgressEventCopy | null {
  const own = sandboxEgressRefusalCopyFor(code, subject);
  if (own !== null) {
    return {
      headline: own.headline,
      description: own.description,
      failed: true,
    };
  }
  const kind = RETRYABLE_STATUS_CODE.test(code)
    ? TEMPORARY_FAULT
    : KIND_BY_CODE.get(code);
  if (kind === undefined) return null;
  return {
    headline: kind.headline,
    description: kind.describe(subject.host ?? "a destination"),
    failed: kind.failed,
  };
}
