import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profileSignInWithheld } from "@/components/providers/provider-profile-model";
import { useState } from "react";
import { ProfileReplacement } from "./profile-replacement";
import { useHostDirectory } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { SharedSignInActions } from "./shared-item-actions";
import { ItemFailure, ItemRead, ItemSharing } from "./item-sharing";
import { itemScope, type Item } from "./scoped-item-intent";
import {
  supports,
  canWriteItems,
  itemVisit,
  useItemContext,
  useItems,
  useCurrentReach,
  useItemWrite,
  type ItemContext,
  type Reviewed,
} from "./scoped-items";

interface ProfileProps {
  provider: string;
  itemKey: string;
  profile: ProviderProfile;
}
export function ScopedProviderSignIn(props: ProfileProps) {
  const ctx = useItemContext();
  if (!ctx) return null;
  if (ctx === "blocked") return <ItemFailure retry={null} />;
  return <Profile key={itemVisit(ctx) + props.itemKey} {...props} ctx={ctx} />;
}

function Profile({
  ctx,
  provider,
  itemKey,
  profile,
}: ProfileProps & { ctx: ItemContext }) {
  const query = useItems(ctx);
  const item = query.data?.items.find(
    (row) =>
      row.kind === "managed_profile" && row.key === itemKey && row.os === "any",
  );
  return (
    <ItemRead
      failed={!query.isEnabled || query.isError}
      busy={query.isPending}
      retry={() => void query.refetch()}
    >
      {item && item.state !== "absent" ? (
        <ProfileAccess
          key={JSON.stringify(item)}
          ctx={ctx}
          item={item}
          profile={profile}
          provider={provider}
        />
      ) : null}
    </ItemRead>
  );
}

function allVisible(ctx: ItemContext, item: Item) {
  const scope = itemScope(item, ctx.home.id);
  if (scope.kind === "includingFuture")
    return ctx.owner.total === ctx.homes.length;
  if (scope.kind === "fixed")
    return scope.environmentIds.every((id) =>
      ctx.homes.some((home) => home.id === id),
    );
  return scope.environmentId === ctx.home.id;
}

function ProfileAccess({
  ctx,
  profile,
  item,
  provider,
}: {
  ctx: ItemContext;
  item: Item;
  profile: ProviderProfile;
  provider: string;
}) {
  const [replacing, setReplacing] = useState(false);
  const mayReplace =
    !profileSignInWithheld(profile) &&
    profile.apiKey?.configured !== true &&
    canWriteItems(ctx) &&
    supports(ctx, "scoped.profile.link") &&
    ctx.home.capabilities.includes("changeSettings");
  if (replacing && mayReplace)
    return (
      <ProfileReplacement
        expectedAccount={profile.identity?.email ?? null}
        item={item}
        ctx={ctx}
        complete={allVisible(ctx, item)}
        close={() => setReplacing(false)}
      />
    );
  return (
    <ProfileActions
      ctx={ctx}
      item={item}
      provider={provider}
      replace={mayReplace ? () => setReplacing(true) : null}
    />
  );
}

function canDisconnectHere(ctx: ItemContext) {
  return (
    ctx.home.capabilities.includes("disconnectHere") &&
    ctx.home.capabilities.includes("changeSettings")
  );
}

function useAffectedHomes(ctx: ItemContext, info: Reviewed | undefined) {
  const directory = useHostDirectory();
  return (
    info?.result.preview.before.flatMap((row) => {
      const home = ctx.homes.find(
        (entry) => entry.id === row.target.environmentId,
      );
      if (!home || row.state !== "following") return [];
      return [
        {
          home,
          computers: row.computers.map(
            (id) => directory.findById(id)?.label ?? "a host",
          ),
        },
      ];
    }) ?? []
  );
}

function ProfileActions({
  ctx,
  item,
  provider,
  replace,
}: {
  ctx: ItemContext;
  item: Item;
  provider: string;
  replace: (() => void) | null;
}) {
  const reach = useCurrentReach(ctx, item);
  const write = useItemWrite(ctx, item);
  const busy = write.locked;
  const here = { kind: "here" as const, environmentId: ctx.home.id };
  const info = reach.isSuccess ? reach.data : undefined;
  const affected = useAffectedHomes(ctx, info);
  const canDisconnect = canDisconnectHere(ctx);
  const canRetire = ctx.owner.capabilities.includes("retireEverywhere");
  const remove = () =>
    void write.save({ action: "remove", scope: here }, undefined);
  const retire =
    info?.action === "retire" && canRetire && !busy
      ? () => void write.save(info, undefined)
      : null;
  return (
    <div className="grid gap-2">
      {replace ? (
        <Button
          className="justify-self-start"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={replace}
        >
          Sign in again
        </Button>
      ) : null}
      {write.error ? <ItemFailure retry={write.retry} /> : null}
      {reach.isError ? (
        <ItemFailure retry={() => void reach.refetch()} />
      ) : null}
      {affected.length > 0 ? (
        <SharedSignInActions
          key={info?.result.previewRef}
          complete={allVisible(ctx, item)}
          provider={provider}
          home={ctx.home}
          affected={affected}
          ownerRetire={canRetire}
          disconnectHere={canDisconnect && !busy ? remove : null}
          disconnectEverywhere={retire}
        />
      ) : null}
      {affected.length === 0 && canDisconnect ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={remove}>
          Disconnect here
        </Button>
      ) : null}
      {write.enabled ? (
        <ItemSharing
          key={write.revision}
          ctx={ctx}
          item={item}
          busy={busy}
          review={write.review}
          onReview={write.reviewScope}
          onSave={(review) => void write.save(review, undefined)}
          onCancel={write.cancel}
        />
      ) : null}
    </div>
  );
}
