/**
 * The client compatibility epoch from which {@link RELEASED_FLOOR_METHOD_NAMES}
 * is the floor. A peer below it advertised a floor this list no longer
 * matches, so the two cannot complete a full handshake: a host built from
 * this tree admits such a client to `host.status` only
 * (`status-only-floor.ts`), and the compat gate checks a released baseline
 * below it against that surface alone.
 *
 * It moves only when this list breaks again. Epoch 4 dropped the
 * terminal-agent methods, which every epoch-2 and epoch-3 build carries.
 * Epoch 5 shrank the floor to `host.status`: every other unary method rides
 * the optional channel with a declared degrade, so a peer that lacks one
 * fails that call rather than the handshake.
 * The internal release preflight refuses a host whose `minimumEpoch` is below
 * this value, so a host that serves this floor never fully admits a client
 * whose floor differs.
 */
export const RELEASED_FLOOR_MINIMUM_EPOCH = 5;

// The /rpc method-name set that defines the floor channel for clients at or
// above RELEASED_FLOOR_MINIMUM_EPOCH. Keep this production list
// element-for-element identical to the guarded __tests__ fixture;
// released-floor.test.ts pins the two together.
export const RELEASED_FLOOR_METHOD_NAMES: readonly string[] = ["host.status"];
