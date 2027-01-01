# Persistence compatibility policy

The persistence registry is the authority for Traycer's versioned on-disk and
Yjs record contracts. Its schema versions are independent of both npm package
versions and RPC method versions.

## Epic contract

The registered `epic` schema is one persistence contract. Its compatibility
surface includes:

- every top-level epic field;
- chats and every nested chat/message shape;
- artifacts and deleted-artifact records; and
- TUI agents and their provider-specific state.

Production code can read and write those Yjs subtrees independently, but that
runtime access pattern does not make them separate versioned contracts. A
change anywhere under the registered epic schema is a persistence change.

### Epic 3 to 4: HTML, canvas and file artifacts

Epic 4.0 adds three artifact and tombstone variants, plus layout metadata on
live entries. The new union members need a major because 3.0 readers reject
unknown kinds. The 3-to-4 arm parses the existing record; the 4-to-3 arm refuses
kinds 3.0 cannot represent with `DOWNGRADE_UNSUPPORTED`. The direct 4-to-2 arm
also checks that older line's harness vocabulary. No data moves between maps.

### Epic 4 to 5: the cancelled status

Epic 5.0 takes `ticket-status` 2.0, whose fourth value, cancelled (3), a 4.0
reader rejects. It reaches a ticket's and a story's own status, the status slot
of every tombstone, and the revision scalars a markdown head carries, so every
markdown row is frozen for 4.0, not only tickets and stories
(`...PreCancelled`). The 4-to-5 arm parses the existing record. The arms to 4,
3 and 2 refuse a record that holds a 3 in a field the older contract has, with
`DOWNGRADE_UNSUPPORTED`; `ticket-status` 2.0 to 1.0 maps 3 to 2. No data moves
between maps. No build stamps an epic's major into its document, and no runtime
runs these arms.

## Same-major changes

Rich-artifact tombstones carry `deletionUnderstood`, defaulting to `false`
for legacy input. The shared tombstone constructor writes `true` for HTML,
canvas and file deletes. A 1.5.1 subtree delete can commit an unacknowledged
tombstone before throwing; the tip host uses its local projection receipt to
recover that artifact's original identity. The default must never manufacture
an acknowledgement. The field is required in the typed domain, accepts absent
persisted input, and is omitted from state-stream projections. Pre-HTML epic
records and chat-sync reader floors are unchanged.

Readers treat newer records in the same persistence major as compatible. A
same-major change must therefore preserve both directions needed during a
rolling upgrade: the new reader accepts existing records, and shipped readers
accept records written by the new writer.

A new object key can generally remain in the same major only when its input
schema accepts absence, normally through `.default(...)` or `.optional()`. An
old Zod object reader strips the unknown key, while the new reader can still
open records that predate it. Review the writer and downgrade behavior as well;
schema additivity alone does not prove the feature is operationally compatible.
`nullable()` by itself is not sufficient because it accepts `null`, not a
missing key.

The following changes are breaking unless an explicit compatibility mechanism
proves otherwise:

- removing or renaming a field;
- changing a field's type or narrowing its accepted values;
- adding a field whose input schema does not accept absence;
- adding or removing an enum value or discriminated-union variant;
- changing defaults, transforms, or codecs so old and new readers disagree on
  the persisted meaning; or
- moving data between subtrees in a way that makes either representation
  unreadable.

A breaking change requires a new registered persistence major and an explicit
migration/downgrade strategy. Regenerating a fixture is not a substitute for
versioning the contract.

### Logged exception: the `auto` permission mode stays same-major on V300

Adding `auto` to `permissionModeSchema` grows an enum inside the epic record,
which the list above classifies as breaking. It ships same-major anyway. The
argument, recorded here because the next enum growth will want to cite it and
should have to meet the same bar:

**The `chats` map is a draining residue plane, not the live one.** Since the
chat-plane pivot, a GUI chat's authoritative settings live in the chat registry
row (`chat.db`) and its published copy in the chat-sync records; the epic
Y.Doc's `chats` entries are what the eviction sweep is draining, plus the doc
arm that still serves entries written by hosts predating the registry
(`traycer-host/src/domain/chat/chat-registry/AGENTS.md`). A reader that would
choke on `auto` is a reader of that plane.

**A doc entry cannot acquire `auto` retroactively.** Every entry the doc arm
still serves was written by a host that predates auto mode, so its
`permissionMode` is one of the three original values. The only way `auto`
reaches the map is a host that already understands it writing there.

**That last sentence is an obligation, not an observation.** It holds only
while the host does not write auto-mode settings back into `epic.chats`, and
nothing in the protocol enforces it — this file is where the requirement is
recorded, and the host work that introduces the mode owns it. If that ever
stops being true, the fallback is the Reasonix shape: a new persistence major
with a `DOWNGRADE_UNSUPPORTED` arm in `registry.ts`.

Note what is NOT being claimed. This is not "an enum value is additive"; it is
"this particular subtree has no reader that can meet the new value". The
chat-sync records, whose readers genuinely are shipped elsewhere, got the other
treatment entirely — `permissionMode` is reopened to a checked string there
(§5's reasoning, applied to a non-harness leaf). Read §5's caveat with it: the
reopening landed at chat-sync 1.5 and the readers in the field are on 1.3, so it
covers the modes after `auto`, not `auto` itself.

### Logged removal: the unreleased page stamp

`tool_call.page` existed in the shared epic chats leaf between the files-plane
change (#6233) and its removal here. No release carried it: host-v1.5.1 cut
epic 3.0 before that change, and epic 4.0 is uncut. The generated fixture removes
only that property and its required-key entry; no released record changes.

### Logged removal: a ticket's and a story's assignee

The contracts no release carries have no assignee: epic 5.0 (the rows and the
deleted rows), the scalars of a markdown revision and of the head that names it,
`epic.state.subscribe` from 1.7, and the confirmed and local references of
`epic.index.subscribe`, which carry that head.

- **A stored row can still hold one.** A reader drops it. What stores a row it
  has read has to take the name from the stored row, or the name is lost.
- **The revision format stays 1.** A revision's id is the hash of its bytes, so
  a stored one keeps the field for good. The canonical check runs on the bytes
  as they are, and only then is the name dropped
  (`markdownRevisionScalarsFromStoredSchema` reads scalars that lie outside a
  revision). That schema accepts the field, so the `storage` surface lists it as
  optional in a head. A new revision that names an assignee is refused.
- **Older rows are unchanged.** A ticket and a story of epic 2.0, 3.0 and 4.0
  and of stream minors through 1.6 require the field in the row. Epic 4.0 and
  stream 1.6 also require it in the scalars of a ticket's or a story's markdown
  head; the older ones carry no markdown head. The arms down from 5.0 give a row
  an empty assignee, and the arm to 4.0 a head too. The revision that the head
  names keeps its bytes and its id.

### Logged change: the delivery stamp's offline hint

`tool_call.agentMessageDelivery` gained `targetHostOffline` (traycer#2421), a
boolean defaulted `false`, in the epic chats leaf, chat-sync 1.7 and
`chat.subscribe@1.29`. No stable release carries the stamp: host-v1.5.1 ships
chat-sync 1.6 and a `chat.subscribe` line below 1.29. A stamp written before
the key parses as `false`, and a reader built before it strips the key and
renders the card it already did. The state enum keeps all four members:
current hosts never write `delivered`, but staging hosts built before
traycer#2421 did, and trimming the member would make every current reader
reject their frames. The fixtures and the 1.29–1.32 frame digests move with
it; every released line reproduces its value.

### Logged change: compaction not applied

`compaction.notApplied` distinguishes an unsuccessful attempt that did not apply
from an execution failure. It is optional on `compaction.errored` runtime events
and defaults to `false` on the live persisted block. Missing input remains a
failure; no reader infers the flag from an error message, and old rows are not
rewritten. Started and completed events reset the live flag to `false`.

The flag opens `chat.subscribe` 1.37 and chat-sync 1.11. The selected main's
1.36 is the OpenCode client-line capability marker and aliases 1.35's frames;
both retain their unchanged contracts. Every older stream through 1.36 binds
the pre-notApplied event and block leaves through its complete message,
snapshot-tail and range paths, retaining that minor's settings, queue,
accumulated-change vocabulary and other capability semantics.

Both persistence contracts were considered. Registered epic 4.0 still reaches
the pre-HTML message/block chain, whose compaction leaf stays frozen without
this key; its generated storage and domain surfaces must remain identical.
Chat-sync's live interpreted block gains the defaulted boolean, and both
chat-head and chat-shard move together to 1.11. Neither a new major nor a new
minimum-reader floor is needed: old input is accepted, while an older reader
still interprets the errored status conservatively as failed.

Preservation comes from the message/block's raw envelope, not the old reader's
interpreted value. The canonical writer re-emits that raw subtree, so an older
reader can lack the flag in its view while retaining it for publication and a
later live read. Byte identity applies to already canonical input. Current
cloud/doc fork paths likewise carry raw message bodies into target-store seed
ops; streaming-boundary finalization overlays changed fields instead of
rebuilding a block from its known fields. A historical fork that rebuilt a
block may already have lost the key in that copy, and this change does not
repair that copy or change an older published renderer's label.

### Logged change: rich tombstones keep their content pointer

HTML, canvas and file tombstones gain optional `layout` and `relativePath`,
and the live entry's content pointer: `head` on an HTML or canvas tombstone,
`object` on a file tombstone, each object with its upload status at the
delete. The shared tombstone constructor copies them, so every delete path
that uses it writes them; a value its own schema refuses is left out. All
four keys accept absence: a tombstone written before them, by an older host
or GUI, by file sync's slim fallback for unparseable metadata, or from a
malformed pointer still parses and names no bytes, so it cannot be restored.
A reader built before the keys strips them and parses the tombstone. No code
rewrites a tombstone within the major; a future epic major must carry the
keys through its migration arm. The projected `epic.state.subscribe` stream
omits all four. The legacy replica stream (`epic.subscribe@1`) sends the
root document as binary, so it carries them, as it already carries every
live entry's `head` and `object` to the same members; its snapshot grows by
each rich tombstone's manifest. Pre-HTML records are unchanged.

### Logged change: provider dispatch provenance

Chat-sync 1.14 and `chat.subscribe` 1.44 add optional `providerSelection` to a
durable chat event. Existing records omit it and still parse. An older
chat-sync reader keeps the complete event in its raw envelope even though its
interpreted event lacks the key, so publication preserves the provenance. Both
head and shard move together; no reader floor changes. Older stream subscribers
receive the frozen event without the key through the negotiated-minor projection.

### Logged change: a Codex goal on a resume trigger

`chat.subscribe` 1.67 adds optional `codexGoal: { objective }` to an
`autonomous_resume` block's trigger, naming the Codex goal whose continuation
the turn is. It is optional, not defaulted, so every stored record decodes as
before: no row digest moves and the fold-state stamp stays. The chat-sync shard
surface carries the key; an older reader strips it on parse. Lines 1.44 through
1.66 bind `autonomousResumeBlockSchemaPreCodexGoal` and never see it. The epic
record is unchanged.

### Logged change: cloud chat metadata states kind and history

`epic.listCloudChats` 1.3 and `epic.resolveCloudChatHead` 1.3 add optional
`chatKind`, `threadOf` and `oldHistory` to a cloud chat summary, copied from the
cloud row the owning host wrote them to. No record changes: the host reads them
from the server's row and stores nothing. A caller reads their absence as "not
stated", never as a kind or history value. `epic.listCloudChats` starts at 1.3:
every peer that passes the compatibility epoch speaks it. On
`epic.resolveCloudChatHead`, a 1.2 peer sends none of these keys and the 1.2
summary is unchanged.

`epic.listCloudChats` 1.4 adds optional `firstMessageAt` and
`anchorMessageId` to a cloud chat summary, copied from the cloud row as the
owning host stated them on the chat's record row (`epic.listChatRecords` 1.14,
`host.chatRecords.subscribe` 1.13). `firstMessageAt` is `null` when nothing was
ever sent in the chat; `anchorMessageId` is `null` when the chat was not started
from a message. A 1.3 peer's rows upgrade with both keys absent, which a caller
reads as not known: written, and possibly anchored.

### Logged change: a chat's own sharing choice beside its effective one

On a personal task, a private bot makes its threads and workers private, and a
private thread its workers. The cloud row keeps each chat's own choice
(`ownVisibility`) apart from the effective `visibility` every reader enforces.
No record changes: the host passes the server's values through and stores
nothing.

`epic.listCloudChats` 1.6 adds optional `ownVisibility` to a cloud chat summary
and optional `sharingDefault` (the viewer's own default for the task) beside
the rows, each present only from a server that cascades privacy on the task,
so their presence is the sign that it does. A 1.5 peer's answer upgrades with
both absent, which a caller never reads as a choice. `epic.setCloudChatVisibility`
1.2 answers the flipped chat in the 1.6 list row's shape and adds optional
`changedChats`, every chat whose effective visibility the flip moved, the
target included when it moved. A 1.1 peer's schema strips both; a 1.1 host's
answer upgrades with `changedChats` absent. A share refused because the chat's
bot or thread is private answers the new `CHAT_PARENT_PRIVATE` error code
(409), which an older peer narrows to `RPC_ERROR` with the status kept. Both
methods stay optional capabilities that degrade `unsupported`.

### Logged change: a cloud chat row states the chat's public id

`epic.listCloudChats` 1.7 and `environment.chats.subscribe` 1.2 add `publicId`
to a cloud chat row, with the meaning it has on `epic.listChatRecords` since
1.8: `null` when the chat's public id is its storage id or it has none yet,
never the storage id itself. The key is required and nullable at these minors. A
1.6 list peer's rows upgrade to `null`; a 1.1 stream's frames carry no key, which
a caller reads as `null`. An older peer's schema strips the key. No record
changes: the host and the pool read the id from the cloud row and store nothing.

### Logged change: a chat's history fact says where the chat stood before

`oldHistory` on a chat's list row and cloud summary takes two optional keys on
`new`, `unfolded` and `folded`: `parentBefore`, the parent the chat had before
its place first changed (`null` for none), and `madeNew`, `true` when the chat
was `new` at that moment. No released host states the fact, so the lines that
carry it grow in place and no minor opens: `epic.listChatRecords` from 1.10,
`host.chatRecords.subscribe` from 1.9, `epic.listCloudChats` from 1.3,
`epic.resolveCloudChatHead` 1.3 and `epic.setCloudChatVisibility` 1.2. A reader
that predates the keys drops them. A caller reads an absent `parentBefore`, from
an older host too, as today's place, never as `null`. `chat.subscribe`'s live
fact does not carry them, and no record changes.

### Logged change: a steer with other settings ends the turn

`chat.subscribe` 1.65 is 1.64's schema plus one optional key on the active
turn (snapshot and `turnStateChanged`): `midTurnSettings`
(`{ model, reasoningEffort }`), the settings the turn's harness switches to
inside a running turn. The host strips it for every line below 1.65. From
1.65, an `after_safe_point` send whose settings (model, reasoning effort,
service tier, profile or harness) differ from the running turn's ends that turn
at its next step gap instead of running next, and runs as the follow-up under
its own settings; a send that differs only in settings `midTurnSettings` names
instead folds into the running turn and switches it (if the provider refuses
the switch, the turn ends at its next step gap as above). A send that switches
folders still runs next. The host decides from the sending subscriber's line
(`CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR`): a client below 1.65 may have
told the person the message runs after the current turn, so for it such a send
still runs next.

## Frozen epic-schema guard

`epic-schema-surface-compat.test.ts` resolves the latest epic schema through the
public persistence registry and compares both of its JSON-Schema IO surfaces:

- `storage` (`io: "input"`) describes accepted persisted input; and
- `domain` (default/output mode) describes the parsed value exposed to
  consumers.

The guard intentionally fails on **all** drift, including a compatible additive
change. This forces the schema diff and compatibility reasoning into review.
After classifying an approved same-major change—or after completing the
required version and migration work for a breaking change—regenerate the
fixture from the repository root:

```sh
bun run protocol/scripts/snapshot-epic-schema-surface.ts > \
  protocol/src/persistence/epic/__tests__/__fixtures__/epic-schema-surface.ts
```

Never edit the generated fixture by hand. Commit its diff with the schema
change so reviewers can see the complete persistence-contract change.

## Chat-sync contract

Logged removal: `tool_call.page` existed on chat-sync 1.7 and 1.8 in the
source tree and was removed before any release shipped it. The MCP App stamp
remains; released records through 1.6 are unchanged.

A published chat is two registered records: `chat-head`, the small mutable
pointer stored as opaque JSON on the chat's cloud row, and `chat-shard`, one
immutable, content-addressed part of the transcript that the head names by
`(sha256, byteLength)`. Neither is a Yjs shape: the owning host serializes them
and readers on other release cadences — cloud renderers, clone targets, the
backfill job — fetch and assemble them.

That reader population is the difference from the epic record. An epic reader is
the host that wrote the doc; a chat-sync reader is shipped code that cannot be
redeployed alongside the writer, and a clone target does not just read a chat —
it re-publishes one. Anything a reader drops on the way through is destroyed,
not merely ignored. Worse than in a single-object layout: shards are addressed
by the hash of their canonical bytes, so a reader that loses one key does not
just publish a lossy chat, it mints a new address for a cohort that never
changed and re-uploads it.

Six mechanisms follow from that, and one ritual keeps them coupled.

### 1. Presentation core vs opaque host-private

The head is partitioned:

- `core` is what readers interpret (identity, metadata, run settings,
  lifecycle). It evolves at reader speed under the same-major rules above.
- `hostPrivate` is opaque to the protocol — a `revision` plus a validated-JSON
  bag. Session-chain and pending-wake state live here. Every reader preserves it
  verbatim and none interprets it, so the host evolves it freely with no record
  minor, no fixture regeneration, and no reader-compatibility argument.

The transcript is in neither: messages ride `chat-shard` parts, and events ride
the head's own section until they graduate (§6).

**Promotion is a one-way door.** A field may move `hostPrivate` → `core` with a
record minor bump. It may never move back: once shipped readers interpret a
field, removing it from `core` is a breaking change no matter where the bytes
end up. Adding a field straight to `core` is the same commitment — prefer
`hostPrivate` until a reader actually needs the field.

### 2. Semantic unknown-variant passthrough

Message `role`, content-block `type` and chat-event `type` are carried through a
passthrough codec (`chat-sync/passthrough.ts`) rather than a bare discriminated
union or enum. A reader that meets an unlisted variant surfaces it as
`value: null` and keeps the complete subtree in `raw`; the canonical encoder
re-emits `raw`, so the subtree survives a read/write cycle with its meaning
intact.

That is what reclassifies **adding** a content-block type, message role or
chat-event type from breaking to a **minor** for these records — the exception
to the "adding a discriminated-union variant / enum value is breaking" rule
above. Removing or renaming one is still breaking. So is a change anywhere else:
a new variant inside a nested union (a `userMessagePayload.kind`, a
`toolInputDetail.kind`) is not covered by the passthrough and follows the
ordinary rules. So is a new `chat-shard` `section` — that enum is closed.

Passthrough is for vocabulary a reader lacks, not a blanket swallow of
corruption: a **known** variant that fails to parse still rejects the record.

Losslessness here is **semantic**, not byte-for-byte. `canonicalizeJsonValue`
normalizes object key order so the same state always encodes to the same bytes
(the content address depends on it), and it rebuilds onto a null-prototype
object with `Object.defineProperty`, so an own `__proto__` — a legal JSON key
that `JSON.parse` really does produce — survives instead of being swallowed by
the prototype setter. For the same reason the JSON schemas in `chat-sync/json.ts`
are predicate checks over `z.any()` rather than `z.record(...)`/`z.json()`:
those rebuild an object from its entries and drop the key before a reader ever
sees it. Values are otherwise preserved exactly.

Canonical form is the schema-**normalized** encoding, not a byte echo of the
input: a field carrying `.default(...)` materializes on the way through, so
`encode(decode(x))` can differ from `canonical(x)` for an input that omitted one
(`minReaderVersion` and the run settings are the live examples). What holds is
**idempotence** — `encode(decode(·))` is a fixed point after one pass — which is
what keeps every part's `sha256`, and the head digest the lineage chain is built
from, stable across read/write cycles. Passthrough subtrees and residual bags
are exempt from normalization entirely and re-emit verbatim.

### 3. Residual capture: unmodeled FIELDS survive too

The passthrough covers new _variants_. Residual capture (`chat-sync/residual.ts`)
covers new _fields_: every modeled object in both records — the head, the shard,
`core`, `lifecycle`, the run settings, the `hostPrivate` envelope — splits its
unmodeled own keys into one typed `residual` bag, and the encoders merge them
back.

The consequence is the one that matters: **a v1.0 reader re-publishing a v1.1
chat is mechanically lossless**, so an unchanged cohort keeps its content
address. Preservation is not a discipline a future author has to remember.

`residual` is a named field, not an index signature, so consumers keep precise
types and nobody confuses the bag with modeled state. The name is **reserved**
at every captured level: a future modeled field must not be called `residual`.

The captured levels are enumerated by `CAPTURED_RESIDUAL_LEVELS`
(`chat-sync/captured-levels.ts`), each with a stable id and a path.
`withResidualCapture` registers every level it builds, and
`chat-sync-captured-levels.test.ts` fails if the registry and the manifest
disagree — or if a level's declared keys change without the frozen table moving.
**Adding a captured level therefore requires a manifest entry**, and the guard,
not a reviewer, is what enforces it. An id may **never** be reused with changed
semantics: consumers key behaviour off it (a clone importer blanks
`hostPrivate` and carries the rest), so a restructure gets a NEW id.

Capture runs as a `z.preprocess` ahead of each object schema, on the untouched
input, because Zod's object parser rebuilds its output and would drop an own
`__proto__` before capture could see it — a `.catchall` would have been subtly
lossy. (A codec cannot be used here either: re-validating the domain side would
feed already-decoded messages back through the message codec's persisted schema.
A `.transform` is unrepresentable in output mode.)

**A capturing schema cannot describe its own wire form.** `z.toJSONSchema`
reports a preprocess's INNER schema in both IO modes, and that inner schema is
the post-capture _domain_ shape: it requires `residual`, a key no writer ever
emits, and — because a preprocess accepts `unknown` — marks every captured child
field optional. Freezing it as the storage surface would assert the opposite of
the truth in both directions. So the wire form is projected explicitly by
`storageProjection`, from the same shape maps with nested captured levels
substituted, and that is what the frozen `storage` surfaces are generated from.
The guard backs it with semantic assertions — a real wire record must satisfy the
projection, a truncated one must not, and `residual` must never appear — because
a frozen surface can be frozen and wrong.

### 4. Version gating: the major is the boundary

`gateChatHeadVersion` runs on the HEAD, which a reader already holds after one
row read, before any part is fetched. Its rule:

- **reject on a major mismatch**, in either direction;
- **admit every same-major publication, whatever its minor** — unless the head
  carries a `minReaderVersion` the reader is below.

Admitting newer same-major minors is the whole point of the passthrough. A
strict-minor gate would have made it dead code: the minor bump that introduces a
new content-block type is exactly the one an older renderer would bounce at the
row, never reaching the tolerant codec, so the chat would fail in the one case it
was designed to survive.

Gating on the head rather than per part is what makes "no egress on a refused
chat" structural — the fetch port is a callback the assembler invokes, so on a
refusal there is no call to forget to skip. It is worth more here than it was for
a single-object layout: a refused chat would otherwise have cost every shard's
egress.

`minReaderVersion` (nullable, defaulted) is the escape hatch, and `null` is the
normal case — including for every ordinary field and variant addition, which §2
and §3 make lossless without it. Preservation is never a reason to set it.

Set it only when an older reader cannot safely **interpret** the state: when
correct behavior depends on understanding the change, not merely on carrying it.
A field whose absence in an old reader's rendering is just a gap needs nothing; a
change that would make an old reader act on a chat _wrongly_ — a redefined
meaning for an existing field, a new field that invalidates one it does
understand — is what the minimum is for. Setting it is a deliberate act and the
ritual below asks for the justification in the change description.

A non-null minimum is schema-checked for coherence: it must share the head's
major and must not exceed the head's own version. A minimum on another major
would name a chat no build could ever open, and a minimum ahead of the payload
contradicts the rule that the incompatible change is itself what cuts the
record's minor.

**Two payload schemas per record, deliberately.** The registered schemas pin
`schemaVersion` to this contract's exact literal — that is the writer contract
and the self-identification a detached repair candidate is trusted on. Reading
with them would have made the gate's own policy unreachable: a genuine 1.1
payload clears the gate, downloads, and is then rejected at parse, so the
passthrough never fires in the field. So `chatHeadReaderSchema` /
`chatShardReaderSchema` widen ACCEPTANCE to "same major, any minor" and nothing
else. Consumers that download and materialize a chat parse with those; writers,
and anything proving a payload is exactly this contract's version, keep the
registered ones. The encoders still stamp the MAJOR from the constant — no
payload can claim a different contract line — but carry the minor they read.

A fetched shard is cross-checked against the head that named it (`chatId`,
`section` and `schemaVersion` must agree) after hash verification and before
assembly. Content addressing proves the bytes are the ones the head named; the
cross-check proves they MEAN what the head assumed.

### 5. Harness ids are open strings

Every closed harness-id enum reachable from the presentation core is reopened to
a plain non-empty string in `chat-sync/open-harness.ts`. **Readers must render an
unrecognized harness id as a generic label** — never assume a known provider, and
never treat it as a failure.

The enum is right in the epic tree, whose reader is the host that wrote the doc.
It is wrong here. The harness roster grows most releases, and a closed enum turns
"this chat runs on a harness you have not heard of" into a hard reject of the
whole shard: the message's `role` IS known, so the passthrough carrier hands the
message to the known schema, which then fails on the enum and takes the entire
part with it. Reopening the leaves means a new harness needs no record bump.

The reopened leaves are `core.settings.harnessId`, the agent sender on messages
and on `events[].actor`, `blocks[].text.providerNotice.harnessId`,
`blocks[].plan.harnessId` / `.source.harnessId`, and `blocks[].steer.sender`.
`chat-sync-open-harness.test.ts` sweeps both records' parsed surfaces and fails
if any other closed harness-id leaf appears.

**Session anchors are not in the core at all.** A per-message `chatSessionAnchor`
discriminates on `harnessId` with a per-variant literal, so it cannot be reopened
without forking every anchor variant — and a **non-null** anchor from a newly
added harness would reject the whole shard. Anchors are session-chain state,
which §1 puts in the opaque `hostPrivate` section. An anchor a writer leaves on
the message anyway is just an unmodeled key: it rides the message's preserved
`raw` and never reaches a schema that could reject it.

**Three non-harness leaves are reopened on the same reasoning.**

`core.settings.permissionMode` is a plain non-empty string here. The mode
roster grows too — `auto` is its third member added after v1 — and this leaf is
worse-placed than the harness id beside it: `core.settings` is ALWAYS present,
so there is no unknown-variant passthrough to catch a value a reader cannot
spell, and a chat published in a mode the reader has never heard of is a hard
reject of the whole head. No reader needs the enum: the cloud renderer shows
the mode as a label and nothing switches on it, and the value is authoritative
only to the host that wrote it, which reads it back through the epic tree's
`chatRunSettingsSchema` rather than this one. Adding a mode therefore needs
nothing here — like adding a harness id.

**A reopening protects readers from its own minor onward, and not one release
earlier.** This one landed in 1.5; `host-v1.3.x` ships chat-sync 1.3, where the
leaf is still the closed enum, so a chat published in `auto` decodes
`schema-rejected` on every reader already in the field.
`decodeChatHeadDocument` parses the whole payload before `gateChatHeadVersion`
runs, so neither `minReaderVersion` nor residual capture can reach the value
first — a raised minimum would not help, and §4's "set it only for a change an
older reader cannot safely interpret" does not describe a change it cannot
PARSE. The failure is fail-closed (a refusal, never a misreading), and the
window is the same one 1.3's `noticeKind` reopening left toward the 1.1
readers `host-v1.2.0` shipped, into which `harness_message` and the five
`fallback_*` kinds were then added. Closing it for a specific value means
publishing a legacy-safe value in the declared field and carrying the real one
beside it — which buys an old reader a chat it can open at the price of a
record that misreports a permission-relevant field, and clones as that value.
That is a product decision about the reader population, not a schema one, and
it is not taken here.

`blocks[].text.providerNotice.noticeKind` is a plain non-empty string here —
the same `z.string().min(1)` the harness ids beside it take, so `""` is not a
kind. The kind roster grows whenever a harness gains a notice worth persisting,
and the failure mode is the harness-id one verbatim: the block's `type` is
`text` and therefore known, so the passthrough hands it to the known schema,
which fails on the enum and takes the whole shard with it. Renderers read
`tone` / `title` / `message` / `details` and none switches on the kind, so the
enum bought type precision this record cannot afford. Adding a kind therefore
needs nothing here — like adding a harness id.

`blocks[].artifact_operation.kind` is a non-empty string from 1.8. A new
artifact kind must not reject an entire shard containing the known operation
block. A reader that does not know the kind renders no block and preserves its
raw value. Earlier readers retain their closed enum; there is no host emission
gate for them, as with the other reopened leaves above.

**Logged decision — remaining nested unions stay closed.**
`userMessagePayload.kind`, `toolInputDetail.kind` and the provider-notice
metadata union are deliberately NOT reopened and are not covered by the
passthrough either. Ordinary breaking-change rules apply. That is what the
reopened `noticeKind` is still bound to: the `noticeKind`/`metadata.type` check
is re-applied in `open-harness.ts`, so a kind an old reader has never heard of
reaches it with `metadata: null` — a kind that grows a metadata variant is an
ordinary breaking change to the closed union, exactly as before.

Every widened copy is **derived from the base schema's live shape**, so each
field it does not deliberately replace keeps its upstream schema — its type, not
just its name. Two bases (`providerNoticeMetadataSchema`, `userMessageSchema`)
carry `superRefine` checks, which closes Zod's own derivation helpers for a
widening replacement: `.extend()` and `.omit()` refuse outright on a refined
schema, and `.safeExtend()` only accepts a narrowing replacement. Those two
spread `base.shape` into a fresh `z.object(...)` and re-apply the check; the
parity tests assert each unreplaced field is the same schema object as the
base's.

### 6. Parts, graduation and lineage

**The stored head is a DOCUMENT: tenant envelope + opaque payload.** What lands
on the chat row is not the record's own bytes. It is
`serializeChatHeadDocument(record)` — the record's canonical encoding wrapped
with one derived top-level `parts` array of `{sha256, byteLength}`. That array
is the entire obligation a tenant owes the sync layer, and the minimum a
_deletion_ mechanism can be built on: when a head is swapped, the parts the old
head named and the new one does not are owed a deletion, and nothing but the
head knows which those are. The server reads `parts` and interprets nothing
else — cohorts, sections, ordering, versions and lineage are all in the bytes it
stores and none of them is ever looked at.

`parts` is a **reserved top-level key**: no modeled head field may be called it,
and `decodeChatHeadDocument` strips it before parsing so it can never land in a
residual bag, where a re-publication would re-emit a stale index. The envelope is
always derived, never authored, and decode re-derives and compares rather than
trusting — a mismatch is corrupt and fails closed, because an envelope short one
entry describes a swap that strands an object and one entry long describes a swap
that deletes a live one.

**One digest identity.** `sha256` of the document bytes is simultaneously the CAS
witness, the digest the row holds, and the next head's `parentHeadSha256`. Over
the document, never the payload: the document is what is stored, and a chain
anchored on anything else names bytes nobody has.

There is deliberately **no payload serializer** in the public surface. Two
functions returning canonical bytes of a head — one stored, one not — is a trap
that a doc comment does not close: the first version of this module had one,
warned against hashing it, and this package's own fixture chained on it anyway.
A publisher following that example would chain on a digest naming bytes the
server never stored, and report a fork on its own next sync. So there is exactly
one way to turn a head into bytes. Payload-level assertions compose
`canonicalJsonStringify(encodeChatHead(record))` explicitly.

A head may not name the same part twice, anywhere across its lists — the server
refuses one, because "displaced = previous minus current" stops being
well-defined exactly where that set drives deletion.

**A part is named by content and nothing else in the tenant envelope.** The
envelope carries `(sha256, byteLength)` per part — no key, no storage
generation, no per-part seq. The payload's message / event cohort entries
additionally carry `firstSeq` / `lastSeq` (last-write extrema) and the
exact membership key `recordCount` / `firstRecordId` / `lastRecordId` (1.1)
so a publisher can plan the next cut from the predecessor head. Those
fields are chat-domain data and must not leak into the envelope. `cdc`
(algorithm, mask, target, min, max) lives on the head payload for the
same reason.
The key layout is derived from the hash under a `(task, tenant kind)` prefix and
is a versioned spec readers never parse. That is what makes a publish a hash-diff
against the previous head, and what makes upload retries converge on the same
object with no session state.

**A shard IS a cohort.** The selected section's payload must be non-empty:
`messages` for a `"messages"` shard, `events` for an `"events"` shard, the
envelope for a `"host-private"` one. An empty chat is an **empty shard list on
the head**, never an empty shard. Without that rule an empty `"events"` shard
paired with a head whose `events` are `null` states an impossible graduation — a
section that outgrew the head yet holds nothing — and it assembles to
`status: "ok"` with an empty log, which no reader can tell from a chat that
never had events. It also mints content addresses and fetches for nothing.

**Publisher-derived levels carry no durable chat data.** The head's part entries,
`cdc` and `hostPrivateShard` are always RE-DERIVABLE from the owner's op log,
which is the source of truth: a chat is single-owner, so the owner can re-cut its
cohorts and re-plan its cut at will, and a full recut does exactly that. They are
not re-derived on every publish — the extend road re-emits unchanged cohort
entries verbatim and reads `cdc` back to confirm the plan has not moved — and
that is the point: **the only round-trip any of them makes is through the owner's
own predecessor head.** They are therefore the three head locations residual
capture deliberately does **not** cover (§3, and the manifest note in
`chat-sync/captured-levels.ts`), and the rule that follows binds every same-major
minor:

> A minor may add a publisher-derived field for the next publish to plan with. It
> must NOT put durable CHAT data there — anything the chat is not still true
> without. Durable additions go at a captured level, or inside a message / event
> body.

So the only loss scenario is a same-host downgrade: the newer part fields strip
on the older host's next publish, and the following newer publish does a full
recut instead of an incremental one. That is an accepted efficiency cost, never
data loss. Runtime capture for these levels was investigated and rejected:
it would cost a manifest id, a store op field and an encoder change per level,
and a part-level key perturbs the head bytes the lineage digest is taken over.

**Sections graduate.** Events and `hostPrivate` start inline in the head, because
they are small and a head is rewritten every publish anyway. Each moves to its
own content-addressed part when it alone outgrows the shard target (64 KiB —
one knob, shared with the message-cohort rule): events cohort-style, since they
are id-keyed like messages, and `hostPrivate` whole. The head represents that as
a `null` inline section paired with a non-empty part list, and
`refineChatHeadSections` enforces exclusivity in both directions — a section
stated twice would let two readers assemble two different chats from the same
bytes, and a section stated nowhere would present as a chat that lost its event
log. Nothing downstream of assembly can tell the two layouts apart.

**Heads carry `parentHeadSha256`.** Continuity and ancestry are proven by
IDENTITY, never by sequence ordering: two forked histories both number their
turns, so a seq comparison permits exactly the dangerous "local is ahead,
overwrite the cloud" case. `throughRecordSeq` is a watermark, not an ordering
authority. `null` means a chat's first head.

**Assembly is ordered by the head, not by the fetch.** Parts are immutable and
independently verifiable, so they are fetched concurrently — a p99 chat is ~165
parts. Completion order is a network accident; the head's list is the only thing
that says what the transcript is. A part whose bytes do not hash to the address
the head named **ends the read**: it is not skipped, not rendered as a gap, and
not retried there, because a chat assembled from a substituted part is not a
degraded chat, it is a different one.

**Retired, not merely unimplemented.** The v1 design reserved a `chunk-manifest`
publication layout — a manifest over per-block chunks — and shipped a
base-plus-segments `manifest` layout with a fold. Both are gone: v2 has exactly
one layout, so there is no tagged ref union, no `partMode` / `fromSeq` /
`expectedBaseSha256`, no chain validation, no `foldedSha256`, and no compaction.
Chunking was measured and rejected (O(blocks) rows per publish); the segment fold
was abandoned because its increment basis did not survive a restart and its
set-shaped delta could not express a reorder. Domain-level sharding is what makes
"dumb whole-file sync" applicable where byte-level chunking of a canonical JSON
document could not be.

### Canvas annotations at chat-sync 1.10

The `browserAnnotations` carrier now accepts a canvas source with artifact,
board and page identity. Canvas records may have no crop; browser records
retain required image fields and infer an absent source from their legacy
browser identity. Source ranges and text ranges are defaulted only on canvas
elements. No fake tab or session identity is written for a canvas selection.

This is nested-union growth inside a known user message, outside §2's
unknown-role passthrough. Pre-1.10 readers cannot interpret it, even when a
crop exists; the missing browser identity already fails their schema. Every
publication containing a canvas annotation (including a prompt carried only
by queue-event metadata before acceptance) therefore takes the 1.10 reader
floor. The head gate refuses it before shard fetch, so an older reader neither
partially reads nor re-publishes it. Browser-only publications are unchanged.

Legacy epic Yjs chats and draft-head 1.0 keep the frozen browser-only annotation
leaf. Canvas evidence lives in chat.db and chat-sync. Canvas draft cards remain
window-local and are omitted before a stash is mirrored; their local draft and
send records retain the complete annotation. Growing mirrored drafts requires
its own versioned change. The epic and draft fixtures must remain unchanged.

### 7. The coupled bump ritual

A change to any schema reachable from either record is not done until every
coupled surface moves with it. Work the list top to bottom:

| Change                                                                                     | What else has to move                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a field to `core` (or to any captured level)                                           | record minor bump; regenerate the chat-sync fixture; confirm the input schema accepts absence (`.default(...)` / `.optional()`). Older readers preserve it mechanically (§3) — there is nothing to justify and no loss to document                                                                                                                                                                                                                                                                                                                                          |
| Add a field older readers cannot safely INTERPRET                                          | the row above, **plus** `minReaderVersion` on every head that carries it, with the justification recorded. Reserve this for changes that would make an old reader act on a chat wrongly — never merely for preservation. **Canvas annotation exception (1.10):** the new nested source union has no older-reader passthrough; every head containing canvas evidence stamps `minReaderVersion: { major: 1, minor: 10 }`, refusing older readers at the head before any shard fetch. Browser-only publications retain their existing floor                                    |
| Add a field to `hostPrivate.data`                                                          | nothing in protocol — that is the point of the opaque section                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Promote `hostPrivate` → `core`                                                             | this IS a core-field addition: take the first row (and the second only if interpretation is required for correctness). Plus: regenerate the fixture, and note the field is now permanent (one-way door). If the value stays authoritative for old readers, keep dual-writing the `hostPrivate` copy until they are out of support                                                                                                                                                                                                                                           |
| Add a content-block type / message role / chat-event type                                  | add it to `KNOWN_CONTENT_BLOCK_TYPES` / `KNOWN_CHAT_MESSAGE_ROLES` / the event enum, or every entry of that variant silently degrades to unknown; record minor bump; regenerate **both** the chat-sync and epic fixtures (the leaves are shared); confirm the passthrough round-trip test still re-emits the new variant losslessly                                                                                                                                                                                                                                         |
| Change a shared epic leaf (`contentBlockSchema`, `chatEventSchema`, senders, run settings) | both fixtures; both contracts' compatibility arguments — the change really is a change to both. The chat-sync copies derive from the live shape, so a field addition flows through; only a change to one of the two RE-APPLIED refinements in `open-harness.ts` needs mirroring by hand                                                                                                                                                                                                                                                                                     |
| Add a provider-notice `noticeKind`                                                         | nothing here — chat-sync notice kinds are open strings (§5). In the epic tree it is an ordinary enum growth: freeze it out of every RELEASED line's copy (`providerNoticeKindSchemaPreHarnessMessage`, and the `chat.subscribe` frozen event), regenerate the epic fixture, and gate host EMISSION on the negotiated minor — a frozen schema stops an old peer decoding the value, not the host sending it. Give the kind a `providerNoticeNormalizedMetadataSchema` variant only if it has structured facts; a metadata-less kind stays readable to a reader that lacks it |
| Add an artifact kind carried by `artifact_operation`                                       | no chat-sync bump after 1.8: the kind is open. Keep the epic record and RPC/stream frozen lines versioned separately                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Add a harness id                                                                           | nothing here — chat-sync harness ids are open strings. Add it to the epic enums as usual                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Add a field carrying a harness id to `core`                                                | reopen it in `open-harness.ts`, or the sweep test fails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Add a `chat-shard` `section`                                                               | breaking: the enum is closed and shipped readers fail on an unlisted section, by design. New major, plus the assembly branch and the head's own part list for it                                                                                                                                                                                                                                                                                                                                                                                                            |
| Change a `refineChatShardSection` / `refineChatHeadSections` rule                          | **the frozen surfaces will not notice** — a Zod refinement has no JSON-Schema form, so the fixtures stay byte-identical (a narrowing here regenerates to no diff at all). Tightening one is an input narrowing: free before a release pins the record, breaking after, because a writer already emitting the looser shape becomes unreadable. Loosening one is breaking in the other direction — a reader that stops enforcing an invariant admits publications shipped readers refuse. Either way the guard is the record's own tests, not the fixture                     |
| Change how a section graduates, or the head's part ordering                                | **breaking**, not additive: shipped readers would assemble a different chat from the same bytes. New major, and a publisher that keeps writing the old shape until old readers are out of support                                                                                                                                                                                                                                                                                                                                                                           |
| Cut a new record minor                                                                     | add its literal + `chatSyncSchemaVersionSchema` in `chat-sync/version.ts`, and pass that constant to BOTH new `defineRecordContract` calls — the payload version is pinned per contract, and the registry binds the same literal rather than repeating it                                                                                                                                                                                                                                                                                                                   |
| Name a new modeled field `residual`                                                        | don't — the name is reserved at every captured level (§3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Name a new modeled head field `parts`                                                      | don't — reserved for the tenant envelope (§6). The decoder strips that key, so a modeled field of that name would be silently unreadable                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Add a field to the `parts` envelope entry                                                  | this is the TENANT SEAM, not a record field: it changes what the sync server is handed. Coordinate with the server's `readDeclaredHeadParts` and keep chat-domain data out of it — the envelope is read by a layer that must interpret nothing                                                                                                                                                                                                                                                                                                                              |
| Add a field to a publisher-derived level (a head part entry, `cdc`, `hostPrivateShard`)    | nothing beyond the record minor — but the field must be a planning HINT, never durable chat data (§6). It is re-derived every publish and is not residual-captured, so an older publisher strips it and the next newer publish recuts. Durable data belongs at a captured level instead                                                                                                                                                                                                                                                                                     |
| Add a residual-capture LEVEL (a new `withResidualCapture` site)                            | add a `CAPTURED_RESIDUAL_LEVELS` entry in `chat-sync/captured-levels.ts` and its frozen key set in `chat-sync-captured-levels.test.ts`. The guard fails until you do                                                                                                                                                                                                                                                                                                                                                                                                        |
| Restructure an existing captured level                                                     | a level identifier may **never** be reused with changed semantics — consumers key behaviour off it. Give the changed level a NEW id so those exceptions break loudly instead of misfiring, and update the frozen id → declared-keys table                                                                                                                                                                                                                                                                                                                                   |
| Add a `chat.subscribe` field that also lands in a publication                              | the subscribe stream's own minor, on top of the record minor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Bump either record's version                                                               | the other moves with it. Both contracts register from `CHAT_SYNC_SCHEMA_VERSION`; `chat-sync-record-shape.test.ts` fails if only one does                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Both records are frozen by `chat-sync-schema-surface-compat.test.ts`, which —
like the epic guard — fails on **all** drift, including compatible additive
changes. Regenerate the baseline from the repository root only after classifying
the change:

```sh
bun run protocol/scripts/snapshot-chat-sync-schema-surface.ts > \
  protocol/src/persistence/chat-sync/__tests__/__fixtures__/chat-sync-schema-surface.ts
```

The guard freezes both IO surfaces of both records. Preserved variants
deliberately show their open envelope on the `storage` (`io: "input"`) side —
that openness is the contract; the interpreted message/block/event shapes are
frozen on the `domain` side.

### Bot feedback projections (chat-sync 1.15)

The live assistant row may mirror a feedback draft with an explicit source
host/chat/block reference. The canonical tool block may carry a typed
`feedbackDraftOrigin` beside its unchanged draft stamp. Both fields are
optional; their absence makes no claim about a draft's destination. The stamp
on the source tool block remains the decision authority, and a mirror grants
no permission to send. A reader or repair never submits feedback itself.

`chat.subscribe` 1.45 interprets both additions. Released lines through 1.44
keep their frozen assistant and tool-block leaves; outbound projection removes
both additions across full snapshots, tails and ranges. The previous 1.42
feedback stamp stays available to 1.42–1.44 task-card readers. Raw
replica/history pipes preserve bytes and rely on the chat-sync envelope for
interpretation.

The legacy epic record is unchanged. A host producer must not write these
fields through legacy regeneration by stripping them: it must refuse an
unrepresentable projection before mutation. This additive reader does not
enable the producer. Older bot readers see the post's standalone text, with
no promised notification fallback or inline Send action.

### Sandbox setup proposal stamps (chat-sync 1.16)

The ordinary tool-call leaf accepts an optional `sandboxSetupProposal` with
the version and environment identifiers and the ordered repository names.
Checkout paths are execution inputs and are not persisted in the stamp or the
tool input detail. Pre-existing blocks omit the stamp. A reader with the
previous interpreted schema strips the key and renders the ordinary tool call.

Chat-sync 1.16 records the stamp on the ordinary block. Head and shard move
together, and the minimum reader floor stays unchanged. An older reader's
canonical publication uses the preserved message body, so the uninterpreted
key survives a raw re-publication. A writer that rebuilds a block solely from
its older interpreted shape would drop the stamp from that copy.

Epic 4.0 retains its frozen pre-HTML chat message leaf. Its surface stays
unchanged, and the live stamped leaf is used by the chat store and chat-sync.
`chat.subscribe@1.48` carries the optional stamp in tool completions and
message blocks. Earlier negotiated streams receive the ordinary tool call.
The host prefixes a macOS proposal card’s block id with
`traycer_propose_setup:macos:`. The stored stamp has the same shape.
Only `chat.subscribe@1.85` and later receive that card. On tagged streams
the host projects the message before calculating the body and manifest
tags, so an upgrade can fetch the complete card.
The offer's task links belong to the origin host's local offer record.

### Sandbox creation stamps (chat-sync 1.17)

For each sandbox the agent creates, the host writes its own completed tool-call
block, stamped with the sandbox's identity and size. The card appears below the
agent's tool row when the agent has one. For `chat.subscribe` peers below 1.50,
the host drops the live completion and omits the card block from snapshots and
ranges. An older app reading a stored chat directly draws the block as a plain
tool row. Older readers retain unknown block fields in the raw message envelope,
and the minimum reader floor is unchanged.

### Shell card stamps (chat-sync 1.18)

The shell stamp on a tool-call block (`managedCommand`) accepts three optional
fields. `hostId` names the host that runs the shell, on a start and on a
restart stamp, for a shell on the chat's own host as well as on another one.
On a start stamp, `lastStatus` is the last lifecycle state the chat's host
learned, and `deleted` says the shell was deleted. The host rewrites the two
on the stored block as the shell changes, so a card still shows where the shell
ran and how it ended after the shell's record is removed. A restart stamp
accepts `deleted` as well: the host sets it on the shell's restart blocks when
the shell is deleted, and rewrites nothing else on them.

A block written before 1.18 omits all three and parses as it is. A reader with
the previous interpreted schema strips the keys and draws the card from the
live shell list alone; the raw message envelope keeps them, and the minimum
reader floor is unchanged. A fork or a clone copies the stamp as it stood and
is not rewritten afterwards, so a copied `running` is not proof the shell runs.

Epic 4.0 retains its frozen pre-HTML chat message leaf, and its surface is
unchanged. `chat.subscribe@1.51` carries the fields in tool completions and
message blocks. Below 1.51 the host strips them, and omits from the shell list
every shell that runs on another host.

### Quoted person message (chat-sync 1.19)

A tool block for a send to the person may carry an optional
`quotedPersonMessage`: the id, first line and sender of the person's message
the send answers. The host stamps it from that message's own row when it
accepts the send, never from the sender's input, so a reader may show it as
the person's words. Its absence means the send names no message.

`chat.subscribe` 1.52 carries it on rows in full snapshots, tails and ranges
and on `tool_call.completed`. Every line through 1.51 keeps its frozen
tool-block and completed-event leaves, and outbound projection removes the
key for them. (This line was chat-sync 1.17 and `chat.subscribe` 1.50 until
main took both numbers for the sandbox creation stamp, then chat-sync 1.18
and `chat.subscribe` 1.51 until main took those for shells on another host.)
No reader floor: an older chat-sync reader keeps the raw block, which its
preserved variant re-emits verbatim. The legacy epic record is
unchanged and never carries the key; a reader of it shows the send without a
quote.

### Reactions (chat-sync 1.20)

A tool block for the bot's `traycer_react` call may carry an optional
`personReaction`: the id of the person's message it reacts to and the emoji,
or `null` for a cleared reaction. The host stamps it only on a call it
accepted. A chat's later stamp on the same message replaces its earlier one.

The emoji is a short string on the wire and in storage, not an enumeration:
the fixed set (`PERSON_REACTION_EMOJI`) is enforced where a reaction is
written, and a reader that meets an emoji it does not know keeps the record
valid and draws nothing for it. A later emoji therefore needs no reader floor.

`chat.subscribe` 1.53 and later carry it on rows in full snapshots, tails and ranges
and on `tool_call.completed`. Every line through 1.52 keeps its frozen
tool-block and completed-event leaves, and outbound projection removes the
key for them. No reader floor: an older chat-sync reader keeps the raw block,
which its preserved variant re-emits verbatim.

The person's own reaction to a bot's send changes no persisted shape: it is a
user row whose content is exactly one `personReaction` node (attributes: the
assistant row, the send's tool block, the emoji or `null`) whose only text is
the emoji itself, so every reader keeps it and one that does not know the node
shows the same emoji. A reader cannot vouch for the node's target or author:
a client resolves the target and requires a person sender.

The row skeleton's `personReaction: true` flag exists on `chat.subscribe` 1.53 and later
only: every line through 1.52 binds the frozen pre-flag skeleton entry, chunk
and `indexChanged` frames, and the host removes the flag for them. The skeleton
resume digest encodes the flag only when present, and the host digests
entries as projected for the negotiated line, so a 1.52 client and a 1.53 host
agree on every block. A resume against a skeleton built without the flag (an
older-pinned producer) disagrees on blocks holding a reaction row and fails
safe by re-streaming from the first such block.

`chat.subscribe` 1.56 changes no schema: it is 1.55's, and it says the host
handles reactions. Hosts were released serving 1.53 to 1.55 without the host
half, and such a host runs a person's reaction as a typed message whose text
is the emoji. A client therefore offers a person's reaction only on 1.56 and
later (`chatSubscribeHostHandlesPersonReaction`), and still reads reactions
from any line that carries them. Coupled to the reactions host PR in the root repository. Do not advance the root pin across this commit without it.

### Agent requests (chat-sync 1.21)

A `tool_call`, an `approval` and a `file_change` block may carry `request`: the id of the
request for a person's input, permission or secret that the block raised, and
its settlement once it settles. The settlement is written once and never
changes; it names a role (`owner`, `member`, `agent`, `host`), never an
account, because the block is published. Its `outcome` parses an unheard-of
value as `unknown`, so a newer writer's outcome cannot fail the block. The key
defaults to `null`: a block written before it, or one that raised nothing,
parses unchanged. A secret request's stamp also carries `secret`, the
variable's name and the agent's reason, never its value; the key defaults to
`null`, so a stamp written without it parses unchanged. A question's field may
carry `details` and each option a `description` and a `preview`; each defaults
to `null`, so a stamp written without them parses unchanged.

The same minor adds three chat-event types: `request.opened`,
`request.settled` and `request.pass.closed`. The unknown-variant passthrough
keeps them whole for an older reader.

`chat.subscribe` 1.54 carries the stamp on rows in tails and ranges, and the
events. Lines 1.44 through 1.53 bind frozen tool-call, approval, file-change and event
leaves without them, and outbound projection removes them for those peers. An
`approval` block keeps the decision its request implies on those lines: none
while the request is open, so the older app answers it on the approval card
it is shown, then the person's allow or deny. An older app gets no
notification for a question or a secret request, and is shown neither; a
permission request stays answerable on its approval card. No
reader floor: an older chat-sync reader keeps the raw block and event, which
its preserved variants re-emit verbatim. The legacy epic record is unchanged
and never carries the key.

### External sender and reply status (chat-sync 1.22)

An external message is a new user-payload variant with its sender, optional
vendor event time and unavailable-attachment nodes. A publication containing
one in a transcript or queued item stamps a 1.22 reader floor: an older
reader cannot decode that nested variant. A chat without one keeps its
existing conditional floor.

An assistant text or tool-call block may carry an `externalReply` status. It
does not raise the reader floor: older readers preserve the raw block and
re-emit it. `chat.subscribe` 1.57 carries the external user payload in rows,
tails, ranges and queues, and the reply status in blocks and tool completions.
Earlier streams project the sender into ordinary user text, render unavailable
attachments as text and strip the reply status; their row timestamp stays the
host's admission time.

### Connector proposal (chat-sync 1.23)

An assistant tool-call block can carry a connector proposal with a catalogue
id, reason and dismissal state. An older reader preserves the raw block and
re-emits it, so this field adds no reader floor. `chat.subscribe` 1.58 carries
the stamp on transcript rows and tool completions. Earlier streams omit the
stamp while retaining the other fields on the block and event.

### Reply next steps (chat-sync 1.24)

A tool block for a send to the person may carry an optional `nextSteps`: the
messages the send offers the person to send back with one click, in the order
a reader draws them. The host stamps it from an accepted `traycer_reply`, and
never writes an empty list; its absence means the send offers none. The wire
puts no bound on the list or its entries, so a later writer's limits need no
reader floor.

`chat.subscribe` 1.59 carries it on rows in full snapshots, tails and ranges
and on `tool_call.completed`. Every line through 1.58 keeps its frozen
tool-block and completed-event leaves, and outbound projection removes the key
for them. No reader floor: an older chat-sync reader keeps the raw block,
which its preserved variant re-emits verbatim. The legacy epic record is
unchanged and never carries the key.

### Skill change (chat-sync 1.25)

A tool block may carry an optional `skillChange`: the change an agent made to
a skill, with the operation, the environment whose store holds the skill, the
skill's id and name, the version the change made, and whether the change
waits for an admin. Only the host writes it, on a card of its own: a
`tool_call.completed` under a block id the host mints. Its absence means the
block is not a skill change card.

`chat.subscribe` 1.61 carries it on rows in full snapshots, tails and ranges
and on `tool_call.completed`. Every line through 1.60 keeps its frozen
tool-block and completed-event leaves and is sent no such block at all: the
host drops the completion and outbound projection drops the block from rows,
since without its stamp it would draw as a second row of the agent's own call.
No reader floor: an older chat-sync reader keeps the raw block,
which its preserved variant re-emits verbatim. The legacy epic record is
unchanged and never carries the key.

### Trigger proposal (chat-sync 1.26)

An optional `triggerProposal` on the host's own tool block describes one
rule, its dismissal state and the set of installation keys the host observed
or an explicit disconnected state. A reopened card must compare these keys
with current offers before allowing a selection. A disconnected card first
needs a connection decision. The block ID identifies the proposal. Older
chat-sync readers preserve the raw block, so there is no reader floor. The
legacy epic record is unchanged. Registered `chat.subscribe` lines keep
their frozen leaves. Below 1.62, the host omits the
completion and the row projection omits that block.

### Deferred trigger proposal (chat-sync 1.27)

A completed tool block can carry a standalone `deferredTriggerProposal`
with the requested rule, reason and state. It carries no verified label,
installation or actor. Only a verified replacement on the same block ID
can carry `triggerProposal`. The legacy epic contract is unchanged.

The raw chat-sync variant preserves the sibling across 1.26 readers without
a higher reader floor. Rebuilding a block from the 1.26 typed view loses
the sibling. A host must preserve the raw block or repair a pending card
from the matching original chat, message and block in host-private data.
A terminal card has no pending entry to repair it.

Below `chat.subscribe@1.68` a new host omits the entire deferred block and
completion. Only an eligible foreground subscriber can request resolution
or dismiss the deferred card. Lookup status is private to that subscriber.
The shared replacement arrives in refreshed rows.

A copied stamp alone never authorizes resolution. The stamp has a closed
set of fields and states. Extending it needs a new minor, frozen stream
leaves and a reader floor on affected publications, because a 1.27 reader
rejects unknown fields or states in this known block. Preserve the
standalone-card refinement when extending a live leaf with `.safeExtend()`.

### Conversations outside Traycer and webhook cards (chat-sync 1.28)

A tool block may carry `connectorPost` (the post the call made in a service,
and whether it arrived), `connectorLine` (a quiet line, such as a changed
listening level) and `answersEvent` (the outside message the call answers); a
text or question block may carry `answersEvent` too. An external message may
carry its `place`, a `note` of what happened there, the `event` a trigger
brought, `ended`, its `writer` (what the server and the bot's team say about
the person who wrote it), and `before` (what was written there before it, which
the bot reads and no row draws). A request stamp may carry `change`,
`listening` and `answersEvent`, a settlement `byName` and `byUserId`, a
connector proposal `channel` (with the Discord `server` it asks for) or
`place`, and a trigger proposal `to`, `heldBecause` and `instruction` (what
the bot does with each event). The deferred stamp is closed, so none of the
three is on it: the host keeps them beside its queue and writes them on the
verified replacement.

`webhook` is an optional key in two places:

- on a tool block, the card of a webhook the bot asked for or showed, with its
  name, instruction, receiving chat and state. Only the host writes it, on a
  block of its own. It holds no address and no key, and it decides nothing: a
  press is checked against the webhook itself;
- on an external message, what a webhook's request is drawn from. The bot
  reads the message's `content`.

`chat.subscribe` 1.74 carries them all, on rows in full snapshots, tails and
ranges and on `tool_call.completed`. Every line through 1.73 keeps its frozen
tool, text and question leaves, blocks and events. For those lines outbound
projection removes the three keys, and sends no webhook card: the host drops
its completion and the projection drops its block from rows. Only these
top-level stamps are stripped. Keys added inside a row or a tool call, such as
an external message's `sender` and `event` or a settlement's `byUserId`, are
still sent to older readers, which drop them: they sit on objects those
readers already strip unknown keys from, so nothing is frozen or removed for
them. An outside-conversation key whose value
a reader does not know reads as absent.

An approval block may carry `connectorLine` too, for a change whose request
was settled before the change was made. Its leaf is frozen through 1.73, the
projection removes the key, and `connector_line.stamped` is not sent below 1.74.

No new reader floor: an older chat-sync reader keeps the raw block, which its
preserved variant re-emits verbatim, and an external message keeps the floor
of 1.22. The deferred trigger proposal, which is closed, is unchanged. The
legacy epic record is unchanged and never carries the keys.

An assistant-settled request can also carry optional `via: "assistant"` on
this unreleased 1.28 line. Old records lack the key and retain their actor
and outcome. Older readers keep the raw block, so the reader floor stays
unchanged.
