import { useCallback, useRef, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { disposingForIdentityTeardown } from "@/stores/chats/chat-session-store";
import { disposeAllTerminalSessions } from "@/lib/registries/terminal-session-registry";
import { disposeAllOpenEpicSessions } from "@/lib/registries/epic-session-registry";
import { clearSessionCreatedEpics } from "@/lib/epics/session-created-epics";
import { clearLandedInitialChats } from "@/lib/epics/landed-initial-chats";
import { clearNewTaskOpenings } from "@/stores/epics/initial-chat-handoff-store";
import { clearComposerFocusHandover } from "@/lib/composer/composer-focus-handover";
import { clearOpeningSends } from "@/stores/sandboxes/opening-send-store";
import { clearNewTaskBots } from "@/lib/bots-in-tasks/new-task-bot";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { forgetLocalDiscovery } from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { useSoundtrackStore } from "@/stores/soundtrack/soundtrack-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { clearSandboxPageRequest } from "@/stores/sandboxes/sandbox-page-request-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { dismissRetainedDraftToasts } from "@/lib/toast/retained-draft-toasts";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { retireOnboardingReminder } from "@/lib/toast/onboarding-reminder-toast";
import { clearImagePathForIdentityTeardown } from "@/lib/attachments/image-path-identity-teardown";
import { clearAllBrowserPeekFrames } from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";

/**
 * Renderer-side bridge that disposes every live Epic, chat, and terminal
 * session whenever the authenticated identity changes - sign-out, user-switch,
 * or a token expiry that lands the user back on the signed-out auth surface.
 *
 * The teardown is deliberately whole-registry: even resources the new identity
 * also has access to must be re-acquired so the next snapshot and chat
 * subscription land fresh. Without this, prior-user Y.Doc bytes, unsynced
 * edits, last-focused state, and live chat/terminal stream state would leak into the next session.
 */
export interface EpicSessionLifecycleBridgeProps {
  readonly children: ReactNode;
}

export function EpicSessionLifecycleBridge(
  props: EpicSessionLifecycleBridgeProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const lastSignedInUserId = useRef<string | null>(null);

  const onTransition = useCallback((transition: AuthIdentityTransition) => {
    if (transition.kind === "signedIn") {
      lastSignedInUserId.current = transition.userId;
      return;
    }
    const outgoingIdentity = lastSignedInUserId.current;
    if (transition.kind === "userSwitched") {
      lastSignedInUserId.current = transition.userId;
    } else {
      lastSignedInUserId.current = null;
    }
    // The whole teardown runs with the cross-account prompt handoff
    // suppressed. A disposing chat session otherwise writes its unrecorded
    // prompt into the prompt stash - one global IndexedDB database, no
    // per-account partition - so the outgoing account's text would be waiting
    // in the next account's composer. That is the same leak this bridge
    // already closes for the retained-draft TOAST at the bottom of this
    // function, by the same argument; the durable copy has to go the same way.
    //
    // Wrapping everything, not just `disposeAllChatSessions`, because an epic
    // session going down here takes its chat sessions with it.
    disposingForIdentityTeardown(() => {
      clearAllBrowserPeekFrames();
      disposeAllOpenEpicSessions();
      disposeAllChatSessions();
      disposeAllTerminalSessions();
      // Draft mirrors are renderer-local and can contain an unflushed writer
      // or a pre-create request. Flush/abort them with the outgoing identity;
      // durable drafts remain governed by the existing per-window source.
      draftRuntimeRegistry.teardown();
      // Retire every Query-bound writer and editor owner with the outgoing
      // identity. Dirty text remains recoverable in this window's journal,
      // partitioned by the outgoing immutable auth subject.
      void fileEditRuntimeRegistry.teardown();
      // Drop the "created this session" markers so a new identity's persisted
      // tabs are reconciled normally instead of being protected by the prior
      // identity's create markers.
      clearSessionCreatedEpics();
      clearLandedInitialChats();
      clearNewTaskBots();
      clearNewTaskOpenings();
      clearOpeningSends();
      clearComposerFocusHandover();
      // An agent started for a draft runs as the outgoing account.
      closeAllNewChatPrestarts();
      // A released computer this window remembered was the outgoing person's.
      processReleasedHosts.forgetAll();
      // `forgetAll` above resets only the per-person marks, not the per-host
      // instance map, so a local host's discovery state (its ticket, its
      // waiters, its socket) would otherwise be adopted by the incoming
      // account's first subscription on the same host id.
      forgetLocalDiscovery();
      // Settings selections and pending entries are cleared, and the
      // incoming account's restored, by the Environment pick bridge, in the
      // auth store's own update: a reset here, after that restore, would
      // erase it.
      // The shared watch pick — the one host the usage gauge and the resource
      // monitor READ — is a host id on the same account-owned terms, and it
      // PERSISTS: left standing it survives the restart into the next sign-in
      // and opens both surfaces on a `vanished` host the new account has never
      // seen. Same rule, same `null`-means-follow default. Each surface's own
      // habits (the popover's tab and size, the panel's ordering) stay: those
      // are window habits, not account facts.
      useWatchHostStore.getState().setScopedHostId(null);
      // The Add-host dialog is module-level too, and it carries more than a
      // boolean: `knownHostIds` is the snapshot the arrival watcher diffs
      // against to decide which machine is NEW. Left standing across a switch
      // it reopens for account B unasked, holding account A's fleet — so a
      // host B already owns is absent from that snapshot and gets announced as
      // the machine that just connected.
      useAddHostDialogStore.getState().closeDialog();
      // The Providers deep-link intent is the third module-level store on this
      // boundary, and the most dangerous of them: `focusTargetHostId` names account
      // A's machine and `startSignIn` asks Providers to begin a sign-in flow
      // the moment it consumes the intent. Left armed, account B's Providers
      // could select A's host id and then run A's pending profile sign-in on
      // whichever host B lands on. `clearFocusHarnessId` drops the harness,
      // host, profile and sign-in flag together; the tab half is separate.
      useProvidersFocusStore.getState().clearFocusHarnessId();
      useProvidersFocusStore.getState().clearFocusTab();
      // A link's environment is one the outgoing account may see.
      useConnectorLinkStore.getState().clear();
      // The move dialogs are module-level too, and each names the outgoing
      // account's computer: the review holds the host and where it goes, the
      // progress dialog the team name, plan and generation of a move that
      // account committed, the sheet the host it asked about. Left standing, account B would read "Moving Studio
      // to Acme", possibly Done. The kept-Local answers stay: they are stored
      // per account.
      useOnePlanMoveStore.getState().close();
      useMoveProgressDialogStore.getState().closeDialog();
      useMoveSheetStore.getState().closeSheet();
      useTaskMoveDialogStore.getState().reset();
      // A composer's staged sandbox names the outgoing account's
      // configuration, its create key and the host it made; account B would
      // otherwise send into A's team or resubmit A's create. A send's stage
      // stays, for its own account's driver alone, like the send below.
      useStagedSandboxStore.getState().clearAll();
      // A message sent to a sandbox is the outgoing account's. Delivered, its
      // ready line goes. Undelivered, it is the message's only copy: it stays
      // for its own account, whose driver alone takes it up. A dispatch keeps
      // its exact request independently of the cleared stage and resumes only
      // for that account; only an undispatched orphan can return to a draft.
      // Handed to a composer here, the next account's drafts would carry it.
      usePendingSandboxSendStore.getState().clearDelivered();
      // So does a terminal a sandbox row asked the landing panel for: account
      // B's panel would otherwise open one on A's sandbox.
      useLandingPanelStore.getState().clearTerminalRequest();
      // A request for a sandbox's page is answered at the app root and the
      // Sandboxes page's store holds a team selection and a pending reveal:
      // account B would otherwise see a dialog about A's sandbox and A's team
      // on the page.
      clearSandboxPageRequest();
      resetSandboxesPage();
      // A last-copy draft toast is minted with NO duration, and the app-level
      // `<Toaster />` is mounted outside this tree - so it is the one piece of
      // renderer state that survives everything disposed above and keeps the
      // outgoing account's message on screen for whoever signs in next. Scoped
      // to this boundary only: a chat or epic closing must NOT take it down,
      // because the text it holds is still the user's only copy.
      dismissRetainedDraftToasts();
      // The signals bridge goes down with the session, so the music would go on
      // sounding the outgoing account's last signals. The wish stays: it is
      // this device's, and comes back on the next account's first gesture.
      useSoundtrackStore.getState().disable();
      // The move reminder survives navigation, but its host belongs to the
      // outgoing identity. Retire the toast and any retained action callback.
      retireOnboardingReminder();
      // The first task's guide lists the outgoing account's imported tasks.
      useFirstTaskGuideStore.getState().prepare();
      // Chat/artifact blob-cache keys omit the account. Drop in-memory
      // maps so remount grace cannot join the outgoing fetch, then drop
      // the outgoing IndexedDB partition.
      void clearImagePathForIdentityTeardown(outgoingIdentity);
    });
  }, []);

  useAuthIdentityTransition(status, userId, onTransition);

  return <>{props.children}</>;
}
