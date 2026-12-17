import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadErrorText, visibilityParentKey } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useState } from "react";

import { useMediaQuery } from "../hooks/useMediaQuery";
import { ComposerHandleContext, useComposerHandleContext } from "../composerHandleContext";
import {
  useThreadSplit,
  closeSplit,
  routeSplit,
  opposite,
  splitQuery,
  SplitPaneContext,
  useSplitPane,
  type Side,
} from "../threadSplitStore";
import { cn } from "../lib/utils";
import { SplitControls } from "./chat/ChatHeader";
import ChatView from "./ChatView";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { useComposerDraftStore } from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread) in the shell
 * rows until the route leaves it, so every reader of its shell row finds it.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

/**
 * The load error of an unloaded thread, or null. Each retry clears the error while it runs, so
 * the failure stays until a retry succeeds or the thread changes.
 */
export function useThreadLoadFailure(
  threadRef: ScopedThreadRef | null,
  renderState: ThreadRouteRenderState,
  error: Option.Option<string>,
): string | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [last, setLast] = useState<{ key: string; error: string } | null>(null);
  const next =
    renderState === "failed" && key !== null && Option.isSome(error)
      ? last?.key === key && last.error === error.value
        ? last
        : { key, error: error.value }
      : renderState === "loading" && last?.key === key
        ? last
        : null;
  if (next !== last) setLast(next);
  return next?.error ?? null;
}

type ViewProps = { target: ThreadRouteTarget; background?: boolean };

export function ThreadRouteView({ target, background = false }: ViewProps) {
  const navigate = useNavigate();
  const wide = useMediaQuery(splitQuery);
  const { pair: stored, single, drop } = useThreadSplit();
  const pair =
    stored && wide && target.kind === "server" ? routeSplit(stored, target.threadRef) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expose the router's committed pane to the sidebar and its drag sensor
  useLayoutEffect(() => {
    if (pair !== stored) {
      if (pair) useThreadSplit.setState({ pair });
      else closeSplit(stored?.active);
    }
  }, [pair, stored]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar outlives the thread routes
  useLayoutEffect(() => () => closeSplit(), []);
  const sides: Side[] = pair ? ["left", "right"] : [stored?.active ?? single];
  return sides.map((side) => {
    const passive = !!pair && side !== pair.active;
    const focus = (next: Side) => {
      if (!pair || next === pair.active) return Promise.resolve();
      return navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(pair[next]),
        replace: true,
      });
    };
    const pane = pair
      ? {
          side,
          passive,
          maximized: pair.maximized,
          close: () => {
            const keep = opposite(side);
            if (passive) closeSplit(keep);
            else
              void focus(keep).then(() => {
                if (useThreadSplit.getState().pair?.active === keep) closeSplit(keep);
              });
          },
          toggle: () => {
            useThreadSplit.setState({ pair: { ...pair, maximized: !pair.maximized } });
            void focus(side);
          },
        }
      : null;
    return (
      <SplitPaneContext key={side} value={pane}>
        <ThreadPane
          target={pair && passive ? { kind: "server", threadRef: pair[side] } : target}
          background={background}
          side={side}
          highlight={drop !== null && (!pair || pair.maximized || drop === side)}
          activate={() => {
            void focus(side);
          }}
        />
      </SplitPaneContext>
    );
  });
}

/**
 * Unkeyed so navigating between server threads reuses one ChatView. Rendered by the `_chat`
 * layout, since an element only survives a route swap when the same parent renders it. Draft
 * promotion runs in the draft store; this only follows the redirect it leaves behind.
 * `background` keeps the thread mounted, inert and in place under Settings or Usage.
 */
function ThreadPane({
  target,
  background = false,
  side,
  highlight,
  activate,
}: ViewProps & { side: Side; highlight: boolean; activate: () => void }) {
  const pane = useSplitPane();
  const globalComposer = useComposerHandleContext();
  const passive = pane?.passive ?? false;
  const hidden = !!pane?.maximized && passive;
  const activatePane = (event: React.SyntheticEvent) => {
    if (
      passive &&
      !background &&
      !hidden &&
      !(event.target as Element).closest("[data-split-controls]")
    )
      activate();
  };
  const navigate = useNavigate();
  // Matches still name the thread being left while a navigation away from it loads.
  const navigating = useRouterState({ select: (state) => state.isLoading });
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    draftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === draftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(serverThreadRef, bootstrapComplete && unlistedThreadRef !== null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // Cached detail can predate a tag or an archive, so while hiding an off-shell thread opens only
  // as the child of a loaded, visible parent (lineage never changes); anything else stays closed.
  const offShellBlocked =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    environmentUnreachable,
  });
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending file drops and navigates the router home once a server thread is confirmed missing
  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete) {
      return;
    }
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } = useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      // A navigation under way, such as archive opening the project's draft, is not replaced.
      if (!background && !passive && !navigating) {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [passive, background, bootstrapComplete, navigate, navigating, renderState, target]);

  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      redirect = <Navigate to="/" replace />;
    }
  } else if (renderState === "unreachable") {
    view = <UnreachableEnvironmentState />;
  } else if (hiddenByTagFilter) {
    redirect = <Navigate to="/" replace />;
  } else if (loadFailure !== null) {
    view = <ThreadLoadFailedState error={loadFailure} />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  const gone = passive && (redirect !== null || (bootstrapComplete && renderState === "missing"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release an unavailable companion without redirecting the focused route
  useEffect(() => {
    if (gone) closeSplit(opposite(side));
  }, [gone, side]);
  return (
    <SidebarInset
      className={cn("h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh", hidden && "hidden")}
      data-thread-pane={side}
      data-pane-active={!passive}
      inert={background || hidden}
      onPointerDownCapture={activatePane}
      onFocusCapture={activatePane}
    >
      <ComposerHandleContext value={passive ? null : globalComposer}>
        <BackgroundThreadContext value={background || passive}>
          <HiddenThreadContext value={background || hidden}>{view}</HiddenThreadContext>
        </BackgroundThreadContext>
      </ComposerHandleContext>
      {pane && !pane.maximized && side === "right" ? (
        <div className="pointer-events-none absolute inset-y-0 left-0 z-30 w-px bg-border" />
      ) : null}
      {pane && !pane.maximized && !passive ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-primary/50" />
      ) : null}
      {pane && (renderState === "unreachable" || loadFailure !== null || view === null) ? (
        <div className="absolute top-2 left-1/2 z-30 -translate-x-1/2">
          <SplitControls />
        </div>
      ) : null}
      {highlight ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-1 z-40 rounded-lg border-2 border-primary/50 bg-primary/10",
            (!pane || pane.maximized) && "left-1/2",
          )}
        />
      ) : null}
      {background || passive ? null : redirect}
    </SidebarInset>
  );
}

function ThreadLoadFailedState({ error }: { error: string }) {
  const messages = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Could not load this thread</T>
        </EmptyTitle>
        <EmptyDescription>{threadErrorText(error, messages)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
