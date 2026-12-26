import { useMakeThreadIndependent } from "../hooks/useMakeThreadIndependent";
import {
  openBeside,
  splitQuery,
  splitDropSide,
  useThreadSplit,
  type Side,
} from "../threadSplitStore";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { planFolderThreadReorder } from "@t3tools/client-runtime/state/thread-sort";
import {
  arrangeGroupedThreads,
  arrangeNamedThreadGroups,
  namedThreadGroupForKey,
  partitionCrossFolderThreadGroups,
  singleEnvironmentIdForThreadKeys,
  sliceNamedThreadGroupBlocks,
  threadGroupEnvironmentId,
  threadKeyEnvironmentId,
  type NamedThreadGroup,
  type NamedThreadGroupBlock,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { m } from "../i18n/messages";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { type EnvironmentId, type ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  closestCenter,
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxThreadSortKey,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  deriveThreadListShelves,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveOlderSettledScopes,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeThreadSortKey, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  isGroupedThreadLineage,
  ProjectId,
  type ScopedThreadRef,
  type ThreadGroupingRejection,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";

import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderPlusIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import { SidebarAgentsSection } from "./sidebar/SidebarAgentsSection";
import { usePrimaryAgentThreadKeys } from "../agents/useAgents";
import {
  buildProjectGroups,
  groupIconFallbacks,
  memberIconFallbacks,
  pickableProjectGroups,
  selectGroupDefaultProject,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScopeKeys,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, type SidebarProjectGroup, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  threadMoveToProjectTargets,
  useAcknowledgeThreadWoke,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/newThreadContext";
import { useClientSettings } from "../hooks/useSettings";
import { useSyncedProjectOrder } from "../hooks/useSyncedProjectOrder";
import { useSyncedThreadGroups } from "../hooks/useSyncedThreadGroups";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { openThreadWorkspaceDialog, readCanMoveThreadWorkspace } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn, randomUUID } from "~/lib/utils";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import { ProjectRowActions } from "./ProjectComboboxRow";
import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  MOVE_TO_PROJECT_PREFIX,
  THREAD_GROUP_ADD_PREFIX,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import {
  applySidebarThreadDrop,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  ADD_PROJECT_SCOPE_ITEM_VALUE,
  filterSidebarProjectScopeItems,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  arrangeFoldersInProjectGroups,
  shownProjectGroupFolders,
  resolveContextDragThreadKeys,
  groupChildThreadsByParent,
  planProjectFolderDrop,
  planSidebarThreadDrop,
  sidebarSiblingOrder,
  resolveProjectFolderDropTargetAtY,
  type SidebarProjectFolderRect,
  reduceSidebarProjectScopeMenuState,
  resolveAdjacentThreadId,
  resolveSidebarGroupRowPresentation,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  sortThreadsForSidebar,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  isSidebarGroupDropBand,
  restrictBelowSidebarLabel,
  resolveSidebarGroupDropCandidate,
  resolveThreadEdge,
  resolveActiveGroupEdge,
  namedMemberAssignments,
  distinctMemberSlots,
  type SidebarGroupRowRect,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { Button } from "./ui/button";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  useComboboxFilter,
} from "./ui/combobox";
import { SidebarContent, useSidebarMobile } from "./ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import {
  SidebarHeaderIconButton,
  SidebarThreadHeader,
  SidebarThreadSearchBar,
} from "./sidebar/SidebarThreadHeader";
import { TooltipScrollDismissArea } from "./ui/tooltip";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SidebarSearchResultRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  draftTerminalLabel,
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  PROJECT_FOLDER_DRAG_TYPE,
  SIDEBAR_FOLDER_ROW_PREFIX,
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  type ProjectGroupNameRequest,
  SidebarProjectGroupHeader,
  SidebarProjectGroupNameDialog,
} from "./sidebar/SidebarProjectGroups";
import {
  SidebarThreadGroupHeader,
  SidebarThreadGroupNameDialog,
  SidebarThreadSelectionBar,
  sidebarThreadGroupRowId,
  type ThreadGroupNameRequest,
} from "./sidebar/SidebarThreadGroups";
import {
  SidebarChildThreadRow,
  SidebarChildThreadsLine,
  SidebarChildThreadsToggle,
  SidebarThreadFamilyMount,
} from "./sidebar/SidebarChildThreads";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
};

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes, the queued-turn grace and the Working shelf's exit grace depend
  // on the clock, so the minute tick, the precise snooze-wake tick and the inbox
  // tracker's expiry version are inputs: a new key repartitions.
  readonly clockKey: string;
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

const NO_DRAGGED_ORDER: readonly string[] = [];
function resolveDraggedSettledOrder(
  drag: { readonly activeKey: string; readonly occurredAt: string },
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  settledThreads: readonly EnvironmentThreadShell[],
) {
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDER;
  return sortSettledThreads([
    ...settledThreads.filter((candidate) => threadShellKey(candidate) !== drag.activeKey),
    applySidebarThreadDrop(thread, "settled", drag.occurredAt),
  ]).map(threadShellKey);
}

/** Where a thread dragged inside its folder will land; zero height so rows do not shift. */
function SidebarFolderDropLine() {
  return (
    <li aria-hidden data-testid="sidebar-folder-drop-line" className="relative h-0 list-none">
      <span className="pointer-events-none absolute inset-x-1 -top-px h-0.5 rounded-full bg-primary" />
    </li>
  );
}

const FOLDER_RECT_STOP_TEST_IDS = new Set([
  "sidebar-pinned-projects-divider",
  "sidebar-project-group",
  "sidebar-project-group-ungrouped",
  "sidebar-thread-group-top",
]);

function collectSidebarProjectFolderRects(list: HTMLElement): SidebarProjectFolderRect[] {
  const rects: SidebarProjectFolderRect[] = [];
  const children = Array.from(list.children);
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!(child instanceof HTMLElement) || child.dataset.projectFolderKey === undefined) {
      i += 1;
      continue;
    }
    const headerRect = child.getBoundingClientRect();
    let bottom = headerRect.bottom;
    let j = i + 1;
    while (j < children.length) {
      const sibling = children[j];
      if (!(sibling instanceof HTMLElement)) {
        j += 1;
        continue;
      }
      if (
        sibling.dataset.projectFolderKey !== undefined ||
        (sibling.dataset.testid !== undefined &&
          FOLDER_RECT_STOP_TEST_IDS.has(sibling.dataset.testid))
      ) {
        break;
      }
      const parent =
        sibling.querySelector<HTMLElement>("[data-sidebar-parent]")?.dataset.sidebarParent;
      if (!parent || parent.startsWith("shelf:")) break;
      bottom = Math.max(bottom, sibling.getBoundingClientRect().bottom);
      j += 1;
    }
    rects.push({
      projectKey: child.dataset.projectFolderKey,
      pinned: child.dataset.pinned === "true",
      top: headerRect.top,
      bottom,
    });
    i = j;
  }
  return rects;
}

interface FolderOrderOverride {
  readonly projectKey: string;
  readonly order: readonly string[];
}

interface FolderMoveTarget {
  readonly folderKey: string;
  readonly projectId: ProjectId | null;
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
  // A folder drop shown until the server's order keys catch up with it.
  readonly folderOrderOverride: FolderOrderOverride | null;
  // The user's project groups; a closed group hides its folders from the row order too.
  readonly projectGroups: readonly SidebarProjectGroup[];
  readonly threadGroups: readonly NamedThreadGroup[];
  readonly collapsedThreadGroupIds: ReadonlySet<string>;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
    folderOrderOverride,
    projectGroups,
    threadGroups,
    collapsedThreadGroupIds,
  } = input;
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  // Folders already separate the work, so boring mode has no Working shelf.
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const arrangedFolderKeys = useUiStateStore((store) => store.arrangedFolderKeys);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend: folderGroups !== null,
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const {
    pinnedThreads: partitionedPinnedThreads,
    activeThreads: partitionedActiveThreads,
    workingThreads: partitionedWorkingThreads,
    snoozedThreads: partitionedSnoozedThreads,
    settledThreads: partitionedSettledThreads,
  } = partition;
  // Grouped threads nest under their parent inside the section the sort put them in.
  const groupDepthByThreadKey = new Map<string, number>();
  const groupParentKeyByKey = new Map<string, string>();
  // Named groups own the active rows' hierarchy, including old rows with a saved display parent.
  const members = new Set(threadGroups.flatMap((group) => group.threadKeys));
  const namedKeys = new Set(
    partitionedActiveThreads.map(threadShellKey).filter((key) => members.has(key)),
  );
  const groupParentKeyOf = (thread: EnvironmentThreadShell) => {
    if (!isGroupedThreadLineage(thread.lineage)) return null;
    const parent = scopedThreadKey(
      scopeThreadRef(thread.environmentId, thread.lineage.groupParentThreadId),
    );
    return namedKeys.has(threadShellKey(thread)) || namedKeys.has(parent) ? null : parent;
  };
  const nestGroupedThreads = (list: readonly EnvironmentThreadShell[]) => {
    const arranged = arrangeGroupedThreads({
      threads: list,
      keyOf: threadShellKey,
      parentKeyOf: groupParentKeyOf,
    });
    for (const [key, depth] of arranged.depthByKey) groupDepthByThreadKey.set(key, depth);
    for (const [key, parentKey] of arranged.parentKeyByKey) groupParentKeyByKey.set(key, parentKey);
    return arranged.threads;
  };
  const pinnedThreads = nestGroupedThreads(partitionedPinnedThreads);
  const activeThreads = nestGroupedThreads(partitionedActiveThreads);
  const workingThreads = nestGroupedThreads(partitionedWorkingThreads);
  const snoozedThreads = nestGroupedThreads(partitionedSnoozedThreads);
  const settledThreads = nestGroupedThreads(partitionedSettledThreads);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys,
    }),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    workingRouteThreadKey: routeRowThreadKey,
    parkedRouteThreadKey: shelfRouteThreadKey,
    settledLimit: settledVisibleCount,
    isListedSettled: olderSettledShelf.isListed,
    unloadedSettledCount: olderSettledShelf.unloadedCount(partition.visibleThreads),
  });
  useOlderSettledShelfGrowth(olderSettledShelf, shelves.listedSettledThreads);
  const {
    settledCount,
    hiddenSettledCount,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
  const folderKeyByProjectRef = new Map<string, string>();
  if (folderGroups !== null) {
    for (const group of folderGroups) {
      for (const ref of group.memberProjectRefs) {
        folderKeyByProjectRef.set(`${ref.environmentId}:${ref.projectId}`, group.projectKey);
      }
    }
  }
  const crossFolderPartition =
    folderGroups === null
      ? null
      : partitionCrossFolderThreadGroups({
          threads: activeThreads,
          keyOf: threadShellKey,
          folderKeyOf: (thread) =>
            folderKeyByProjectRef.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
          groups: threadGroups,
          collapsedGroupIds: collapsedThreadGroupIds,
          routeThreadKey: routeRowThreadKey,
        });
  const crossFolderThreadGroups = (crossFolderPartition?.crossFolderBlocks ?? []).map((block) => {
    if (!arrangedFolderKeys.includes(sidebarThreadGroupRowId(block.group.id))) return block;
    const sorted = sortThreadsForSidebar(block.threads);
    return {
      ...block,
      threads: sorted,
      visibleThreads: block.collapsed ? block.visibleThreads : sorted,
    };
  });
  const flatActiveBlocks =
    folderGroups !== null
      ? []
      : arrangeNamedThreadGroups({
          threads: activeThreads,
          keyOf: threadShellKey,
          groups: threadGroups,
          collapsedGroupIds: collapsedThreadGroupIds,
          routeThreadKey: routeRowThreadKey,
        });
  const flatActiveVisibleThreads =
    folderGroups !== null
      ? []
      : flatActiveBlocks.flatMap((block) =>
          block.kind === "thread" ? [block.thread] : block.visibleThreads,
        );
  const projectFolders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(
          folderGroups,
          crossFolderPartition!.remainingThreads,
          keepEmpty,
        ).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          // A folder the user arranged lists by saved order, so new messages do not move rows.
          const arranged = arrangedFolderKeys.includes(folder.group.projectKey);
          const keyOrdered = arranged ? sortThreadsForSidebar(folder.threads) : folder.threads;
          const override =
            folderOrderOverride?.projectKey === folder.group.projectKey
              ? folderOrderOverride.order
              : null;
          const keyOrder = keyOrdered.map(threadShellKey);
          const ordered =
            override === null
              ? keyOrdered
              : orderItemsByPreferredIds({
                  items: keyOrdered,
                  preferredIds: override,
                  getId: threadShellKey,
                });
          // Manual order can split a group; nesting after the sort keeps parent and child adjacent.
          const grouped = arrangeGroupedThreads({
            threads: ordered,
            keyOf: threadShellKey,
            parentKeyOf: groupParentKeyOf,
          });
          for (const [key, depth] of grouped.depthByKey) groupDepthByThreadKey.set(key, depth);
          for (const [key, parentKey] of grouped.parentKeyByKey) {
            groupParentKeyByKey.set(key, parentKey);
          }
          const rows = grouped.threads;
          const groupedBlocks = arrangeNamedThreadGroups({
            threads: rows,
            keyOf: threadShellKey,
            groups: threadGroups,
            collapsedGroupIds: collapsedThreadGroupIds,
            routeThreadKey: routeRowThreadKey,
          });
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open thread stays listed.
          const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
          const sliced = sliceNamedThreadGroupBlocks({
            blocks: groupedBlocks,
            keyOf: threadShellKey,
            folderCollapsed: collapsed,
            showAll,
            previewCount,
            routeThreadKey: routeRowThreadKey,
          });
          return {
            // The server's keys reached the dropped order, or the folder changed under it.
            overrideCaughtUp:
              override !== null &&
              (keyOrder.length !== override.length ||
                keyOrder.every((key, index) => key === override[index])),
            group: folder.group,
            collapsed,
            arranged,
            blocks: sliced.shownBlocks,
            threads: sliced.visibleThreads,
            allThreads: rows,
            hiddenThreads: sliced.hiddenThreads.length === 0 ? EMPTY_THREADS : sliced.hiddenThreads,
            canShowLess: sliced.canShowLess,
          };
        });
  const orderedThreads = [
    ...pinnedThreads,
    ...(projectFolders === null
      ? flatActiveVisibleThreads
      : [
          ...crossFolderThreadGroups.flatMap((block) => block.visibleThreads),
          ...arrangeFoldersInProjectGroups(projectFolders, projectGroups).flatMap((section) =>
            shownProjectGroupFolders(section, routeRowThreadKey).flatMap(
              (folder) => folder.threads,
            ),
          ),
        ]),
    ...visibleWorkingThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    threads,
    searchableThreads: [
      ...pinnedThreads,
      ...activeThreads,
      ...workingThreads,
      ...snoozedThreads,
      ...settledThreads,
    ],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    projectFolders,
    crossFolderThreadGroups,
    flatActiveBlocks,
    flatActiveVisibleThreads,
    folderOrderOverrideCaughtUp: projectFolders?.some((folder) => folder.overrideCaughtUp) ?? false,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleProjectFolderShowAll: (projectKey: string) =>
      setShowAllFolderKeys((current) => {
        const next = new Set(current);
        if (!next.delete(projectKey)) next.add(projectKey);
        return next;
      }),
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    groupDepthByThreadKey,
    groupParentKeyByKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
    pinnedKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
    ),
    activeKeysById: new Map([
      ...threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
      ...activeThreads.map(
        (thread) =>
          [
            threadShellKey(thread),
            workingShelfEnabled
              ? inboxThreadSortKey(thread, partition.inboxReturnAt(thread))
              : activeThreadSortKey(thread),
          ] as const,
      ),
    ]),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads,
    now: preciseNow,
    scopedProjectKeys,
    delegatedUnderParent,
    snoozeEnvironmentIds: serverConfigs,
    settlementEnvironmentIds: serverConfigs,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) return null;
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? projected
                : { ...projected, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? partition.activeThreads
        : orderItemsByPreferredIds({
            items: partition.activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    visibleThreads: partition.visibleThreads,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      (optimisticDrop.section === "pinned" ? thread.pinOrderKey : thread.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups() {
  const gt = useGT();
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        (project) => [`${project.environmentId}:${project.projectId}`, group.displayName] as const,
      ),
    ),
  );
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  // Built from projects alone, not the sidebar's groups, which are rebuilt on every thread update
  // and would hand every row new arrays.
  const projectIconFallbacksByKey = new Map(
    buildProjectGroups({
      projects,
      settings: groupingSettings,
      preferredEnvironmentId: primaryEnvironmentId,
      groupScratchProjects: true,
    }).flatMap((group) => {
      const members = group.members.map((member) => member.project);
      return members.flatMap((member) => {
        const fallbacks = memberIconFallbacks(members, group.representative, member);
        return fallbacks.length > 0
          ? [[`${member.environmentId}:${member.id}`, fallbacks] as const]
          : [];
      });
    }),
  );
  const projectScopeItems = [
    { value: ADD_PROJECT_SCOPE_ITEM_VALUE, label: gt`Add project` },
    { value: "all", label: gt`All projects` },
    ...pickableProjectGroups(projectGroups).map((project) => ({
      value: project.projectKey,
      label: project.displayName,
    })),
  ];
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
    projectScopeItems,
  };
}

function ProjectScopeRowIcon(props: { isSelected: boolean; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
    projectScopeItems: lookupProjectScopeItems,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    turnThreadIntoProject,
    moveThreadToProject,
    reorderPinnedThread,
    reorderActiveThread,
    setThreadParent,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const independent = useMakeThreadIndependent();
  const [draggedChild, setDraggedChild] = useState<EnvironmentThreadShell | null>(null);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const reorderProjects = useUiStateStore((store) => store.reorderProjects);
  const saveProjectOrder = useSyncedProjectOrder();
  const [folderDrag, setFolderDrag] = useState<{
    readonly key: string;
    readonly overKey: string | null;
  } | null>(null);
  const folderDragRef = useRef<{
    readonly key: string;
    readonly overKey: string | null;
  } | null>(null);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useAcknowledgeThreadWoke();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  const projectScopeFilter = useComboboxFilter();
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);
  const highlightedProjectScopeKeyRef = useRef<string | null>(null);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const [folderOrderOverride, setFolderOrderOverride] = useState<FolderOrderOverride | null>(null);
  // Keep the visible insertion line separate from the underlying sort anchor.
  type ActiveEdge = { targetKey: string; after: boolean; overKey: string | null };
  const [activeEdge, setActiveEdge] = useState<ActiveEdge | null>(null);
  // Fork: the other folder a dragged folder row would move into; null projectId means it can't.
  const [folderMoveTarget, setFolderMoveTarget] = useState<FolderMoveTarget | null>(null);
  const setFolderArranged = useUiStateStore((store) => store.setFolderArranged);
  const arrangedFolderKeys = useUiStateStore((store) => store.arrangedFolderKeys);
  const threadChildrenExpandedById = useUiStateStore((store) => store.threadChildrenExpandedById);
  const projectGroupsLocal = useUiStateStore((store) => store.projectGroups);
  const setProjectGroupCollapsed = useUiStateStore((store) => store.setProjectGroupCollapsed);
  const moveProjectToGroup = useUiStateStore((store) => store.moveProjectToGroup);
  const deleteProjectGroup = useUiStateStore((store) => store.deleteProjectGroup);
  const [groupNameRequest, setGroupNameRequest] = useState<ProjectGroupNameRequest | null>(null);
  const threadGroupsLocal = useUiStateStore((store) => store.threadGroups);
  const collapsedThreadGroupIdsList = useUiStateStore((store) => store.collapsedThreadGroupIds);
  const toggleThreadGroupCollapsed = useUiStateStore((store) => store.toggleThreadGroupCollapsed);
  const { editThreadGroups: persistGroupEdit, canEditThreadGroupEnvironment } =
    useSyncedThreadGroups();
  const [threadGroupNameRequest, setThreadGroupNameRequest] =
    useState<ThreadGroupNameRequest | null>(null);
  const setThreadChildrenExpanded = useUiStateStore((store) => store.setThreadChildrenExpanded);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const [scrollActiveSearchResult, setScrollActiveSearchResult] = useState(true);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    readonly groupTargetKey: string | null;
    readonly groupTargetRejection: ThreadGroupingRejection | null;
    readonly contextDrag: boolean;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  // Row rects captured when the drag starts: the sorting preview moves rows under the pointer,
  // so the group band must read the row where the drag began, not the shifted one.
  const [leavingGroup, setLeavingGroup] = useState(false);
  const [joinGroup, setJoinGroup] = useState<NamedThreadGroup | null>(null);
  const joinGroupRef = useRef<NamedThreadGroup | null>(null);
  const leaveGroupRef = useRef(false);
  const folderReleaseRef = useRef<ActiveEdge | null>(null);
  const rowScrollRef = useRef<{
    viewport: Element;
    top: number;
    detach: () => void;
    point: { x: number; y: number } | null;
  } | null>(null);
  const groupRowRectsRef = useRef<ReadonlyArray<SidebarGroupRowRect> | null>(null);
  // Fork: the dragged folder row and its folder, for moving a thread into another project.
  // Null outside project folders.
  const folderMoveRef = useRef<{
    readonly activeKey: string;
    readonly sourceFolderKey: string;
    highlightKey: string | null;
  } | null>(null);
  const folderMoveReleaseRef = useRef<FolderMoveTarget | null>(null);
  // Decided at the release point: the sensor finishes (and clears the drag state) before
  // dnd-kit reports the drop, so the decision cannot be recomputed there.
  const groupReleaseRef = useRef<{
    readonly key: string;
    readonly rejection: ThreadGroupingRejection | null;
  } | null>(null);
  // The pointer sensor's callbacks are created at activation; they read current state from here.
  const dragStateRef = useRef(dragState);
  const contextDragKeyRef = useRef<string | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = () => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  };
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = (keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const chosenScopeProjectKeys =
    chosenProjectGroups.length === 0
      ? null
      : new Set(
          chosenProjectGroups.flatMap((project) =>
            project.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
        );
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const isThreadSearchExpanded = threadSearchOpen || isSearchingThreads;
  const handleToggleThreadSearch = () => {
    if (isThreadSearchExpanded) {
      if (isSearchingThreads) {
        threadSearchInputRef.current?.focus();
      } else {
        setThreadSearchOpen(false);
      }
      return;
    }
    setThreadSearchOpen(true);
  };
  const threads = useQuietThreadShells(isSearchingThreads);
  const agentThreadKeys = usePrimaryAgentThreadKeys();
  const visibleSidebarThreads = isSearchingThreads
    ? threads
    : threads.filter((thread) => {
        if (agentThreadKeys.has(threadShellKey(thread))) return false;
        const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
        return project?.isAgents !== true;
      });
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? visibleSidebarThreads
      : visibleSidebarThreads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const childThreadsByParentKey = groupChildThreadsByParent(threads);
  const allThreadByKey = new Map(
    threads.map((thread) => [threadShellKey(thread), thread] as const),
  );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = (key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  // Pinning from a row keeps rows in place while the menu is open.
  const projectScopeItems = useOrderWhileOpen(
    lookupProjectScopeItems,
    (item) => item.value,
    projectScopeMenuState.open,
  );
  const selectedProjectScopeItem =
    projectScopeKeys.length > 1
      ? null
      : (projectScopeItems.find((item) => item.value === (projectScopeKeys[0] ?? "all")) ??
        projectScopeItems.find((item) => item.value === "all")!);
  const filteredProjectScopeItems = filterSidebarProjectScopeItems({
    items: projectScopeItems,
    query: projectScopeMenuState.query,
    matches: (item, query) =>
      projectScopeFilter.contains(item, query, (candidate) => candidate.label),
  });
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          connectedEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const threadSearch = useThreadSearch(connectedEnvironmentIds, threadSearchQuery, {
    ...(scopedProjectGroups.length === 0
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(scopedProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const {
    canPinProjectGroup: canPinProject,
    setProjectGroupPinned,
    toggleProjectGroupPin,
  } = useProjectPin();
  const handleProjectSettings = useStableCallback(
    (
      event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
      projectGroup: SidebarProjectSnapshot,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      suppressNextScopeChangeRef.current = true;
      dispatchProjectScopeMenu({ type: "project-settings-opened" });
      openProjectSettings(projectGroup);
    },
  );
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(scopeProjectRef(target.environmentId, target.id));
  });
  const handleToggleProjectFolderPin = useStableCallback((group: SidebarProjectSnapshot) => {
    toggleProjectGroupPin(group);
  });
  const updateFolderDrag = (
    next: { readonly key: string; readonly overKey: string | null } | null,
  ) => {
    folderDragRef.current = next;
    setFolderDrag((current) =>
      current?.key === next?.key && current?.overKey === next?.overKey ? current : next,
    );
  };
  const folderReorderDragStart = useStableCallback((group: SidebarProjectSnapshot) =>
    updateFolderDrag({ key: group.projectKey, overKey: null }),
  );
  const folderReorderDragEnd = useStableCallback(() => updateFolderDrag(null));
  const folderReorder = {
    onDragStart: folderReorderDragStart,
    onDragEnd: folderReorderDragEnd,
  };
  const hasProjectFolderDrag = (event: ReactDragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes(PROJECT_FOLDER_DRAG_TYPE);
  const resolveFolderDragTarget = (draggedKey: string, event: ReactDragEvent<HTMLElement>) => {
    if (threadListRef.current !== null && (event.clientX !== 0 || event.clientY !== 0)) {
      const rects = collectSidebarProjectFolderRects(threadListRef.current);
      if (rects.length > 0) {
        return resolveProjectFolderDropTargetAtY(rects, draggedKey, event.clientY);
      }
    }
    return (
      (event.target instanceof Element ? event.target : null)?.closest<HTMLElement>(
        "li[data-project-folder-key]",
      )?.dataset.projectFolderKey ?? null
    );
  };
  const handleFolderListDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!manualProjectOrder || !hasProjectFolderDrag(event)) return;
    const drag = folderDragRef.current;
    if (drag === null) return;
    const targetKey = resolveFolderDragTarget(drag.key, event);
    const accepts =
      targetKey !== null && planProjectFolderDrop(projectGroups, drag.key, targetKey) !== null;
    updateFolderDrag({ key: drag.key, overKey: accepts ? targetKey : null });
    if (!accepts) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };
  const handleFolderListDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasProjectFolderDrag(event)) return;
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    const drag = folderDragRef.current;
    if (drag !== null && drag.overKey !== null) {
      updateFolderDrag({ key: drag.key, overKey: null });
    }
  };
  const handleFolderListDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!manualProjectOrder || !hasProjectFolderDrag(event)) return;
    const drag = folderDragRef.current;
    updateFolderDrag(null);
    if (drag === null) return;
    const targetKey = resolveFolderDragTarget(drag.key, event) ?? drag.overKey;
    if (targetKey === null) return;
    const plan = planProjectFolderDrop(projectGroups, drag.key, targetKey);
    if (plan === null) return;
    event.preventDefault();
    reorderProjects(plan.currentOrder, plan.draggedKeys, plan.targetKeys);
    saveProjectOrder(useUiStateStore.getState().projectOrder);
    // Dropping among another group's folders moves the folder into that group.
    const targetGroup = projectGroupsLocal.find((candidate) =>
      candidate.projectKeys.includes(targetKey),
    );
    moveProjectToGroup(drag.key, targetGroup?.id ?? null);
  };
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              ...(arrangedFolderKeys.includes(group.projectKey)
                ? [{ id: "sort-by-latest", label: gt`Sort threads by latest message` }]
                : []),
              ...projectGroupsLocal.flatMap((projectGroup) =>
                projectGroup.projectKeys.includes(group.projectKey)
                  ? [
                      {
                        id: "ungroup",
                        label: gt`Remove from ${{ group: projectGroup.name }}`,
                      },
                    ]
                  : [
                      {
                        id: `move-to-group:${projectGroup.id}`,
                        label: gt`Move to ${{ group: projectGroup.name }}`,
                      },
                    ],
              ),
              { id: "new-group", label: gt`New group…` },
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "sort-by-latest":
            setFolderArranged(group.projectKey, false);
            return;
          case "ungroup":
            moveProjectToGroup(group.projectKey, null);
            return;
          case "new-group":
            setGroupNameRequest({ kind: "create", projectKey: group.projectKey });
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
          default:
            if (clicked.value?.startsWith("move-to-group:")) {
              moveProjectToGroup(group.projectKey, clicked.value.slice("move-to-group:".length));
            }
        }
      })();
    },
  );
  const handleProjectGroupContextMenu = useStableCallback(
    (
      projectGroup: SidebarProjectGroup,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "rename", label: gt`Rename group` },
              { id: "delete", label: gt`Delete group`, destructive: true },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        if (clicked.value === "rename") {
          setGroupNameRequest({
            kind: "rename",
            groupId: projectGroup.id,
            name: projectGroup.name,
          });
        } else if (clicked.value === "delete") {
          deleteProjectGroup(projectGroup.id);
        }
      })();
    },
  );
  // A display parent is independent of named membership. Clear it on explicit
  // membership changes so removing or dissolving a group cannot restore stale nesting.
  const editThreadGroups = async (edit: NamedThreadGroupEdit) => {
    const keys =
      edit.type === "delete"
        ? (useUiStateStore.getState().threadGroups.find((group) => group.id === edit.id)
            ?.threadKeys ?? [])
        : edit.type === "rename"
          ? []
          : edit.threadKeys;
    const linked = keys.flatMap((key) => {
      const thread = allThreadByKey.get(key);
      return thread && isGroupedThreadLineage(thread.lineage) ? [thread] : [];
    });
    if (linked.length && !checkThreadOperations(linked)) return false;
    for (const thread of linked) {
      const result = await setThreadParent(scopeThreadRef(thread.environmentId, thread.id), null);
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result))
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not remove thread from its group`,
              description:
                thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
            }),
          );
        return false;
      }
    }
    persistGroupEdit(edit);
    return true;
  };
  const handleThreadGroupContextMenu = useStableCallback(
    (
      threadGroup: NamedThreadGroup,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      if (!canEditThreadGroupEnvironment(threadGroupEnvironmentId(threadGroup))) return;
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "rename", label: gt`Rename thread group` },
              { id: "delete", label: gt`Ungroup`, destructive: true },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        if (clicked.value === "rename") {
          setThreadGroupNameRequest({
            kind: "rename",
            groupId: threadGroup.id,
            name: threadGroup.name,
          });
        } else if (clicked.value === "delete") {
          editThreadGroups({ type: "delete", id: threadGroup.id });
        }
      })();
    },
  );

  const {
    pinnedThreads,
    draggableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    crossFolderThreadGroups,
    flatActiveBlocks,
    flatActiveVisibleThreads,
    folderOrderOverrideCaughtUp,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys,
    threadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    groupDepthByThreadKey,
    groupParentKeyByKey,
    pinnedKeys,
    activeKeys,
    pinnedKeysById,
    activeKeysById,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
    folderOrderOverride,
    projectGroups: projectGroupsLocal,
    threadGroups: threadGroupsLocal,
    collapsedThreadGroupIds: new Set(collapsedThreadGroupIdsList),
  });
  if (folderOrderOverrideCaughtUp) setFolderOrderOverride(null);

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    return project && !project.isScratch ? project.title : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread
              ? threadSearchSubject(
                  thread,
                  searchProjectTitleOf(thread),
                  searchEnvironmentLabelOf?.(thread),
                )
              : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    { locked: searchHighlightKey !== null || threadSearch.isSettled },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchThreadList(searchCandidates, threadSearchQuery, new Set(messageOrder.keys), undefined, {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
      titleLimit: 50,
    });
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const searchHighlightIndex =
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey);
  const activeSearchResultIndex = Math.max(0, searchHighlightIndex);
  if (searchHighlightIndex < 0 && !scrollActiveSearchResult) {
    setScrollActiveSearchResult(true);
  }
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setScrollActiveSearchResult(true);
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  // Rows inside open folders, by the folder they sit in: a folder row reorders only there.
  const folderKeyByThreadKey = new Map(
    (projectFolders ?? []).flatMap((folder) =>
      folder.collapsed
        ? []
        : folder.threads.map(
            (thread) => [threadShellKey(thread), folder.group.projectKey] as const,
          ),
    ),
  );
  const folderDragData = {
    folderKeyByThreadKey,
    activeThreads,
    flatActiveBlocks,
    crossFolderThreadGroups,
    projectFolders,
    groupParentKeyByKey,
    threadGroupsLocal,
  };
  const folderDragDataRef = useRef(folderDragData);
  const threadByKeyRef = useRef(threadByKey);
  const allThreadByKeyRef = useRef(allThreadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = isSearchingThreads ? EMPTY_DRAFT_IDS : draftIds;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  // Open while the user opened it, or while one of them is the thread on screen.
  const threadChildrenExpanded = (
    threadKey: string,
    childThreads: readonly EnvironmentThreadShell[],
  ) =>
    threadChildrenExpandedById[threadKey] === true ||
    childThreads.some((child) => threadShellKey(child) === routeThreadKey);
  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const splitCurrent =
    useMediaQuery(splitQuery) && routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const openSplit = (ref: ScopedThreadRef, side: Side) => {
    if (!splitCurrent) return;
    const route = openBeside(splitCurrent, ref, side);
    if (route) void navigateToThread(route);
  };
  const splitTarget = (
    point: { x: number; y: number },
    threads: ReadonlyArray<ScopedThreadRef>,
  ) => {
    const thread = threads.length === 1 ? threads[0] : undefined;
    return splitCurrent && thread && scopedThreadKey(thread) !== routeThreadKey
      ? splitDropSide(point)
      : null;
  };

  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ threadRef, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ threadRef, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    navigateToThread(threadRef, { sidebarFileDropId: navigationId }).catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    setThreadSearchQuery("");
    setScrollActiveSearchResult(true);
    setSearchHighlightKey(null);
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && threadSearchResults.length === 0)
      useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (isTrailingDoubleClick(event.detail) && routeThreadKey === threadKey) {
      return;
    }
    navigateToThread(threadRef);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId));
      else void router.navigate({ to: "/" });
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptArchive = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    void (async () => {
      if (confirmThreadArchive) {
        const api = readLocalApi();
        if (!api) return;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(gt`Archive thread "${{ title }}"?`),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      let didArchive = false;
      const result = await archiveThread(threadRef, {
        onArchived: () => {
          didArchive = true;
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: didArchive
              ? gt`Thread archived, but navigation failed`
              : gt`Failed to archive thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. Keep the tree ref stable during the gesture.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = useStableCallback((node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  });

  // Folder rows reorder in their folder, move to another folder or drag out to the composer;
  // the list's section drop targets don't apply.
  const isContextDrag =
    projectFolders !== null ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    useThreadSplit.setState({ drop: null });
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    setJoinGroup(null);
    setLeavingGroup(false);
    groupRowRectsRef.current = null;
    rowScrollRef.current?.detach();
    rowScrollRef.current = null;
    setActiveEdge(null);

    folderMoveRef.current = null;
    setFolderMoveTarget(null);
    endThreadContextDrag();
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const keys = resolveContextDragThreadKeys({
      draggedKey: key,
      selectedKeys: useThreadSelectionStore.getState().selectedThreadKeys,
      shownKeys: threadByKeyRef.current,
      fromSearch: searchResultsListRef.current !== null,
    });
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  const inGroupGutter = (x: number) => {
    const key = contextDragKeyRef.current;
    const list = threadListRef.current;
    if (
      !key ||
      !list ||
      sectionByThreadKeyRef.current.get(key) !== "active" ||
      !namedThreadGroupForKey(folderDragDataRef.current.threadGroupsLocal, key)
    )
      return false;
    const bounds = list.getBoundingClientRect();
    return x >= Math.max(0, bounds.left - 24) && x < bounds.left;
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return (
      bounds !== undefined &&
      ((point.x < bounds.left && !inGroupGutter(point.x)) || point.x > bounds.right)
    );
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const trackListPoint = (point: { x: number; y: number }) => {
    const join = pointerInsideThreadList(point) ? namedGroupAt(point.y) : null;
    setJoinGroup(join);
    trackFolderMoveTarget(point.y, join);
    trackThreadTarget(point.y, join);
    setLeavingGroup(
      !join &&
        !folderMoveRef.current?.highlightKey &&
        pointerInsideThreadList(point) &&
        leavesNamedGroup(point),
    );
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    setDragState((current) =>
      current === null || current.contextDrag === contextDrag
        ? current
        : { ...current, contextDrag },
    );
    const drop = contextDrag ? splitTarget(point, contextDragThreads()) : null;
    if (useThreadSplit.getState().drop !== drop) useThreadSplit.setState({ drop });
    if (!contextDrag) {
      const scroll = dragScrollRef.current;
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
      }
      endThreadContextDrag();
      if (rowScrollRef.current) rowScrollRef.current.point = point;
      trackListPoint(point);
      return false;
    }
    setJoinGroup(null);
    setLeavingGroup(false);
    if (rowScrollRef.current) rowScrollRef.current.point = null;
    setFolderMoveTarget(null);
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    const threads = contextDragThreads();
    const side = splitTarget(point, threads);
    if (side && threads[0]) openSplit(threads[0], side);
    else dropThreadContext(point, threads);
    return true;
  };
  // The release point decides grouping, so dragging from a row's middle to its edge (or back)
  // after the last hover update still lands on what the user is pointing at.
  const handleThreadPointerDrop = (point: { x: number; y: number }) => {
    const droppedAsContext = dropThreadContextDrag(point);
    const inside = !droppedAsContext && pointerInsideThreadList(point);
    joinGroupRef.current = inside ? namedGroupAt(point.y) : null;
    if (joinGroupRef.current) return false;
    const moveKey = inside ? folderMoveKeyAt(point.y) : null;
    folderMoveReleaseRef.current = moveKey === null ? null : resolveFolderMoveTarget(moveKey);
    groupReleaseRef.current =
      !inside || folderMoveReleaseRef.current !== null ? null : resolveGroupDropCandidate(point.y);
    folderReleaseRef.current =
      inside && folderMoveReleaseRef.current === null && groupReleaseRef.current === null
        ? folderEdgeAt(point.y)
        : null;
    leaveGroupRef.current = inside && moveKey === null && leavesNamedGroup(point);
    return droppedAsContext;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: handleThreadPointerDrop,
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    folderDragDataRef.current = folderDragData;
    threadByKeyRef.current = threadByKey;
    allThreadByKeyRef.current = new Map(
      threads.map((thread) => [threadShellKey(thread), thread] as const),
    );
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
    dragStateRef.current = dragState;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    setActiveEdge(null);
    const activeSection = sectionByThreadKey.get(activeKey);
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight =
      (SIDEBAR_DRAG_LABEL_HEIGHT *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
      16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport && projectFolders === null && activeSection !== "working"
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + labelHeight * scale;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    const rowRects: SidebarGroupRowRect[] = [];
    for (const row of list?.querySelectorAll<HTMLElement>("li[data-thread-item]") ?? []) {
      const key = row.dataset.threadItem;
      if (key === undefined) continue;
      const rect = row.getBoundingClientRect();
      // The flat list inserts one label before pins and a second before active rows.
      // Autoscroll compensates for the labels, so include them in the captured content positions.
      const insertedHeight =
        dragScrollRef.current === null
          ? 0
          : labelHeight * (sectionByThreadKeyRef.current.get(key) === "pinned" ? 1 : 2);
      rowRects.push({ key, top: rect.top + insertedHeight, height: rect.height });
    }
    rowScrollRef.current?.detach();
    const onScroll = () => {
      const point = rowScrollRef.current?.point;
      if (point) trackListPoint(point);
    };
    viewport?.addEventListener("scroll", onScroll, { passive: true });
    rowScrollRef.current = viewport
      ? {
          viewport,
          top: viewport.scrollTop,
          point: null,
          detach: () => viewport.removeEventListener("scroll", onScroll),
        }
      : null;
    joinGroupRef.current = null;
    leaveGroupRef.current = false;
    groupRowRectsRef.current = rowRects;
    folderReleaseRef.current = null;
    groupReleaseRef.current = null;
    const sourceThread = threadByKeyRef.current.get(activeKey);
    const sourceFolder =
      folderDragDataRef.current.folderKeyByThreadKey.get(activeKey) ??
      (sourceThread &&
      folderDragDataRef.current.crossFolderThreadGroups.some((block) =>
        block.group.threadKeys.includes(activeKey),
      )
        ? projectGroupsRef.current.find((group) =>
            group.memberProjectRefs.some(
              (ref) =>
                ref.projectId === sourceThread.projectId &&
                ref.environmentId === sourceThread.environmentId,
            ),
          )?.projectKey
        : undefined);

    folderMoveRef.current = null;
    if (sourceFolder !== undefined) {
      folderMoveRef.current = {
        activeKey,
        sourceFolderKey: sourceFolder,
        highlightKey: null,
      };
    }
    folderMoveReleaseRef.current = null;
    setFolderMoveTarget(null);
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      groupTargetKey: null,
      groupTargetRejection: null,
      contextDrag: false,
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const hasCrossFolderThreadGroups = crossFolderThreadGroups.length > 0;
  // Subscribe to draft content only when an otherwise empty sidebar could toggle its empty state.
  const canShowEmptyState =
    !isSearchingThreads &&
    !hasProjectFolders &&
    !hasCrossFolderThreadGroups &&
    pinnedThreads.length + activeThreads.length + workingThreads.length + snoozedThreads.length ===
      0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const showEmptyState = useComposerDraftStore(
    (store) =>
      canShowEmptyState &&
      !Object.entries(store.draftThreadsByThreadKey).some(
        ([draftKey, session]) =>
          session.promotedTo == null &&
          (scopedProjectKeys === null ||
            scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)) &&
          (draftTerminalLabel(session, draftTerminalLabels) !== null ||
            composerDraftHasUserContent(store.draftsByThreadKey[draftKey])),
      ),
  );
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.map((thread) => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        return { kind: "thread", key, section };
      });
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasProjectFolders &&
      !hasCrossFolderThreadGroups &&
      pinnedThreads.length +
        activeThreads.length +
        workingThreads.length +
        snoozedThreads.length +
        settledCount ===
        0
    ) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    const pinnedRows = rowsOf(pinnedThreads, "pinned");
    items.push(...pinnedRows);
    items.push({ kind: "marker", marker: "pinned-divider" });
    const activeRows = rowsOf(
      projectFolders === null ? flatActiveVisibleThreads : activeThreads,
      "active",
    );
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...activeRows);
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    const settledRows = rowsOf(renderedSettledThreads, "settled");
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...settledRows);
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) => (item.kind === "thread" ? item.section + ":" + item.key : item.marker))
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind === "thread" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    threadGroupsLocal.map((group) => `${group.id}:${group.threadKeys.join(",")}`).join("\n"),
    collapsedThreadGroupIdsList.join(","),
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    showEmptyState,
    collapsedThreadGroupIdsList.join(","),
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey, listMotionRef, previousShelfLayoutKeyRef, shiftGuardRef]);
  // Fork: the project folder under the pointer, read from the live list so rows that appear,
  // leave or scroll during the drag still hit. Null over the dragged row's own folder.
  const folderMoveKeyAt = (pointerY: number): string | null => {
    const move = folderMoveRef.current;
    const list = threadListRef.current;
    if (move === null || list === null || !pointerYInsideThreadList(pointerY)) return null;
    const bounds = list.getBoundingClientRect();
    const folderOfRow = (row: HTMLElement | null | undefined): string | null => {
      const parent = row?.dataset.sidebarParent;
      if (parent === undefined) return null;
      if (parent.startsWith(SIDEBAR_FOLDER_ROW_PREFIX))
        return parent.slice(SIDEBAR_FOLDER_ROW_PREFIX.length);
      // A child row names its parent thread, whose row names the folder.
      return folderOfRow(
        list.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(parent)}"]`),
      );
    };
    for (const element of document.elementsFromPoint(bounds.left + bounds.width / 2, pointerY)) {
      if (!list.contains(element)) continue;
      const header = element.closest<HTMLElement>("li[data-project-folder-key]");
      const row = header
        ? null
        : (element.closest("li")?.querySelector<HTMLElement>("[data-sidebar-row]") ?? null);
      // The dragged row follows the pointer; look at what lies under it.
      if (row?.dataset.sidebarRow === move.activeKey) continue;
      const folderKey = header ? (header.dataset.projectFolderKey ?? null) : folderOfRow(row);
      return folderKey === move.sourceFolderKey ? null : folderKey;
    }
    // The 1px gaps between rows hit nothing; keep what the pointer was last over.
    return move.highlightKey;
  };
  const resolveFolderMoveTarget = (folderKey: string): FolderMoveTarget => {
    const thread = threadByKeyRef.current.get(folderMoveRef.current?.activeKey ?? "");
    const group = projectGroupsRef.current.find((entry) => entry.projectKey === folderKey);
    if (thread === undefined || group === undefined || !threadRuntimeCanArchive(thread.runtime)) {
      return { folderKey, projectId: null };
    }
    const targets = new Set(
      threadMoveToProjectTargets(scopeThreadRef(thread.environmentId, thread.id)).map(
        (target) => target.id,
      ),
    );
    // A folder can hold several checkouts; pick the one its new-thread button would.
    const project = selectGroupDefaultProject(
      group.memberProjects.filter(
        (member) => member.environmentId === thread.environmentId && targets.has(member.id),
      ),
    );
    return { folderKey, projectId: project?.id ?? null };
  };
  // dnd-kit reports dragover only when the row under the pointer changes; another folder's rows
  // are not drop targets, so the pointer itself drives this.
  const trackFolderMoveTarget = (pointerY: number, join: NamedThreadGroup | null) => {
    const folderKey = join ? null : folderMoveKeyAt(pointerY);
    const move = folderMoveRef.current;
    if (move !== null) {
      move.highlightKey = folderKey;
    }
    // Re-resolved on every move: a thread that stops running mid-drag becomes movable.
    const next = folderKey === null ? null : resolveFolderMoveTarget(folderKey);
    setFolderMoveTarget((current) =>
      current?.folderKey === next?.folderKey && current?.projectId === next?.projectId
        ? current
        : next,
    );
    if (folderKey === null) return;
    setDragState((current) =>
      current === null || current.groupTargetKey === null
        ? current
        : { ...current, groupTargetKey: null, groupTargetRejection: null },
    );
  };
  // The middle of another row in the same project makes the row a group parent, unless the
  // shared eligibility rules or this row's section say otherwise.
  const resolveGroupDropCandidate = (
    pointerY: number,
  ): { readonly key: string; readonly rejection: ThreadGroupingRejection | null } | null => {
    const rowRects = groupRowRectsRef.current;
    const drag = dragStateRef.current;
    if (rowRects === null) return null;
    const activeKey = drag?.activeKey ?? contextDragKeyRef.current ?? undefined;
    if (activeKey === undefined) return null;
    const scroll = rowScrollRef.current;
    const viewport = threadListViewport();
    const groups = folderDragDataRef.current.threadGroupsLocal;
    if (
      sectionByThreadKeyRef.current.get(activeKey) === "active" &&
      namedThreadGroupForKey(groups, activeKey)
    )
      return null;
    const candidate = resolveSidebarGroupDropCandidate({
      pointerY,
      rows: rowRects,
      activeKey,
      ...(scroll === null ? {} : { scrollDelta: scroll.viewport.scrollTop - scroll.top }),
      ...(viewport === undefined ? {} : { viewport }),
      findThread: (key) => threadByKeyRef.current.get(key),
      groupParentKeyOf: (key) => {
        const thread = allThreadByKeyRef.current.get(key);
        return thread !== undefined && isGroupedThreadLineage(thread.lineage)
          ? scopedThreadKey(
              scopeThreadRef(thread.environmentId, thread.lineage.groupParentThreadId),
            )
          : null;
      },
    });
    return candidate &&
      sectionByThreadKeyRef.current.get(candidate.key) === "active" &&
      (sectionByThreadKeyRef.current.get(activeKey) !== "active" ||
        namedThreadGroupForKey(groups, candidate.key))
      ? null
      : candidate;
  };
  const threadListBounds = () =>
    (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
  // Rows above the scroll viewport sit under the fixed header; only the visible area hits.
  const threadListViewport = (): { readonly top: number; readonly bottom: number } | undefined => {
    const viewport = rowScrollRef.current?.viewport.getBoundingClientRect();
    if (viewport !== undefined) return { top: viewport.top, bottom: viewport.bottom };
    const bounds = threadListBounds();
    return bounds === undefined ? undefined : { top: bounds.top, bottom: bounds.bottom };
  };
  const pointerYInsideThreadList = (y: number) => {
    const viewport = threadListViewport();
    return viewport !== undefined && y >= viewport.top && y <= viewport.bottom;
  };
  const pointerInsideThreadList = (point: { readonly x: number; readonly y: number }) => {
    const bounds = threadListBounds();
    return (
      bounds !== undefined &&
      (point.x >= bounds.left || inGroupGutter(point.x)) &&
      point.x <= bounds.right &&
      pointerYInsideThreadList(point.y)
    );
  };
  // A named group accepts drops on its header even when collapsed. Within the
  // same group, member rows remain reorder targets across their full height.
  const namedGroupAt = (pointerY: number) => {
    const activeKey = contextDragKeyRef.current;
    const list = threadListRef.current;
    if (
      !activeKey ||
      !list ||
      sectionByThreadKeyRef.current.get(activeKey) !== "active" ||
      !pointerYInsideThreadList(pointerY)
    )
      return null;
    const groups = folderDragDataRef.current.threadGroupsLocal;
    if (!groups.length) return null;
    for (const header of list.querySelectorAll<HTMLElement>("[data-thread-group-id]")) {
      const rect = header.getBoundingClientRect();
      if (pointerY >= rect.top && pointerY < rect.bottom)
        return groups.find((group) => group.id === header.dataset.threadGroupId) ?? null;
    }
    const scroll = rowScrollRef.current;
    const y = pointerY + (scroll ? scroll.viewport.scrollTop - scroll.top : 0);
    const row = groupRowRectsRef.current?.find((item) =>
      isSidebarGroupDropBand({ ...item, pointerY: y }),
    );
    if (!row || sectionByThreadKeyRef.current.get(row.key) !== "active") return null;
    const group = namedThreadGroupForKey(groups, row.key);
    return group && !group.threadKeys.includes(activeKey) ? group : null;
  };
  const canJoinGroup = (key: string, group: NamedThreadGroup) => {
    const env = threadKeyEnvironmentId(key);
    return env === threadGroupEnvironmentId(group) && canEditThreadGroupEnvironment(env);
  };
  const leavesNamedGroup = (point: { x: number; y: number }) => {
    const activeKey = contextDragKeyRef.current;
    const rows = groupRowRectsRef.current;
    const list = threadListRef.current;
    if (!activeKey || !rows || !list || sectionByThreadKeyRef.current.get(activeKey) !== "active")
      return false;
    const groups = folderDragDataRef.current.threadGroupsLocal;
    const group = namedThreadGroupForKey(groups, activeKey);
    if (!group) return false;
    const scroll = rowScrollRef.current;
    const y = point.y + (scroll ? scroll.viewport.scrollTop - scroll.top : 0);
    const row = rows.find((item) => y >= item.top && y < item.top + item.height + 1);
    if (row) {
      if (group.threadKeys.includes(row.key)) {
        const source = list.querySelector<HTMLElement>(
          `li[data-thread-item="${CSS.escape(activeKey)}"]`,
        );
        return source !== null && point.x < source.getBoundingClientRect().left;
      }
      return (
        sectionByThreadKeyRef.current.get(row.key) === "active" &&
        !namedThreadGroupForKey(groups, row.key)
      );
    }
    const header = list.querySelector<HTMLElement>(
      `[data-thread-group-id="${CSS.escape(group.id)}"]`,
    );
    if (!header) return false;
    const bounds = header.getBoundingClientRect();
    if (point.y >= bounds.top && point.y <= bounds.bottom) return false;
    const folder = folderMoveRef.current;
    if (folder) {
      const project = list
        .querySelector<HTMLElement>(
          `[data-project-folder-key="${CSS.escape(folder.sourceFolderKey)}"]`,
        )
        ?.getBoundingClientRect();
      if (project && point.y >= project.top && point.y <= project.bottom) return true;
    }
    const last = rows.findLast((row) => sectionByThreadKeyRef.current.get(row.key) === "active");
    return (
      last !== undefined &&
      y > last.top + last.height &&
      point.y <
        (list
          .querySelector('[data-sidebar-row^="shelf:"], [data-testid="sidebar-settled-header"]')
          ?.getBoundingClientRect().top ?? Infinity)
    );
  };
  const folderEdgeAt = (pointerY: number) => {
    const activeKey = contextDragKeyRef.current;
    const rows = groupRowRectsRef.current;
    if (!activeKey || !rows || !pointerYInsideThreadList(pointerY)) return null;
    const scroll = rowScrollRef.current;
    const y = pointerY + (scroll ? scroll.viewport.scrollTop - scroll.top : 0);
    const data = folderDragDataRef.current;
    if (!data.projectFolders && !data.flatActiveBlocks.some((block) => block.kind === "group"))
      return null;
    const row = rows.find((item) => y >= item.top && y < item.top + item.height + 1);
    if (!row || sectionByThreadKeyRef.current.get(row.key) !== "active") return null;
    const after = y > row.top + row.height / 2;
    if (sectionByThreadKeyRef.current.get(activeKey) !== "active") {
      if (data.projectFolders) return null;
      return { targetKey: row.key, after, overKey: row.key };
    }
    const folder = data.projectFolders?.find(
      (item) => item.group.projectKey === folderMoveRef.current?.sourceFolderKey,
    );
    const cross = data.crossFolderThreadGroups.find((block) =>
      block.group.threadKeys.includes(activeKey),
    );
    // A top-level group member has no slot in its home folder until it leaves.
    const returning =
      cross && folder && data.folderKeyByThreadKey.get(row.key) === folder.group.projectKey;
    const keys = (
      returning ? folder.allThreads : (cross?.threads ?? folder?.allThreads ?? data.activeThreads)
    ).map(threadShellKey);
    if (returning) {
      if (after) keys.unshift(activeKey);
      else keys.push(activeKey);
    }
    const edge = resolveActiveGroupEdge({
      keys,
      activeKey,
      targetKey: row.key,
      after,
      parentByKey: data.groupParentKeyByKey,
      groups: data.threadGroupsLocal,
    });
    return { targetKey: row.key, after, overKey: edge };
  };
  // dnd-kit only fires drag-over when the row changes. Its middle and edges are distinct targets.
  const trackThreadTarget = (pointerY: number, join: NamedThreadGroup | null) => {
    const inside =
      !join && pointerYInsideThreadList(pointerY) && !folderMoveRef.current?.highlightKey;
    const candidate = inside ? resolveGroupDropCandidate(pointerY) : null;
    const groupTargetKey = candidate?.key ?? null;
    const groupTargetRejection = candidate?.rejection ?? null;
    const edge = inside && candidate === null ? folderEdgeAt(pointerY) : null;
    setActiveEdge((current) =>
      current?.targetKey === edge?.targetKey &&
      current?.after === edge?.after &&
      current?.overKey === edge?.overKey
        ? current
        : edge,
    );
    setDragState((current) =>
      current === null ||
      (current.groupTargetKey === groupTargetKey &&
        current.groupTargetRejection === groupTargetRejection)
        ? current
        : {
            ...current,
            groupTargetKey,
            groupTargetRejection,
            targetSection: candidate ? current.activeSection : current.targetSection,
          },
    );
  };
  const handleThreadDragOver = (event: DragOverEvent) => {
    if (projectFolders !== null) return;
    const activeKey = String(event.active.id);
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, activeKey, String(event.over.id))
      : null;
    setDragState((current) =>
      current === null || current.activeKey !== activeKey || current.groupTargetKey !== null
        ? current
        : { ...current, targetSection: target?.section ?? null },
    );
  };
  const sortableIds = sidebarListItems.map(sidebarListItemId);
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const draggedSettledOrder =
    dragState === null
      ? NO_DRAGGED_ORDER
      : resolveDraggedSettledOrder(dragState, threadByKey, settledThreads);
  const hasFlatNamedGroups =
    projectFolders === null && flatActiveBlocks.some((block) => block.kind === "group");
  const sidebarSortingStrategy = createSidebarSortingStrategy({
    items: sidebarListItems,
    pinnedOnly: hasFlatNamedGroups,
    enabled:
      !isContextDrag &&
      (!hasFlatNamedGroups ||
        (dragState?.activeSection === "pinned" &&
          dragState.targetSection === "pinned" &&
          !activeEdge)) &&
      dragState?.groupTargetKey == null,
    settledOrder: draggedSettledOrder,
    settledExpanded: settledShelfExpanded,
    settledVisibleCount,
    routeThreadKey: routeRowThreadKey,
    snoozedThreadCount: snoozedThreads.length,
  });
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const reorderableKeys = new Set(
    [...draggableThreadKeys].filter((key) => {
      const thread = threadByKey.get(key);
      return thread && operableEnvironments.has(thread.environmentId);
    }),
  );
  const fullActiveList = hasFlatNamedGroups
    ? { keys: activeKeys, groups: threadGroupsLocal }
    : undefined;
  const draggedThreadKey = dragState?.activeKey;
  const draggedFromSection = dragState?.activeSection;
  const dragActivationY = dragState?.activationY;
  const dndCollisionDetection = (() => {
    if (projectFolders !== null) {
      const folderKey =
        draggedThreadKey === undefined ? undefined : folderKeyByThreadKey.get(draggedThreadKey);
      return (args: Parameters<typeof closestCenter>[0]) =>
        closestCenter({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (container) =>
              folderKey !== undefined &&
              folderKeyByThreadKey.get(String(container.id)) === folderKey,
          ),
        });
    }
    if (draggedThreadKey === undefined || draggedFromSection === undefined)
      return createSidebarCollisionDetection(() => true);
    const source = threadByKey.get(draggedThreadKey);
    if (source === undefined) return createSidebarCollisionDetection(() => false);
    return createSidebarCollisionDetection(
      (id) => {
        const target = resolveSidebarDropTarget(
          sidebarListItems,
          draggedThreadKey,
          id,
          fullActiveList,
        );
        if (target === null) return false;
        return (
          planSidebarThreadDrop({
            parentByKey: groupParentKeyByKey,
            activeKey: draggedThreadKey,
            activeSection: draggedFromSection,
            activePinned: source.pinnedAt != null,
            activeSettled: source.settledOverride === "settled",
            supportsSettlement: serverConfigs.has(source.environmentId),
            target,
            pinnedOrder: pinnedKeys,
            pinnedKeysById,
            reorderableKeys,
            activeOrder: activeKeys,
            activeKeysById,
          }).kind !== "none"
        );
      },
      {
        items: sidebarListItems,
        activationY: dragActivationY ?? null,
        edge: ({ pointerCoordinates, droppableRects }) => {
          if (
            !pointerCoordinates ||
            (draggedFromSection !== "active" && draggedFromSection !== "pinned")
          )
            return null;
          const keys =
            draggedFromSection === "active"
              ? flatActiveVisibleThreads.map(threadShellKey)
              : pinnedKeys;
          for (const targetKey of keys) {
            const rect = droppableRects.get(targetKey);
            if (!rect || pointerCoordinates.y < rect.top || pointerCoordinates.y > rect.bottom)
              continue;
            return (
              resolveThreadEdge({
                keys,
                activeKey: draggedThreadKey,
                targetKey,
                after: pointerCoordinates.y > rect.top + rect.height / 2,
                parentByKey: groupParentKeyByKey,
                groups: draggedFromSection === "active" ? threadGroupsLocal : [],
              }) ?? draggedThreadKey
            );
          }
          return null;
        },
      },
    );
  })();
  const dropActiveEdge = (activeKey: string, edge: ActiveEdge) => {
    const overKey = edge.overKey;
    if (!overKey) return;
    const origin = crossFolderThreadGroups.find((block) =>
      block.group.threadKeys.includes(activeKey),
    );
    const returning = origin && !origin.group.threadKeys.includes(edge.targetKey);
    const folderKey = folderKeyByThreadKey.get(returning ? edge.targetKey : activeKey);
    const folder = projectFolders?.find((candidate) => candidate.group.projectKey === folderKey);
    const cross = returning ? undefined : origin;
    const projectKey = cross ? sidebarThreadGroupRowId(cross.group.id) : folder?.group.projectKey;
    const wasArranged =
      folder?.arranged ?? (projectKey === undefined || arrangedFolderKeys.includes(projectKey));
    const all = [...(cross?.threads ?? folder?.allThreads ?? activeThreads)];
    if (returning) {
      const source = threadByKey.get(activeKey);
      if (!source || !folder) return;
      if (edge.after) all.unshift(source);
      else all.push(source);
    }
    const group = namedThreadGroupForKey(threadGroupsLocal, activeKey);
    const within = group?.threadKeys.includes(edge.targetKey);
    const folderOrder = all
      .map(threadShellKey)
      .filter((key) => !wasArranged || !within || group?.threadKeys.includes(key));
    const sortKeysById = new Map(
      activeThreads.map((thread) => {
        const key = threadShellKey(thread);
        return [
          key,
          (projectFolders === null ? activeKeysById.get(key) : null) ?? activeThreadSortKey(thread),
        ] as const;
      }),
    );
    // An arranged folder already has keys for its children. Moving their parent must
    // not change where they return when ungrouped.
    const siblings = wasArranged
      ? sidebarSiblingOrder(folderOrder, activeKey, groupParentKeyByKey)
      : folderOrder;
    const siblingKeys = new Set(siblings);
    const from = folderOrder.indexOf(activeKey);
    const to = folderOrder.indexOf(overKey);
    const crossed = folderOrder
      .slice(Math.min(from, to), Math.max(from, to) + 1)
      .filter((key) => key !== activeKey && siblingKeys.has(key));
    const anchor = from < to ? crossed.at(-1) : crossed[0];
    if (wasArranged && anchor === undefined) return;
    // Named groups can put the displayed neighbors out of key order.
    const inKeyOrder = siblings
      .filter((key) => !returning || key !== activeKey)
      .every(
        (key, index, order) =>
          index === 0 || sortKeysById.get(order[index - 1]!)! < sortKeysById.get(key)!,
      );
    const plan = planFolderThreadReorder({
      folderOrder: inKeyOrder ? siblings : folderOrder,
      activeKey,
      overKey: wasArranged && inKeyOrder ? anchor! : overKey,
      arranged: wasArranged && inKeyOrder,
      sortKeysById,
      storedKeysById: new Map(
        activeThreads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null]),
      ),
    });
    if (plan === null) return;
    const memberSlots =
      within && wasArranged ? distinctMemberSlots(folderOrder, sortKeysById) : null;
    if (within && wasArranged && !memberSlots) return;
    const assignments =
      within && group
        ? namedMemberAssignments(
            folderOrder,
            new Set(group.threadKeys),
            activeKey,
            overKey,
            memberSlots ?? plan.assignments.map((item) => item.orderKey),
          ).filter(({ id, orderKey }) => !memberSlots || sortKeysById.get(id) !== orderKey)
        : plan.assignments;
    // A row on an offline server cannot take its new key, so the drop would not stick.
    if (assignments.some(({ id }) => !draggableThreadKeys.has(id))) return;
    const writes = assignments.flatMap(({ id, orderKey }) => {
      const thread = allThreadByKey.get(id);
      return thread ? [{ thread, orderKey }] : [];
    });
    if (
      writes.length !== assignments.length ||
      !checkThreadOperations(writes.map(({ thread }) => thread))
    )
      return;

    for (const { id, orderKey } of assignments) sortKeysById.set(id, orderKey);
    const order = sortThreadsForSidebar(all, (thread) =>
      sortKeysById.get(threadShellKey(thread))!,
    ).map(threadShellKey);
    if (folder) setFolderOrderOverride({ projectKey: folder.group.projectKey, order });
    if (projectKey !== undefined) setFolderArranged(projectKey, true);
    void (async () => {
      // Send the snapshot together. A reload between sequential calls used to strand
      // the unkeyed tail ahead of the rows that had already been saved.
      const results = await Promise.all(
        writes.map(({ thread, orderKey }) =>
          reorderActiveThread(scopeThreadRef(thread.environmentId, thread.id), orderKey),
        ),
      );
      const result = results.find((item) => item._tag === "Failure");
      if (result) {
        setFolderOrderOverride(null);
        if (!wasArranged && projectKey !== undefined) setFolderArranged(projectKey, false);
        if (!isAtomCommandInterrupted(result)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to reorder active threads`,
              description:
                thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
    })();
  };
  const moveThreadIntoProject = async (threadRef: ScopedThreadRef, projectId: ProjectId) => {
    const result = await moveThreadToProject(threadRef, projectId);
    if (result._tag === "Success") {
      const key = scopedThreadKey(threadRef);
      if (
        namedThreadGroupForKey(useUiStateStore.getState().threadGroups, key) &&
        canEditThreadGroupEnvironment(threadRef.environmentId)
      )
        await editThreadGroups({ type: "remove-threads", threadKeys: [key] });
      const paused = result.value.pausedScheduledTasks ?? [];
      if (paused.length > 0) {
        toastManager.add({
          type: "warning",
          title: gt`Scheduled tasks paused`,
          description: gt`${{
            tasks: paused.map((task) => task.title).join(", "),
          }}: the check command would now run in this project's folder. Review it in Settings, then turn the task back on.`,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not move thread`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    }
  };
  const groupRejectionMessage = (rejection: ThreadGroupingRejection) => {
    switch (rejection) {
      case "self":
        return gt`A thread cannot be grouped under itself.`;
      case "subagent":
        return gt`A subagent cannot be grouped.`;
      case "side-chat":
        return gt`A side chat cannot be grouped.`;
      case "different-project":
        return gt`Threads can only be grouped within one project.`;
      case "cycle":
        return gt`A thread cannot be grouped under its own child.`;
    }
  };
  const handleThreadDragEnd = async (event: DragEndEvent) => {
    const activeKey = String(event.active.id);
    const moveRelease = folderMoveReleaseRef.current;
    folderMoveReleaseRef.current = null;
    const released = groupReleaseRef.current;
    groupReleaseRef.current = null;
    const join = joinGroupRef.current;
    joinGroupRef.current = null;
    if (join) {
      if (join.threadKeys.includes(activeKey)) return;
      if (!canJoinGroup(activeKey, join)) {
        toastManager.add(stackedThreadToast({ type: "error", title: gt`Can't group thread` }));
        return;
      }
      await editThreadGroups({ type: "add", id: join.id, threadKeys: [activeKey] });
      return;
    }
    if (leaveGroupRef.current) {
      leaveGroupRef.current = false;
      const thread = threadByKey.get(activeKey);
      if (!thread || !canEditThreadGroupEnvironment(thread.environmentId)) return;
      const edge = folderReleaseRef.current;
      if (!(await editThreadGroups({ type: "remove-threads", threadKeys: [activeKey] }))) return;
      if (edge && !namedThreadGroupForKey(threadGroupsLocal, edge.targetKey))
        dropActiveEdge(activeKey, edge);
      return;
    }
    if (released !== null) {
      setActiveEdge(null);
      if (released.rejection !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Can't group thread`,
            description: groupRejectionMessage(released.rejection),
          }),
        );
        return;
      }
      const activeThread = threadByKey.get(activeKey);
      const parentThread = threadByKey.get(released.key);
      if (
        activeThread !== undefined &&
        parentThread !== undefined &&
        checkThreadOperations([activeThread])
      ) {
        void (async () => {
          const result = await setThreadParent(
            scopeThreadRef(activeThread.environmentId, activeThread.id),
            parentThread.id,
          );
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt`Could not group thread`,
                description: gt`The group could not be saved. The parent may be archived, or this would form a loop.`,
              }),
            );
          }
        })();
      }
      return;
    }

    if (projectFolders !== null && moveRelease !== null) {
      setActiveEdge(null);
      const activeThread = threadByKey.get(activeKey);
      if (activeThread === undefined) return;
      const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
      if (moveRelease.projectId === null) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not move thread`,
            description: threadRuntimeCanArchive(activeThread.runtime)
              ? gt`This thread can't move into that project.`
              : gt`Wait for the thread to finish before moving it.`,
          }),
        );
        return;
      }
      if (!checkThreadOperations([activeThread])) return;
      const projectId = moveRelease.projectId;
      const projectName =
        projectGroups.find((group) => group.projectKey === moveRelease.folderKey)?.displayName ??
        "";
      void (async () => {
        // A drop is easy to make by accident, unlike picking "Move to project" from a menu.
        const api = readLocalApi();
        if (!api) return;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            gt`Move "${{ title: activeThread.title }}" to ${{ project: projectName }}?`,
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
        await moveThreadIntoProject(threadRef, projectId);
      })();
      return;
    }
    const activeSection = sectionByThreadKey.get(activeKey);
    const returnEdge = folderReleaseRef.current;
    if (projectFolders !== null || (activeSection === "active" && returnEdge !== null)) {
      setActiveEdge(null);
      const edge = folderReleaseRef.current;
      folderReleaseRef.current = null;
      if (edge !== null) dropActiveEdge(activeKey, edge);
      return;
    }
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = returnEdge?.targetKey ?? event.collisions?.[0]?.id ?? event.over?.id;
    const target =
      overId === undefined
        ? null
        : resolveSidebarDropTarget(
            sidebarListItems,
            activeKey,
            String(overId),
            fullActiveList,
            returnEdge?.after,
          );
    const activeThread = threadByKey.get(activeKey);
    if (activeSection === undefined || target === null || activeThread === undefined) return;
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    // Active rows with group headers already used the measured release gap above.
    if (hasFlatNamedGroups && activeSection === "active" && target.section === "active") return;
    const plan = planSidebarThreadDrop({
      parentByKey: groupParentKeyByKey,
      activeKey,
      activeSection,
      activePinned: activeThread.pinnedAt != null,
      activeSettled: activeThread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(activeThread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    if (plan.kind === "none") return;
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: activeSection,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order: plan.kind === "settle" ? null : plan.order,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
          break;
      }
      const keyWrites = plan.kind === "pin" ? plan.extraAssignments : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        if (
          !(await run(
            (plan.kind === "move-active" ? reorderActiveThread : reorderPinnedThread)(
              scopeThreadRef(thread.environmentId, thread.id),
              assignment.orderKey,
            ),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, m) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const activeSelectedKeys = threadKeys.filter(
        (threadKey) => sectionByThreadKeyRef.current.get(threadKey) === "active",
      );
      const groupedSelectedKeys = threadKeys.filter(
        (threadKey) => namedThreadGroupForKey(threadGroupsLocal, threadKey) !== undefined,
      );
      const selectedEnvId = singleEnvironmentIdForThreadKeys(activeSelectedKeys);
      const canGroupSelected =
        selectedEnvId !== null && canEditThreadGroupEnvironment(selectedEnvId);
      const eligibleGroups = canGroupSelected
        ? threadGroupsLocal.filter((group) => threadGroupEnvironmentId(group) === selectedEnvId)
        : [];
      const removableGroupedKeys = groupedSelectedKeys.filter((key) =>
        canEditThreadGroupEnvironment(threadKeyEnvironmentId(key)),
      );
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun) && threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(unpinMenuItem
              ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
              : []),
            {
              id: "settle",
              label: gt`Settle (${{ count: settlingThreads.length }})`,
              disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
            },
            ...(canSnoozeSelection
              ? [
                  {
                    id: "snooze",
                    label: gt`Snooze (${{ count }})`,
                    disabled: !canOperateThreads(selectedThreads, true),
                    children: [
                      ...snoozePresets.map((preset) => ({
                        id: `snooze:${preset.id}`,
                        label: preset.label,
                        detail: preset.whenLabel,
                        disabled: !canOperateThreads(selectedThreads, true),
                      })),
                      {
                        id: "snooze:custom",
                        label: gt`Custom…`,
                        separatorBefore: snoozePresets.length > 0,
                        disabled: !canOperateThreads(selectedThreads, true),
                      },
                    ],
                  },
                ]
              : []),
            ...(titleRegenerationMenuItem
              ? [
                  {
                    ...titleRegenerationMenuItem,
                    disabled:
                      titleRegenerationMenuItem.disabled ||
                      !canOperateThreads(regeneratableTitleThreads),
                  },
                ]
              : []),
            ...(markUnreadThreads.length > 0
              ? [
                  {
                    id: "mark-unread" as const,
                    label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                  },
                ]
              : []),
            ...(canGroupSelected && eligibleGroups.length === 0 && removableGroupedKeys.length === 0
              ? [
                  {
                    id: "thread-group:new" as const,
                    label: gt`Set group…`,
                    icon: "folder-plus",
                  },
                ]
              : canGroupSelected || removableGroupedKeys.length > 0
                ? [
                    {
                      id: "thread-group" as const,
                      label: gt`Thread group`,
                      icon: "folder-tree",
                      children: [
                        ...(canGroupSelected
                          ? [
                              {
                                id: "thread-group:new" as const,
                                label: gt`New group…`,
                                icon: "folder-plus",
                              },
                              ...eligibleGroups.map((group, index) => ({
                                id: `${THREAD_GROUP_ADD_PREFIX}${group.id}` as const,
                                label: group.name,
                                ...(index === 0 ? { separatorBefore: true } : {}),
                              })),
                            ]
                          : []),
                        ...(removableGroupedKeys.length > 0
                          ? [
                              {
                                id: "thread-group:remove" as const,
                                label: gt`Remove from group`,
                                ...(canGroupSelected ? { separatorBefore: true } : {}),
                              },
                            ]
                          : []),
                      ],
                    },
                  ]
                : []),
            {
              id: "delete",
              label: gt`Delete (${{ count }})`,
              destructive: true,
              disabled: !canOperateThreads(selectedThreads),
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      if (clicked.value === "thread-group:new") {
        if (canGroupSelected) {
          setThreadGroupNameRequest({ kind: "create", threadKeys: activeSelectedKeys });
        }
        return;
      }
      if (clicked.value.startsWith(THREAD_GROUP_ADD_PREFIX)) {
        if (canGroupSelected) {
          editThreadGroups({
            type: "add",
            id: clicked.value.slice(THREAD_GROUP_ADD_PREFIX.length),
            threadKeys: activeSelectedKeys,
          });
          clearSelection();
        }
        return;
      }
      if (clicked.value === "thread-group:remove") {
        if (removableGroupedKeys.length > 0) {
          editThreadGroups({ type: "remove-threads", threadKeys: removableGroupedKeys });
          clearSelection();
        }
        return;
      }
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value))
      )
        return;
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          const coSnoozingKeys = new Set(threadKeys);
          clearSelection();
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title:
                  snoozedThreadRefs.length > 0
                    ? gt`${plural(
                        { count: failures.length },
                        {
                          one: part`Failed to snooze ${{ count: failures.length }} thread`,
                          other: part`Failed to snooze ${{ count: failures.length }} threads`,
                        },
                      )}`
                    : gt`Failed to snooze threads`,
                description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems({
              hasPath: Boolean(workspacePath),
              hasBranch: Boolean(session.branch),
              hasProject: projectGroup != null,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      // Search results and child rows are not selectable list rows.
      origin: "row" | "search" | "child" = "row",
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results and child rows are not selectable, so they always act on their own thread.
        if (
          origin === "row" &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows,
        // and child rows list threads the list itself leaves out.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey) ??
          (origin === "child"
            ? threads.find((candidate) => threadShellKey(candidate) === threadKey)
            : undefined);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        // Pinning, settling and snoozing place a row in the list, which never lists a child.
        const listPlacement = origin !== "child" && configLoaded;
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadAutoSettleOptOut === true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              ...(splitCurrent && routeThreadKey !== threadKey
                ? [{ id: "open-split-right" as const, label: gt`Open on the right` }]
                : []),
              ...buildThreadActionMenuItems({
                canOperate: readEnvironmentScope(
                  threadRef.environmentId,
                  AuthOrchestrationOperateScope,
                ),
                canTriage: threadTriagePermitted(threadRef.environmentId),
                branch: thread.branch ?? null,
                // An archived project is not a filter choice.
                projectFilter:
                  threadProjectGroup && !threadProjectGroup.archived
                    ? {
                        label: threadProjectGroup.displayName,
                        isActive: projectScopeKeys.includes(threadProjectGroup.projectKey),
                      }
                    : null,
                isPinned,
                isSettled,
                autoSettleEnabled: thread.autoSettleDisabledAt == null,
                canMakeIndependent: independent.supported(thread),
                isGroupedChild:
                  thread.lineage.groupParentThreadId != null &&
                  !namedThreadGroupForKey(threadGroupsLocal, threadKey),
                threadGroupMenu: (() => {
                  const threadEnvId = threadKeyEnvironmentId(threadKey);
                  if (origin === "child" || !canEditThreadGroupEnvironment(threadEnvId)) {
                    return null;
                  }
                  return {
                    currentGroup: namedThreadGroupForKey(threadGroupsLocal, threadKey) ?? null,
                    groups: threadGroupsLocal.filter(
                      (group) => threadGroupEnvironmentId(group) === threadEnvId,
                    ),
                    canAdd: sectionByThreadKeyRef.current.get(threadKey) === "active",
                  };
                })(),
                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),
                canShareWithGuest: appAtomRegistry.get(
                  canShareWithGuestAtom(threadRef.environmentId),
                ),
                canMoveWorkspace:
                  origin !== "child" &&
                  thread.lineage.relationshipToParent !== "subagent" &&
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreadWorkspace(threadRef.environmentId),
                canContinueElsewhere:
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreads(threadRef.environmentId),
                // A moved child still nests under its parent, in the parent's project.
                canTurnIntoProject: origin !== "child" && canTurnThreadIntoProject(threadRef),
                moveToProjectTargets:
                  origin === "child" ? [] : threadMoveToProjectTargets(threadRef),
                canRename: origin !== "search",
                supports: {
                  settlement: listPlacement,
                  autoSettleOptOut: listPlacement && supportsAutoSettleOptOut,
                  snooze: listPlacement,
                  pinning: listPlacement,
                  titleRegeneration: configLoaded,
                },
                snoozePresets,
              }),
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value === "open-split-right") {
          openSplit(threadRef, "right");
          return;
        }
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value))
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        if (clicked.value.startsWith(MOVE_TO_PROJECT_PREFIX)) {
          const projectId = ProjectId.make(clicked.value.slice(MOVE_TO_PROJECT_PREFIX.length));
          await moveThreadIntoProject(threadRef, projectId);
          return;
        }
        if (clicked.value === "thread-group:new") {
          setThreadGroupNameRequest({ kind: "create", threadKeys: [threadKey] });
          return;
        }
        if (clicked.value.startsWith(THREAD_GROUP_ADD_PREFIX)) {
          editThreadGroups({
            type: "add",
            id: clicked.value.slice(THREAD_GROUP_ADD_PREFIX.length),
            threadKeys: [threadKey],
          });
          return;
        }
        if (clicked.value === "thread-group:remove") {
          editThreadGroups({ type: "remove-threads", threadKeys: [threadKey] });
          return;
        }
        switch (clicked.value) {
          case "filter-by-project":
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.includes(threadProjectGroup.projectKey)
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-thread-on-branch": {
            if (isMobile) setOpenMobile(false);
            const result = await settlePromise(() =>
              handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                envMode: thread.worktreePath ? "worktree" : "local",
                startFromOrigin: false,
              }),
            );
            if (result._tag === "Failure") {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not create thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to update auto-settle`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "make-independent":
            await independent.convert(thread);
            return;
          case "remove-from-group": {
            const result = await setThreadParent(threadRef, null);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not remove thread from its group`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            attemptArchive(threadRef, thread.title);
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, "search"),
  );
  const handleChildThreadContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, "child"),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: boringSidebarEnabled ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef);
      return;
    }
    if (
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron}>
        <SidebarThreadHeader
          hasProjects={projectGroups.length > 0}
          projectScope={
            <Combobox
              items={projectScopeItems}
              filteredItems={filteredProjectScopeItems}
              autoHighlight
              itemToStringLabel={(item) => item.label}
              isItemEqualToValue={(a, b) => a.value === b.value}
              open={projectScopeMenuState.open}
              onOpenChange={(open, eventDetails) => {
                if (eventDetails.isCanceled) return;
                if (open) suppressNextScopeChangeRef.current = false;
                dispatchProjectScopeMenu({ type: "open-changed", open });
              }}
              onItemHighlighted={(item) => {
                highlightedProjectScopeKeyRef.current = item?.value ?? null;
              }}
              value={selectedProjectScopeItem}
              onValueChange={(item, eventDetails) => {
                if (suppressNextScopeChangeRef.current) {
                  suppressNextScopeChangeRef.current = false;
                  return;
                }
                if (!item) return;
                if (item.value === ADD_PROJECT_SCOPE_ITEM_VALUE) {
                  dispatchProjectScopeMenu({ type: "open-changed", open: false });
                  openAddProjectCommandPalette();
                } else if (item.value === "all") {
                  setProjectScopeKeys([]);
                } else if (
                  eventDetails.event instanceof MouseEvent &&
                  eventDetails.event.shiftKey
                ) {
                  // Canceling skips Base UI's commit, which would freeze the search query, and its close.
                  eventDetails.cancel();
                  toggleProjectScopeKey(item.value);
                } else {
                  setProjectScopeKeys([item.value]);
                }
              }}
            >
              <ComboboxTrigger
                render={
                  <SidebarHeaderIconButton
                    label={
                      scopedProjectGroups.length > 0
                        ? gt`Projects: ${{
                            projects: scopedProjectGroups
                              .map((project) => project.displayName)
                              .join(", "),
                          }}`
                        : gt`Projects`
                    }
                  />
                }
              >
                {scopedProjectGroups.length > 1 ? (
                  <span className="flex shrink-0">
                    {scopedProjectGroups.slice(0, 2).map((project, index) => (
                      <span
                        key={project.projectKey}
                        className={
                          index === 0
                            ? "flex"
                            : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                        }
                      >
                        <ProjectFavicon
                          project={project}
                          fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                          className="size-3.5"
                        />
                      </span>
                    ))}
                  </span>
                ) : scopedProjectGroups[0] ? (
                  <span className="flex shrink-0">
                    <ProjectFavicon
                      project={scopedProjectGroups[0]}
                      fallbackProjects={groupIconFallbacks(
                        scopedProjectGroups[0].memberProjects,
                        scopedProjectGroups[0],
                      )}
                      className="size-4"
                    />
                  </span>
                ) : (
                  <FolderIcon className="size-4" />
                )}
              </ComboboxTrigger>
              {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
              <ComboboxPopup
                align="start"
                collisionAvoidance={{ side: "flip", align: "shift" }}
                className="w-[min(18rem,var(--available-width))] overflow-hidden"
                finalFocus={(closeType) => closeType === "keyboard"}
                render={<TooltipScrollDismissArea holdPositionOnExit />}
              >
                <ComboboxSearchInput
                  aria-label={gt`Search projects`}
                  placeholder={gt`Search projects...`}
                  value={projectScopeMenuState.query}
                  onKeyDown={(event) => {
                    if (
                      event.defaultPrevented ||
                      event.nativeEvent.isComposing ||
                      event.keyCode === 229
                    ) {
                      return;
                    }
                    const scopeKey = highlightedProjectScopeKeyRef.current;
                    const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
                    // The thread pin shortcut pins the highlighted project here.
                    if (
                      project &&
                      canPinProject(project) &&
                      isProjectPinShortcut(event, keybindings)
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      toggleProjectGroupPin(project);
                      return;
                    }
                    if (event.ctrlKey || event.altKey || event.metaKey) return;
                    if (event.shiftKey && event.key === "Enter") {
                      if (!project) return;
                      event.preventDefault();
                      toggleProjectScopeKey(project.projectKey);
                      return;
                    }
                    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
                      return;
                    }
                    if (project) handleProjectSettings(event, project);
                  }}
                  onChange={(event) =>
                    dispatchProjectScopeMenu({
                      type: "query-changed",
                      query: event.target.value,
                    })
                  }
                />
                <ComboboxEmpty>
                  <T>No matching projects.</T>
                </ComboboxEmpty>
                <ComboboxList aria-multiselectable>
                  {(item: (typeof projectScopeItems)[number]) => {
                    if (item.value === ADD_PROJECT_SCOPE_ITEM_VALUE) {
                      return (
                        <ComboboxItem key={item.value} hideIndicator value={item}>
                          <FolderPlusIcon className="size-4 shrink-0" />
                          <span className="min-w-0 truncate text-sm">{item.label}</span>
                          {/* Keeps "Add project" as tall as the project rows. */}
                          <span className="ml-auto size-7 shrink-0 sm:size-6" />
                        </ComboboxItem>
                      );
                    }
                    const project = projectGroupByScopeKey.get(item.value) ?? null;
                    const isSelected = project
                      ? projectScopeKeys.includes(item.value)
                      : projectScopeKeys.length === 0;
                    return (
                      <ComboboxItem
                        key={item.value}
                        hideIndicator
                        value={item}
                        aria-selected={isSelected}
                        // The icon badge marks selection; Base UI's single value would shade one row.
                        data-selected={undefined}
                        onContextMenu={(event) => {
                          if (project) handleProjectSettings(event, project);
                        }}
                      >
                        <ProjectScopeRowIcon isSelected={isSelected}>
                          {project ? (
                            <ProjectFavicon
                              project={project}
                              fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                              className="size-4 shrink-0"
                            />
                          ) : (
                            <FolderIcon className="size-4 shrink-0" />
                          )}
                        </ProjectScopeRowIcon>
                        <span className="min-w-0 truncate text-sm">{item.label}</span>
                        {project && showProjectEnvironments ? (
                          <ProjectEnvironmentBadge
                            group={project}
                            primaryEnvironmentId={primaryEnvironmentId}
                            machineByEnvironmentId={environmentMachineById}
                          />
                        ) : null}
                        {project ? (
                          <ProjectRowActions
                            pin={
                              canPinProject(project) ? (
                                <ProjectPinButton
                                  name={project.displayName}
                                  pinned={project.pinned}
                                  shortcutLabel={shortcutLabelForCommand(keybindings, "thread.pin")}
                                  onToggle={() => toggleProjectGroupPin(project)}
                                />
                              ) : null
                            }
                            settings={
                              <Button
                                size="icon-xs"
                                variant="ghost-muted"
                                tabIndex={-1}
                                aria-hidden="true"
                                title={gt`Project settings for ${{ project: project.displayName }}`}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                  void handleProjectSettings(event, project);
                                }}
                              >
                                <SettingsIcon className="size-3.5" />
                              </Button>
                            }
                          />
                        ) : (
                          // Keeps "All projects" as tall as the project rows.
                          <span className="ml-auto size-7 shrink-0 sm:size-6" />
                        )}
                      </ComboboxItem>
                    );
                  }}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          }
          onNewThread={handleNewThreadClick}
          newThreadDisabled={projects.every((project) => project.isAgents === true)}
          newThreadShortcutLabel={newThreadShortcutLabel}
          newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
          showNewThreadInProjectHint={
            !shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
          }
          searchExpanded={isThreadSearchExpanded}
          onToggleSearch={handleToggleThreadSearch}
        />
      </SidebarChromeHeader>
      {isThreadSearchExpanded ? (
        <SidebarThreadSearchBar
          searchInputRef={threadSearchInputRef}
          searchQuery={threadSearchQuery}
          onSearchQueryChange={(value) => {
            setThreadSearchQuery(value);
            setScrollActiveSearchResult(true);
            setSearchHighlightKey(null);
          }}
          onSearchKeyDown={handleThreadSearchKeyDown}
          isSearching={isSearchingThreads}
          searchResultCount={threadSearchResults.length}
          activeSearchResultIndex={activeSearchResultIndex}
          onClearSearch={clearThreadSearch}
          onCloseSearch={() => setThreadSearchOpen(false)}
        />
      ) : null}
      {draggedChild ? (
        <div
          data-testid="sidebar-independent-drop"
          className="mx-2 flex min-h-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-primary bg-primary/10 px-3 text-center text-sm font-medium text-sidebar-foreground hover:bg-primary/20"
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }}
          onDrop={(event) => {
            event.preventDefault();
            const child = draggedChild;
            setDraggedChild(null);
            void independent.convert(child);
          }}
        >{gt`Drop here to make independent`}</div>
      ) : null}
      <SidebarContent ref={sidebarContentRef} className="min-h-full">
        <div
          className="relative flex w-full min-w-0 flex-1 flex-col px-2 pb-2"
          role="presentation"
          onDragEnter={handleFolderListDragOver}
          onDragOver={handleFolderListDragOver}
          onDragLeave={handleFolderListDragLeave}
          onDrop={handleFolderListDrop}
        >
          {!isSearchingThreads ? (
            <SidebarAgentsSection activeThreadKey={routeRowThreadKey} />
          ) : null}
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <ul
                  ref={searchResultsListRef}
                  id="sidebar-thread-search-results"
                  role="listbox"
                  aria-label={gt`Thread search results`}
                  className="flex flex-col gap-px"
                >
                  {threadSearchResults.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    const isHighlighted = activeSearchResultIndex === index;
                    return (
                      <SidebarSearchResultRow
                        isSettled={settledThreadKeys.has(threadKey)}
                        key={threadKey}
                        thread={thread}
                        project={
                          projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                        }
                        projectIconFallbacks={projectIconFallbacksByKey.get(
                          `${thread.environmentId}:${thread.projectId}`,
                        )}
                        projectDisplayName={
                          projectDisplayNameByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          ) ?? null
                        }
                        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                        environmentMachine={
                          environmentMachineById.get(thread.environmentId) ?? "server"
                        }
                        providerEntryByInstanceId={
                          providerEntriesByEnvironment.get(thread.environmentId) ??
                          EMPTY_PROVIDER_ENTRIES
                        }
                        isHighlighted={isHighlighted}
                        scrollIntoView={isHighlighted && scrollActiveSearchResult}
                        isRouteActive={routeRowThreadKey === threadKey}
                        resultId={threadSearchResultId(index)}
                        searchMatch={
                          threadSearchMatchByKey.get(
                            threadSearchMatchKey({
                              environmentId: thread.environmentId,
                              threadId: thread.id,
                            }),
                          ) ?? null
                        }
                        searchQuery={threadSearchQuery}
                        searchMatchQuery={threadSearch.query}
                        onHighlight={() => {
                          setScrollActiveSearchResult(false);
                          setActiveSearchResultIndex(index);
                        }}
                        onSelect={() => selectThreadSearchResult(thread)}
                        onContextMenu={handleSearchResultContextMenu}
                        onFileDropThreads={handleThreadFileDrop}
                      />
                    );
                  })}
                </ul>
              </DndContext>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {showEmptyState ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.every((project) => project.isAgents === true) ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {!isSearchingThreads ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              {Object.keys(threadChildrenExpandedById)
                .filter((key) => threadByKey.has(key))
                .map((key) => (
                  <SidebarThreadFamilyMount key={key} threadKey={key} />
                ))}
              <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
                <ul
                  ref={attachTreeRef}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    dragState !== null &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                  )}
                >
                  {(() => {
                    const renderThreadRow = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      // The tree row of the project folder this row sits in.
                      folderRow?: string,
                      options?: {
                        readonly groupDepthOffset?: number;
                        readonly navigationParent?: string;
                      },
                    ) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      const childThreads = childThreadsByParentKey.get(threadKey);
                      const groupParentKey = groupParentKeyByKey.get(threadKey);
                      const groupParentShell =
                        groupParentKey === undefined
                          ? undefined
                          : allThreadByKey.get(groupParentKey);
                      const groupRow = resolveSidebarGroupRowPresentation({
                        depth: groupDepthByThreadKey.get(threadKey) ?? 0,
                        rowSection: section,
                        parentSection:
                          groupParentKey === undefined
                            ? null
                            : (sectionByThreadKey.get(groupParentKey) ?? null),
                        parentTitle: groupParentShell?.title ?? null,
                        parentArchived: groupParentShell?.archivedAt != null,
                      });
                      const childrenExpanded =
                        childThreads !== undefined &&
                        threadChildrenExpanded(threadKey, childThreads);
                      const isCard =
                        section === "active" || section === "pinned" || section === "working";
                      const rowVariant = folderRow
                        ? folderRowsMultiline
                          ? "folder-multiline"
                          : "folder"
                        : isCard
                          ? "card"
                          : "slim";
                      return (
                        <SortableThreadRow
                          key={threadKey}
                          sortableId={threadKey}
                          contextDrag={isContextDrag || dragState?.groupTargetKey != null}
                          sortableDisabled={
                            renamingThreadKey === threadKey ||
                            !draggableThreadKeys.has(threadKey) ||
                            optimisticDrop !== null
                          }
                          thread={thread}
                          variant={rowVariant}
                          layout={rowLayout}
                          navigationParent={
                            options?.navigationParent ??
                            folderRow ??
                            (section === "working" || section === "snoozed" || section === "settled"
                              ? `shelf:${section}`
                              : undefined)
                          }
                          variantAction={
                            section === "snoozed"
                              ? "unsnooze"
                              : section === "settled"
                                ? "unsettle"
                                : "settle"
                          }
                          settlementSupported={serverConfigs.has(thread.environmentId)}
                          snoozeSupported={serverConfigs.has(thread.environmentId)}
                          pinningSupported={serverConfigs.has(thread.environmentId)}
                          multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                          isPinned={thread.pinnedAt != null}
                          dropVerb={
                            dragState?.activeKey === threadKey
                              ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                              : null
                          }
                          joinGroup={
                            joinGroup &&
                            dragState?.activeKey === threadKey &&
                            !joinGroup.threadKeys.includes(threadKey)
                              ? {
                                  name: joinGroup.name,
                                  blocked: !canJoinGroup(threadKey, joinGroup),
                                }
                              : undefined
                          }
                          leavingGroup={leavingGroup && dragState?.activeKey === threadKey}
                          groupDropTarget={dragState?.groupTargetKey === threadKey}
                          groupDropBlocked={
                            dragState?.groupTargetKey === threadKey &&
                            dragState.groupTargetRejection !== null
                          }
                          groupDepth={groupRow.depth + (options?.groupDepthOffset ?? 0)}
                          groupParentLabel={groupRow.label}
                          groupParentTitle={groupRow.title}
                          dragOverPinned={
                            dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                          }
                          sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
                          snoozeWakeLabelText={
                            section === "snoozed" && thread.snoozedUntil != null
                              ? snoozeWakeLabel(
                                  thread.snoozedUntil,
                                  { now: new Date().toISOString() },
                                  messages,
                                )
                              : null
                          }
                          wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                          isActive={routeRowThreadKey === threadKey}
                          revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
                          isRouteThread={routeThreadKey === threadKey}
                          readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                          jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          timestampFormat={timestampFormat}
                          onThreadClick={handleThreadClickStable}
                          onThreadActivate={navigateToThread}
                          onStartRename={startThreadRename}
                          onRenameTitleChange={setRenamingTitle}
                          onCommitRename={commitThreadRename}
                          onCancelRename={cancelThreadRename}
                          isRenaming={renamingThreadKey === threadKey}
                          renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                          onContextMenu={handleThreadContextMenu}
                          onArchive={attemptArchive}
                          onSettle={attemptSettleStable}
                          onActionSweepStart={startActionSweep}
                          onUnsettle={attemptUnsettle}
                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
                          onFileDropThreads={handleThreadFileDrop}
                          leadingAccessory={
                            childThreads && folderRow ? (
                              <SidebarChildThreadsToggle
                                parentKey={threadKey}
                                title={thread.title}
                                childThreads={childThreads}
                                expanded={childrenExpanded}
                                onToggle={setThreadChildrenExpanded}
                              />
                            ) : undefined
                          }
                        />
                      );
                    };
                    // A row, then the subagents it started, one level in, while they are open.
                    const renderThreadWithChildren = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      folderRow?: string,
                      options?: {
                        readonly groupDepthOffset?: number;
                        readonly navigationParent?: string;
                      },
                    ): ReactNode[] => {
                      const threadKey = threadShellKey(thread);
                      const childThreads = childThreadsByParentKey.get(threadKey);
                      const row = renderThreadRow(thread, section, folderRow, options);
                      if (childThreads === undefined) return [row];
                      const expanded = threadChildrenExpanded(threadKey, childThreads);
                      return [
                        row,
                        ...(folderRow
                          ? []
                          : [
                              <SidebarChildThreadsLine
                                key={`children-line:${threadKey}`}
                                parentKey={threadKey}
                                childThreads={childThreads}
                                expanded={expanded}
                                onToggle={setThreadChildrenExpanded}
                              />,
                            ]),
                        ...(expanded
                          ? childThreads.map((child) => {
                              const childKey = threadShellKey(child);
                              return (
                                <SidebarChildThreadRow
                                  key={`child:${childKey}`}
                                  thread={child}
                                  parentKey={threadKey}
                                  isActive={routeThreadKey === childKey}
                                  timestampFormat={timestampFormat}
                                  onActivate={navigateToThread}
                                  onArchive={attemptArchive}
                                  canDetach={independent.supported(child)}
                                  onChildDrag={setDraggedChild}
                                  onContextMenu={handleChildThreadContextMenu}
                                  isRenaming={renamingThreadKey === childKey}
                                  renamingTitle={
                                    renamingThreadKey === childKey ? renamingTitle : ""
                                  }
                                  onRenameTitleChange={setRenamingTitle}
                                  onCommitRename={commitThreadRename}
                                  onCancelRename={cancelThreadRename}
                                />
                              );
                            })
                          : []),
                      ];
                    };
                    const from = isContextDrag ? null : (dragState?.activeSection ?? null);
                    const items: ReactNode[] = [
                      <SidebarDraftBlock
                        key="draft-sessions"
                        draftIds={draftIds}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={draftJumpLabelById}
                        projectByKey={projectByKey}
                        projectIconFallbacksByKey={projectIconFallbacksByKey}
                        projectDisplayNameByKey={projectDisplayNameByKey}
                        routeDraftId={routeDraftIdForRows}
                        layout={rowLayout}
                        onNavigateToDraft={navigateToDraft}
                        onDraftContextMenu={handleDraftContextMenu}
                      />,
                    ];
                    const pushNamedThreadBlocks = (
                      blocks: ReadonlyArray<NamedThreadGroupBlock<EnvironmentThreadShell>>,
                      folderRow?: string,
                    ) => {
                      const line =
                        activeEdge?.overKey && !dragState?.contextDrag ? activeEdge : null;
                      const boundary =
                        line &&
                        !namedThreadGroupForKey(threadGroupsLocal, dragState?.activeKey ?? "")
                          ? namedThreadGroupForKey(threadGroupsLocal, line.targetKey)
                          : undefined;
                      const pushRow = (
                        thread: EnvironmentThreadShell,
                        options?: {
                          readonly groupDepthOffset?: number;
                          readonly navigationParent?: string;
                        },
                      ) => {
                        const showLine =
                          line &&
                          !boundary &&
                          !(leavingGroup && options?.navigationParent) &&
                          line.targetKey === threadShellKey(thread);
                        if (showLine && !line.after)
                          items.push(<SidebarFolderDropLine key="folder-drop-line" />);
                        items.push(
                          ...renderThreadWithChildren(thread, "active", folderRow, options),
                        );
                        if (showLine && line.after)
                          items.push(<SidebarFolderDropLine key="folder-drop-line" />);
                      };
                      for (const block of blocks) {
                        if (block.kind === "thread") {
                          pushRow(block.thread);
                          continue;
                        }
                        if (boundary?.id === block.group.id && !line?.after)
                          items.push(<SidebarFolderDropLine key="folder-drop-line" />);
                        items.push(
                          <SidebarThreadGroupHeader
                            key={`thread-group:${block.group.id}`}
                            group={block.group}
                            dropTarget={
                              joinGroup?.id === block.group.id &&
                              !!dragState &&
                              !block.group.threadKeys.includes(dragState.activeKey) &&
                              canJoinGroup(dragState.activeKey, block.group)
                            }
                            collapsed={block.collapsed}
                            threads={block.threads.flatMap((thread) => [
                              thread,
                              ...(childThreadsByParentKey.get(threadShellKey(thread)) ?? []),
                            ])}
                            threadCount={block.threads.length}
                            nestedInFolder={folderRow !== undefined}
                            folderRow={folderRow}
                            onToggle={toggleThreadGroupCollapsed}
                            onContextMenu={handleThreadGroupContextMenu}
                          />,
                        );
                        const memberParent = sidebarThreadGroupRowId(block.group.id);
                        for (const thread of block.visibleThreads) {
                          pushRow(thread, {
                            groupDepthOffset: 1,
                            navigationParent: memberParent,
                          });
                        }
                        if (boundary?.id === block.group.id && line?.after)
                          items.push(<SidebarFolderDropLine key="folder-drop-line" />);
                      }
                    };
                    for (const item of sidebarListItems) {
                      if (item.kind === "thread") {
                        // Folders and flat named thread groups draw active rows in their own place below.
                        if (
                          (projectFolders !== null || hasFlatNamedGroups) &&
                          item.section === "active"
                        ) {
                          continue;
                        }
                        items.push(
                          ...renderThreadWithChildren(threadByKey.get(item.key)!, item.section),
                        );
                        continue;
                      }
                      if (hasFlatNamedGroups && item.marker === "active-placeholder") {
                        pushNamedThreadBlocks(flatActiveBlocks, undefined);
                        continue;
                      }
                      if (projectFolders !== null && item.marker === "active-placeholder") {
                        if (crossFolderThreadGroups.length > 0) {
                          pushNamedThreadBlocks(crossFolderThreadGroups, undefined);
                        }
                        const pushFolder = (folder: (typeof projectFolders)[number]) => {
                          const folderRow = sidebarFolderRowId(folder.group.projectKey);
                          const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`project-folder:${folder.group.projectKey}`}
                              group={folder.group}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onToggle={toggleProjectFolder}
                              onNewThread={startThreadInProjectFolder}
                              {...(canPinProject(folder.group)
                                ? { onTogglePin: handleToggleProjectFolderPin }
                                : {})}
                              onContextMenu={handleProjectFolderContextMenu}
                              {...(manualProjectOrder ? { reorder: folderReorder } : {})}
                              threadMoveTarget={
                                folderMoveTarget?.folderKey === folder.group.projectKey
                                  ? folderMoveTarget.projectId === null
                                    ? "blocked"
                                    : "allowed"
                                  : null
                              }
                              dropIndicator={
                                folderDrag?.overKey === folder.group.projectKey
                                  ? (planProjectFolderDrop(
                                      projectGroups,
                                      folderDrag.key,
                                      folder.group.projectKey,
                                    )?.position ?? null)
                                  : null
                              }
                            />,
                          );
                          pushNamedThreadBlocks(folder.blocks, folderRow);
                          if (showMore || folder.canShowLess) {
                            items.push(
                              <li
                                key={`project-folder-more:${folder.group.projectKey}`}
                                className="list-none"
                              >
                                <button
                                  type="button"
                                  data-sidebar-row={`${folderRow}:more`}
                                  data-sidebar-parent={folderRow}
                                  onClick={() =>
                                    toggleProjectFolderShowAll(folder.group.projectKey)
                                  }
                                  className={REVEAL_ROW_CLASS_NAME}
                                >
                                  <ChevronDownIcon
                                    aria-hidden
                                    className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                                  />
                                  {showMore
                                    ? gt`${plural(
                                        { count: folder.hiddenThreads.length },
                                        {
                                          one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                          other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                        },
                                      )}`
                                    : gt`Show less`}
                                </button>
                              </li>,
                            );
                          }
                        };
                        const pushSectionFolders = (
                          folders: ReadonlyArray<(typeof projectFolders)[number]>,
                          sectionKey: string,
                        ) => {
                          let sawPinned = false;
                          let pushedDivider = false;
                          for (const folder of folders) {
                            if (folder.group.pinned) {
                              sawPinned = true;
                            } else if (sawPinned && !pushedDivider) {
                              pushedDivider = true;
                              items.push(
                                <li
                                  key={`pinned-projects-divider:${sectionKey}`}
                                  aria-hidden
                                  data-testid="sidebar-pinned-projects-divider"
                                  className="pointer-events-none mt-2.5 mb-0.5 flex list-none items-center px-(--sidebar-row-content-inset)"
                                >
                                  <span className="h-px flex-1 bg-sidebar-border" />
                                </li>,
                              );
                            }
                            pushFolder(folder);
                          }
                        };
                        for (const section of arrangeFoldersInProjectGroups(
                          projectFolders,
                          projectGroupsLocal,
                        )) {
                          const group = section.group;
                          if (group === null) {
                            // Without a label, ungrouped folders would read as the last group's.
                            if (projectGroupsLocal.length > 0) {
                              items.push(
                                <li
                                  key="project-group:ungrouped"
                                  data-testid="sidebar-project-group-ungrouped"
                                  className="mt-3 flex h-7 list-none items-center px-(--sidebar-row-content-inset) text-xs font-semibold tracking-wide text-sidebar-muted-foreground first:mt-0"
                                >
                                  {gt({ context: "sidebar projects in no group" })`Other projects`}
                                </li>,
                              );
                            }
                            pushSectionFolders(section.folders, "ungrouped");
                            continue;
                          }
                          items.push(
                            <SidebarProjectGroupHeader
                              key={`project-group:${group.id}`}
                              group={group}
                              threads={section.folders.flatMap((folder) =>
                                folder.allThreads.flatMap((thread) => [
                                  thread,
                                  ...(childThreadsByParentKey.get(threadShellKey(thread)) ?? []),
                                ]),
                              )}
                              threadCount={section.folders.reduce(
                                (count, folder) => count + folder.allThreads.length,
                                0,
                              )}
                              onToggle={setProjectGroupCollapsed}
                              onContextMenu={handleProjectGroupContextMenu}
                            />,
                          );
                          // A closed group still shows the folder holding the open thread.
                          pushSectionFolders(
                            shownProjectGroupFolders(section, routeRowThreadKey),
                            group.id,
                          );
                        }
                        continue;
                      }
                      switch (item.marker) {
                        case "pinned-header":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-header"
                              marker="pinned-header"
                              label={gt({ context: "sidebar section" })`Pinned`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "pinned"}
                            />,
                          );
                          break;
                        case "pinned-divider":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-divider"
                              marker="pinned-divider"
                              label={gt({ context: "sidebar section" })`Active`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "active-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="active-placeholder"
                              marker="active-placeholder"
                              label={gt({ context: "sidebar section" })`Active`}
                              showHint={
                                from !== null &&
                                (activeThreads.length === 0 ||
                                  (from === "active" &&
                                    activeThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "active"))
                              }
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "working-header":
                          items.push(
                            <SidebarSectionHeader
                              key="working-shelf-header"
                              marker="working-header"
                              className="mt-auto"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              toggle={{
                                expanded: workingShelfExpanded,
                                onToggle: toggleWorkingShelf,
                              }}
                            />,
                          );
                          break;
                        case "snoozed-header":
                          items.push(
                            <SidebarSectionHeader
                              key="snoozed-shelf-header"
                              marker="snoozed-header"
                              className={cn(workingThreads.length === 0 && "mt-auto")}
                              label={gt({ context: "sidebar section" })`Snoozed`}
                              count={snoozedThreads.length}
                              toggle={{
                                expanded: snoozedShelfExpanded,
                                onToggle: toggleSnoozedShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-header":
                          items.push(
                            <SidebarSectionHeader
                              key="settled-shelf-header"
                              marker="settled-header"
                              className={cn(
                                workingThreads.length + snoozedThreads.length === 0 && "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Settled`}
                              count={settledCount}
                              dragging={from !== null}
                              isDropTarget={dragTargetSection === "settled"}
                              toggle={{
                                expanded: settledShelfExpanded,
                                onToggle: toggleSettledShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="settled-placeholder"
                              marker="settled-placeholder"
                              label={gt({ context: "sidebar section" })`Settled`}
                              showHint={
                                from !== null &&
                                (renderedSettledThreads.length === 0 ||
                                  (from === "settled" &&
                                    renderedSettledThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "settled"))
                              }
                              isDropTarget={dragTargetSection === "settled"}
                            />,
                          );
                          break;
                      }
                    }
                    return items;
                  })()}
                  {settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <li className="list-none">
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledShelf.failed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt`Loading`
                          : olderSettledShelf.failed
                            ? gt`Could not load older threads. Retry`
                            : gt`${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                },
                              )}`}
                      </button>
                    </li>
                  ) : null}
                </ul>
              </SortableContext>
            </DndContext>
          ) : null}
        </div>
      </SidebarContent>
      <SidebarThreadSelectionBar
        sectionByThreadKey={sectionByThreadKey}
        threadGroups={threadGroupsLocal}
        canEditEnvironment={canEditThreadGroupEnvironment}
        onRequestCreateGroup={(threadKeys) =>
          setThreadGroupNameRequest({ kind: "create", threadKeys })
        }
        onAddToGroup={(groupId, threadKeys) => {
          editThreadGroups({ type: "add", id: groupId, threadKeys });
          clearSelection();
        }}
        onRemoveFromGroup={(threadKeys) => {
          editThreadGroups({ type: "remove-threads", threadKeys });
          clearSelection();
        }}
      />
      <SidebarChromeFooter />
      <SidebarProjectGroupNameDialog
        request={groupNameRequest}
        onClose={() => setGroupNameRequest(null)}
      />
      <SidebarThreadGroupNameDialog
        request={threadGroupNameRequest}
        onClose={() => setThreadGroupNameRequest(null)}
        onSubmit={(request, name) => {
          if (request.kind === "rename") {
            editThreadGroups({ type: "rename", id: request.groupId, name });
          } else {
            editThreadGroups({
              type: "create",
              id: randomUUID(),
              name,
              threadKeys: request.threadKeys,
            });
            clearSelection();
          }
        }}
      />
    </SidebarFolderDrop>
  );
}
