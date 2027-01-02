import { useState } from "react";
import { useMutation, useQuery, queryOptions } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useAuthService } from "@/lib/host";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { type DirectoryIdentity } from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import {
  creationChoices,
  createEnvironment,
  mayCreate,
  type OwnerRow,
  type PreparedEnvironment,
} from "./environment-creation";
import type { SettingsPickerProps } from "./environment-picker";
import { NewEnvironmentDialog } from "./new-environment-dialog";

type Group = SettingsPickerProps["groups"][number];

export function CreateEnvironmentButton({
  identity,
  group,
}: {
  identity: DirectoryIdentity;
  group: Group;
}) {
  const [opening, setOpening] = useState<DirectoryIdentity | null>(null);
  const source = useEnvironmentCloud();
  const row = identity.directory.owners.find(({ owner }) =>
    owner.kind === "personal"
      ? group.personal && owner.userId === group.id
      : !group.personal && owner.teamId === group.id,
  );
  if (!source || !row || !mayCreate(identity, row)) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpening(identity)}>
        <Plus />
        New environment
      </Button>
      {opening?.directory === identity.directory &&
        opening.scopedMethods === identity.scopedMethods &&
        opening.actingEnvironmentId === identity.actingEnvironmentId && (
          <CreateSession
            identity={opening}
            owner={row}
            name={group.name}
            onClose={() => setOpening(null)}
          />
        )}
    </>
  );
}

function CreateSession({
  identity,
  owner,
  name,
  onClose,
}: {
  identity: DirectoryIdentity;
  owner: OwnerRow;
  name: string;
  onClose: () => void;
}) {
  const source = useEnvironmentCloud();
  const auth = useAuthService();
  const [sessionId] = useState(() => crypto.randomUUID());
  const current = useLiveFlag(mayCreate(identity, owner));
  const slot = useWriteSlot<"create">();
  const queryFn = () => creationChoices(openCloud(source), identity, owner);
  const choices = useQuery(
    queryOptions({
      queryKey: ["environment-candidates", sessionId],
      queryFn,
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
    }),
  );
  const save = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: ({ input }: PreparedEnvironment) => {
      if (!current()) throw new Error(SETTINGS_REFUSED_MESSAGE);
      return createEnvironment(openCloud(source), identity, input);
    },
    onSuccess: async () => {
      if (current()) onClose();
      const result = await auth
        .revalidateCurrentContextAfterInvalidation()
        .catch(() => null);
      if (result?.kind !== "valid") toast.error(CLOUD_UNAVAILABLE_MESSAGE);
    },
    onError: () => {
      if (current()) toast.error(SETTINGS_REFUSED_MESSAGE);
    },
  });
  function submit(prepared: PreparedEnvironment) {
    if (!current()) return;
    const release = slot.take("create");
    if (release)
      void save
        .mutateAsync(prepared)
        .catch(() => undefined)
        .finally(release);
  }
  if (!choices.data)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New environment in {name}</DialogTitle>
          </DialogHeader>
          {choices.isError ? (
            <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  return (
    <NewEnvironmentDialog
      owner={name}
      session={{
        sessionId,
        choices: choices.data,
        saving: slot.holder !== null,
        submit,
      }}
      onClose={() => {
        if (!slot.isHeld()) onClose();
      }}
    />
  );
}
