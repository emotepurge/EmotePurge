import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Dialog } from '@angular/cdk/dialog';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { NgOptimizedImage } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  EMPTY,
  MonoTypeOperatorFunction,
  Observable,
  Subscription,
  catchError,
  defer,
  finalize,
  first,
  map,
  merge,
  of,
  switchMap,
  timer,
} from 'rxjs';

import { ChannelService } from '../../core/channels/channel.service';
import { botsExcludedCaptionKey } from '../../core/emotes/bots-excluded-caption';
import { sharedChatSeparatedCaptionKey } from '../../core/emotes/shared-chat-separated-caption';
import { DuplicateEmoteName } from '../../core/emotes/duplicate-emote-name.model';
import { EmoteAdminService } from '../../core/emotes/emote-admin.service';
import { EmoteSetStatus } from '../../core/emotes/emote-set-status.model';
import { sevenTvSyncFailureKey } from '../../core/emotes/seven-tv-sync-failure';
import { latestOnly } from '../../core/http/latest-only';
import { apiErrorTranslationKey } from '../../core/i18n/api-error';
import { LanguageService } from '../../core/i18n/language.service';
import { toLocale } from '../../core/i18n/locale';
import { pluralKey } from '../../core/i18n/plural';
import { DockClearanceService } from '../../core/layout/dock-clearance.service';
import { PointerModeService } from '../../core/pointer/pointer-mode.service';
import { listQueryState } from '../../core/routing/list-query-state';
import { dedupeImportRows, ImportRow, ImportSource } from '../../core/seven-tv/import-source';
import { previewOmittedCount, previewReadState } from '../../core/seven-tv/preview-read-state';
import { SevenTvDeleteService } from '../../core/seven-tv/seven-tv-delete.service';
import { EmoteSetListResponse } from '../../core/seven-tv/seven-tv-emote-set.model';
import { SevenTvEmoteSetService } from '../../core/seven-tv/seven-tv-emote-set.service';
import {
  isValidEntryGeneration,
  parseStrictEntryDate,
  SevenTvEntryTarget,
} from '../../core/seven-tv/seven-tv-entry-target';
import { SevenTvImportService } from '../../core/seven-tv/seven-tv-import.service';
import { SevenTvRestoreService } from '../../core/seven-tv/seven-tv-restore.service';
import { refusedStartMessage, SevenTvRunArbiter } from '../../core/seven-tv/seven-tv-run-arbiter';
import { RunResult } from '../../core/seven-tv/seven-tv-run-engine';
import { SevenTvTokenService } from '../../core/seven-tv/seven-tv-token.service';
import { SevenTvUndoService } from '../../core/seven-tv/seven-tv-undo.service';
import { EmoteTagSummary } from '../../core/tags/emote-tag.model';
import { EmoteTagService } from '../../core/tags/emote-tag.service';
import {
  CreateVoteSessionDialogData,
  openCreateVoteSessionDialog,
} from './create-vote-session-dialog';
import { SetStatusFlushProbeGate } from './set-status-flush-probe-gate';
import { LIVE_EVENT_TYPES, channelLiveUrl } from '../../core/live/live-event.model';
import { CHANNEL_RELOAD_DEBOUNCE_MS, liveReload } from '../../core/live/live-reload';
import { ImportCoverageService } from '../../core/usage/import-coverage.service';
import {
  ImportCoverage,
  allTimeEarliestFor,
  coverageStartFor,
  liveDaysCaptionBaseKey,
  liveKnownFromFor,
  hasImportedDaysBefore,
  importCaptionFor,
  importedToInclusive,
} from '../../core/usage/import-coverage.model';
import { mergeSetView } from '../../core/usage-stats/merge-set-view';
import {
  ChannelUsageSeries,
  EmoteUsageTotal,
  EmoteUsageTotalDto,
} from '../../core/usage-stats/usage-stat.model';
import { UsageStatService } from '../../core/usage-stats/usage-stat.service';
import {
  DateRangeMenu,
  DateRangePreset,
  allTimeStart,
  toIsoDate,
} from '../../shared/datetime/date-range-menu';
import {
  EmoteDrilldownData,
  openEmoteDrilldownDialog,
} from '../../shared/emotes/emote-drilldown-dialog';
import {
  UsageTrend,
  daysInSet,
  isUnderObservation,
  usageTrend,
} from '../../shared/emotes/emote-context';
import { EmoteSetMenu } from '../../shared/emotes/emote-set-menu';
import { EmoteSprite } from '../../shared/emotes/emote-sprite';
import { EmoteSpriteAnimated } from '../../shared/emotes/emote-sprite-animated';
import {
  addedDayKeyOf,
  addedDayKind,
  groupByAddedDay,
  UNKNOWN_ADDED_DAY,
} from '../../shared/emotes/added-day-groups';
import { EmoteUsageFilter } from '../../shared/emotes/emote-usage-filter';
import { UsageRangeMenu } from '../../shared/emotes/usage-range-menu';
import { UsageSparkline } from '../../shared/emotes/usage-sparkline';
import {
  fillOffsetSeries,
  liveDayCaptionKey,
  liveDayCoverage,
  liveDaysFrom,
  NO_LIVE_INFO_KEY,
  offsetsToDates,
  seriesDrift,
  seriesPeak,
} from '../../shared/emotes/usage-series';
import {
  USAGE_BAND_FILL,
  UsageBandKey,
  groupIntoUsageBands,
  topFifthShare,
  usageBandBars,
  usageBandOf,
  usageBandThresholds,
  usageDistribution,
  usageFillPercent,
} from '../../shared/emotes/usage-bands';
import { SlotBudgetBar } from '../../shared/emotes/slot-budget-bar';
import { ExportDialogData, ExportScope, openExportDialog } from '../../shared/export/export-dialog';
import { downloadFile } from '../../shared/export/file-download';
import {
  ExportPurposeId,
  buildUsageExportPurposeDownload,
  toImportRow,
  usageExportPurposeOptions,
} from '../../shared/export/usage-export-purposes';
import {
  ATLAS_CELL_PX,
  ATLAS_ROW_PX,
  ATLAS_STICKY_TOP_PX,
  SIDECAR_GAP_PX,
  atlasColumns,
  atlasRowOfIndex,
  moveInAtlas,
  packAtlasRows,
} from '../../shared/grid/atlas-grid';
import { actionDockHasContent } from '../../shared/seven-tv/action-dock';
import {
  DockOutcomeAnnouncer,
  hiddenByFilterNoticeKey,
  pendingSyncNoticeKey,
} from '../../shared/seven-tv/dock-outcome-announcer';
import { ImportFlowDeps, startImportFlow } from '../../shared/seven-tv/import-flow';
import { ImportProgressSection } from '../../shared/seven-tv/import-progress-section';
import { importScopeIsCurrent } from '../../shared/seven-tv/import-scope';
import { importShortcutDisabled } from '../../shared/seven-tv/import-shortcut';
import {
  ImportTargetChoice,
  openImportTargetDialog,
} from '../../shared/seven-tv/import-target-dialog';
import { ImportTrigger } from '../../shared/seven-tv/import-trigger';
import { DeletableEmote, MassDeletePanel } from '../../shared/seven-tv/mass-delete-panel';
import { RestoreProgressSection } from '../../shared/seven-tv/restore-progress-section';
import { UndoProgressSection } from '../../shared/seven-tv/undo-progress-section';
import { ListSelection } from '../../shared/selection/list-selection';
import { openTagAssignDialog, TagAssignDialogResult } from '../../shared/tags/tag-assign-dialog';
import { Button } from '../../shared/ui/button';
import { EmptyState } from '../../shared/ui/empty-state';
import { NoticeBanner } from '../../shared/ui/notice-banner';
import { SegmentedControl, SegmentedControlOption } from '../../shared/ui/segmented-control';

type SortDirection = 'asc' | 'desc';
type SortKey = 'usage' | 'lastUsed' | 'added';

/**
 * The atlas's group headings: the four usage bands, plus the set view's own trailing group of rows
 * with no counts under the shown set (spec #200, 8.2, E17 — "keine Zählungen unter diesem Set").
 * That group is deliberately not a band: `null` is not a small number, it has no share of usage and
 * no place in the Pareto cut, so it can never be `usageBandOf`'s answer.
 */
type AtlasGroupKey = UsageBandKey | 'uncounted' | AddedGroupKey;

/** The groups of the "Recently added" sort: `day:yyyy-MM-dd` for a local calendar day, or the
 *  trailing group of rows whose add date is unknown. */
type AddedGroupKey = `day:${string}` | 'unknown-date';

/** A row that has a count under the shown set — the only kind bands, sort, sums and fill bars may
 *  ever see (spec F16: every one of them would turn a `null` into a silent `NaN`). */
type CountedEmote = EmoteUsageTotal & { totalUseCount: number };

/** One sentence of the set view's caption line: a translation key plus its parameters. */
interface CaptionSentence {
  readonly key: string;
  readonly params?: Record<string, string | number>;
}

/** Where the non-active view's live 7TV member list stands (spec #200, 8.3). `'none'` = the rows on
 *  screen belong to the active set, which never fetches one (E16). */
type LiveMembersState = 'none' | 'loading' | 'ready' | 'unavailable';

/**
 * Everything the target picker's continuation is allowed to know, frozen at the moment the picker
 * opened: both scopes' rows, the set they came from and the channel that owns it. Held together in
 * one object so no later addition can accidentally re-read a live signal for just one of them —
 * a mix of captured and freshly read values is precisely the defect this replaces.
 */
interface CapturedImportScope {
  readonly channelName: string;
  readonly emoteSetId: string;
  readonly selection: readonly ImportRow[];
  readonly visible: readonly ImportRow[];
  /** How many entries 7TV counts but does not list in the source set (#457) — captured with the
   *  rows, from the same member list. `null` unless that list was a gap read (the active view,
   *  a complete list). */
  readonly sourceOmittedCount: number | null;
}

/**
 * `openExport`'s counterpart to `CapturedImportScope` — same reasoning (see `openImportTarget`'s
 * docstring), now applying to the export dialog too since the emote-list purpose put a file path
 * that reads `emoteSetId` behind it. Holds the page's `EmoteUsageTotal` rows rather than `ImportRow`s
 * because the two usage branches (CSV/JSON) need the full totals; only the emote-list purpose
 * narrows them, inside `buildUsageExportPurposeDownload`.
 *
 * `channelName`/`from`/`to` are read from `totalsChannel`/`totalsRange`, not from
 * `channelName()`/`from()`/`to()` — those move the instant a range change or a live reload starts,
 * while `totalsChannel`/`totalsRange` only move once that reload's rows have actually landed (see
 * their declarations). Reading the live signals here would let the capture pair rows from one
 * query with the channel/range label of a newer, still in-flight one.
 */
interface CapturedExportScope {
  readonly channelName: string;
  readonly emoteSetId: string | null;
  /** The same set's display name (spec 7.4), read from the dropdown's own list
   *  (`shownSetSummary`) at the same moment as `emoteSetId` — `null` alongside it whenever there
   *  is no set, and also whenever the list simply has not (or no longer) named that id. */
  readonly emoteSetName: string | null;
  readonly from: string;
  readonly to: string;
  readonly filtered: boolean;
  readonly selection: readonly EmoteUsageTotal[];
  readonly visible: readonly EmoteUsageTotal[];
}

// Sorting a never-used emote needs a position, not a crash. It is the deadest thing in the list, so
// it sorts as older than any real date: descending (most recent first) puts them at the very end,
// ascending puts them at the front, and either way they stay together instead of scattering.
/** Coverage scope marker for "the channel's active set, id unknown"; outside the set-id alphabet. */
const ACTIVE_COVERAGE_SCOPE = '*active';

const NEVER_USED_SORT_VALUE = Number.NEGATIVE_INFINITY;

// Joining a channel does not fill it with emotes right away: POST /join only writes the channel row
// and publishes JOIN to Redis, and the worker resolves the 7TV set a beat later. Since the overview
// navigates straight into the workspace, the user reliably landed inside that window and saw an
// empty grid that only a manual reload fixed.
//
// What ends that wait is the `channel.synced` event, not a clock: it fires the moment the worker has
// written the set, and the live subscription in the constructor already reloads status and totals
// from it. The offsets below are only the fallback for an event that never arrives — a dropped SSE
// frame, a connection reopened mid-sync. Three probes, where this used to fire fifteen two-second
// ticks: each one is a request against the very rate limit issue #33 is about, and a fourth would
// say nothing a slightly later third does not. The first covers the ordinary one-or-two-second
// sync, the second a slow 7TV, and the last closes the same 30-second window as before — after
// which the ordinary "no active emotes" state is the honest answer.
const SYNC_PROBE_DELAYS_MS = [2000, 8000, 30000];

// A shown sync-failure reason is already a true statement, not a blind wait — this is NOT the
// abolished sync burst coming back (see awaitSync below): the page has something to say the whole
// time, it just has to keep saying the right thing. Nothing tells an open page when that changes:
// SyncChannelAsync returns null both when a sync fails again (case 1: the reason itself can flip,
// e.g. no_seventv_account -> no_active_emote_set once someone registers) and when it succeeds but
// changes nothing (case 2: emoteSetSwitched and inventoryChanged both false), so `channel.synced`
// never fires for either case and the live subscription above cannot help. Polling is the fallback.
// 60 s to match the backend's own resync cadence (SevenTv:ResyncIntervalSeconds,
// SevenTvPeriodicResyncWorker) — asking faster could not possibly see a fresher answer than that
// floor allows, so there is nothing to buy by polling twice as often as the thing being polled for
// can itself change. This used to be 30 s, halving the worst-case staleness against that same
// floor; issue #33 traded that headroom back for halving the request rate a page with a visible
// reason keeps up for as long as it stays open.
const SYNC_FAILURE_RECHECK_INTERVAL_MS = 60000;

// Minimum spacing between two of the series refetches a drift triggers (plan 377, 2.11). A
// slot used for the first time after the series loaded reads as stale too, and the
// usage flush that reports it comes every 30 s — without a floor, a busy channel would spend a permit
// of the 40/min InteractiveRead bucket on every flush. 60 s to match the backend's periodic resync,
// the same floor as the recheck above: slots settle in its REST reconcile, so asking more often
// than it runs can hardly see a fresher answer.
const SERIES_REFETCH_MIN_INTERVAL_MS = 60000;

// Buckets in the distribution strip. Around a hundred is what fits across the content width at one
// readable bar plus gutter — enough to show where the curve's knee sits, few enough that each bar
// stays a bar rather than a hairline.
const DISTRIBUTION_BUCKETS = 96;

// Long enough to read, short enough that a stale notice never lingers — same value and reasoning as
// admin-channels-page's own feedback timer.
const SELECTION_PRUNED_FEEDBACK_MS = 4000;

// The tag acknowledgements (#201, spec 7.0/7.0a) follow the same §4.5 pattern with their own timer:
// they are a different message on a region pair of their own, and must not cut a selection-pruned
// notice short (or be cut short by one).
const TAG_FEEDBACK_MS = 4000;

const TAG_NOT_FOUND_KEY = 'errors.api.tag_not_found';

/**
 * The status message after the assign dialog closed with a result (spec 7.0 step 4): one tag names
 * it ("3 Emotes zu Stronghold hinzugefügt"), several are counted ("… zu 3 Tags"); emotes the server
 * skipped because they had left the set meanwhile (E23) add a second sentence. `emoteCount` is the
 * dialog's own once-per-emote count, never a sum over the tags.
 */
function tagAssignedFeedback(result: TagAssignDialogResult): CaptionSentence[] {
  const count = result.emoteCount;
  const sentences: CaptionSentence[] = [
    result.tagNames.length === 1
      ? {
          key: pluralKey(count, 'tags.feedback.assigned'),
          params: { count, tag: result.tagNames[0] },
        }
      : {
          key: pluralKey(count, 'tags.feedback.assignedMany'),
          params: { count, tags: result.tagNames.length },
        },
  ];
  const skipped = result.skippedNotInSetCount;
  if (skipped > 0) {
    sentences.push({
      key: pluralKey(skipped, 'tags.feedback.skippedNotInSet'),
      params: { count: skipped },
    });
  }
  return sentences;
}

function isUsageBand(key: AtlasGroupKey): key is UsageBandKey {
  return key in USAGE_BAND_FILL;
}

function addedGroupKeyOf(dayKey: string): AddedGroupKey {
  return dayKey === UNKNOWN_ADDED_DAY ? 'unknown-date' : `day:${dayKey}`;
}

function isCounted(emote: EmoteUsageTotal): emote is CountedEmote {
  return emote.totalUseCount !== null;
}

function byName(a: EmoteUsageTotal, b: EmoteUsageTotal): number {
  return a.emoteName.localeCompare(b.emoteName, undefined, { sensitivity: 'base' });
}

/**
 * The key a `/series` entry and a grid row meet on (plan 377, F4): the slot for a slot card and a
 * slot entry, the 7TV id for an emote-mode row and an emote-mode entry. Read the same way on both
 * sides, so the two can never disagree about which form applies.
 */
function seriesJoinKey(item: { slotId: string | null; sevenTvEmoteId: string }): string {
  return item.slotId ?? item.sevenTvEmoteId;
}

/** The (channel, set, range) a `/totals` or `/series` request was made for, as sent. */
interface SeriesScope {
  readonly channelName: string;
  readonly emoteSetId: string | null;
  readonly from: string;
  readonly to: string;
}

function seriesScopeKey(scope: SeriesScope | null): string | null {
  return scope && `${scope.channelName}|${scope.emoteSetId ?? ''}|${scope.from}|${scope.to}`;
}

/** The 7TV ids of `emotes`, each once, in first-appearance order — what every per-emote write
 *  (tags, ballots) sends when two slot cards of one emote are marked (plan 377, 2.5). */
function selectedSevenTvIds(emotes: readonly EmoteUsageTotal[]): string[] {
  return [...new Set(emotes.map((emote) => emote.sevenTvEmoteId))];
}

/**
 * How one marked `'live'` card enters a delete run (plan 378, section 3). An **entry row** removes
 * exactly the card's one set entry, by its alias, and is reported with its generation; an **id
 * row** removes every entry of the 7TV id, as every row did before slots; a **held** card does not
 * reach the run at all.
 */
type DeleteRowKind =
  | { readonly kind: 'entry'; readonly target: SevenTvEntryTarget }
  | { readonly kind: 'id' }
  | { readonly kind: 'held' };

/**
 * The {@link DeleteRowKind} of a marked `'live'` card:
 *
 * - a **slot card** is an entry row once its add date is 7TV's (`firstSeenAtFromRest`) — the date
 *   goes into the target verbatim, so the report sends the very string the server compares against;
 *   a provisional slot card is held (spec D11: the next reconciliation dates it);
 * - a **per-entry Klasse-3 card** (a live entry without a counted row in a slot response) is an
 *   entry row without a slot, bound and reported by 7TV's own add date (`liveAddedAt`, plan 378,
 *   R1 a); without a date it is held;
 * - every other card — an emote-mode row, a grouped Klasse-3 card — is an id row.
 *
 * A target that fails the strict check (`isValidEntryGeneration`: a date the Api would reject, an
 * empty alias) is held as well — fail-closed, because its run would change 7TV and then have its
 * report refused (plan 378, T-6). In emote mode no `/totals` row has a slot and no card is keyed
 * per entry, so every card is an id row, exactly as before.
 */
function deleteRowKindOf(card: EmoteUsageTotal): DeleteRowKind {
  let target: SevenTvEntryTarget | null = null;
  if (card.slotId !== null) {
    const addedAt = card.firstSeenAtFromRest ? parseStrictEntryDate(card.firstSeenAt) : null;
    target =
      addedAt === null
        ? null
        : { slotId: card.slotId, alias: card.emoteName, addedAt, cardKey: card.slotKey };
  } else if (card.slotKey.startsWith('live:')) {
    const addedAt = parseStrictEntryDate(card.liveAddedAt);
    target = addedAt === null ? null : { alias: card.emoteName, addedAt, cardKey: card.slotKey };
  } else {
    return { kind: 'id' };
  }
  return target !== null && isValidEntryGeneration(target)
    ? { kind: 'entry', target }
    : { kind: 'held' };
}

/** The key a delete run gives the entry row of a card (plan 378, 4.3), and its `doneKeys` report:
 *  the card's 7TV id and its `slotKey`, joined by the first `#`. */
function entryRowKey(sevenTvEmoteId: string, slotKey: string): string {
  return `${sevenTvEmoteId}#${slotKey}`;
}

/** `emotes` grouped by 7TV id, groups in first-appearance order, cards in their given order. */
function groupBySevenTvId(emotes: readonly EmoteUsageTotal[]): Map<string, EmoteUsageTotal[]> {
  const groups = new Map<string, EmoteUsageTotal[]>();
  for (const emote of emotes) {
    const group = groups.get(emote.sevenTvEmoteId);
    if (group) {
      group.push(emote);
    } else {
      groups.set(emote.sevenTvEmoteId, [emote]);
    }
  }
  return groups;
}

function sortableLastUsed(lastUsedDate: string | null): number {
  if (!lastUsedDate) {
    return NEVER_USED_SORT_VALUE;
  }

  const parsed = Date.parse(`${lastUsedDate}T00:00:00Z`);
  return Number.isNaN(parsed) ? NEVER_USED_SORT_VALUE : parsed;
}

/**
 * `watchRunSettle`'s reload predicate for all four run kinds (delete, restore, import, undo). A row
 * with a confirmed step but not all of them (a Replace/full gap, or an addOnly row short of its
 * ADDs) may have changed the target set on 7TV without ever reaching `done`; a row still `unknown`
 * after the re-read might have too, since nothing in the run can tell. Delete and restore are
 * single-step, so for them this is equivalent to `done || unknown` — a cancelled or plain-failed row
 * never confirms a step.
 */
function mayHaveChangedTheSet(result: RunResult): boolean {
  return (
    result.doneKeys.length > 0 ||
    result.items.some((item) => item.completedSteps >= 1 || item.status === 'unknown')
  );
}

@Component({
  selector: 'app-usage-stats-page',
  imports: [
    Button,
    EmptyState,
    NgOptimizedImage,
    NoticeBanner,
    ScrollingModule,
    EmoteSprite,
    EmoteSpriteAnimated,
    DockOutcomeAnnouncer,
    ImportProgressSection,
    MassDeletePanel,
    RestoreProgressSection,
    UndoProgressSection,
    ImportTrigger,
    SlotBudgetBar,
    DateRangeMenu,
    EmoteSetMenu,
    SegmentedControl,
    UsageRangeMenu,
    UsageSparkline,
    TranslocoPipe,
  ],
  templateUrl: './usage-stats-page.html',
})
export class UsageStatsPage {
  readonly channelName = input.required<string>();

  private readonly usageStatService = inject(UsageStatService);
  private readonly emoteAdminService = inject(EmoteAdminService);
  /** Threaded through to `ImportFlowDeps` (`loadImportTarget`'s live-list collaborator for a
   *  non-active/untracked target, spec F5) and, since T4.2, used directly here for the set-dropdown's
   *  own list request (`emoteSetListResource` below). */
  private readonly emoteSetService = inject(SevenTvEmoteSetService);
  private readonly importCoverageService = inject(ImportCoverageService);
  /** Only for `filterAlreadyPresent`'s direct read against 7TV (#149 P1 fix, via `import-flow.ts`)
   *  — every other read on this page goes through `emoteAdminService`. */
  private readonly httpClient = inject(HttpClient);
  private readonly channelService = inject(ChannelService);
  private readonly languageService = inject(LanguageService);
  /** Only for `refusedStartNotice` below, which builds the blocking kind's noun outside the
   *  template pipe (transloco's own interpolation only substitutes a param's literal text, never a
   *  second, nested key). */
  private readonly translocoService = inject(TranslocoService);
  private readonly deleteService = inject(SevenTvDeleteService);
  private readonly restoreService = inject(SevenTvRestoreService);
  private readonly importService = inject(SevenTvImportService);
  /** The parent `channel-workspace-layout.ts` already injects this (F9), so it exists and is
   *  registered with the run arbiter before this (lazily loaded) page ever mounts; injected again
   *  here because the page reads it directly — `undoShown`/`undoNoticePending` below and the settle
   *  watcher (`watchRunSettle`) — not for the registration timing. */
  private readonly undoService = inject(SevenTvUndoService);
  private readonly tokenService = inject(SevenTvTokenService);
  private readonly tagService = inject(EmoteTagService);
  /** Read here only for the header button's lock (#72, R1) — the template needs it too, hence
   *  `protected` rather than `private`, mirroring the same choice on the mass-delete panel and the
   *  restore panel (#70, Task 4; see docs/DECISIONS.md). */
  protected readonly arbiter = inject(SevenTvRunArbiter);
  private readonly dialog = inject(Dialog);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dockClearance = inject(DockClearanceService);

  /**
   * Capability, not layout: no 7TV write access without a mouse. The write token can only be
   * obtained from DevTools' local-storage view on 7tv.app, which a phone does not have — so
   * selection, mass delete and protocol re-import are desktop work, and the tap on a cell is freed
   * up to mean one thing (see onCellClick). Width stays responsible for what fits; this is
   * responsible for what can be operated.
   */
  protected readonly isCoarse = inject(PointerModeService).isCoarse;

  // The sheet element is what the column count is measured against — see atlasColumns() for why the
  // window's width was the wrong ruler. Unconditionally rendered (it wraps the loading, empty and
  // atlas states alike) so `required` can never miss it.
  private readonly sheetRef = viewChild.required<ElementRef<HTMLElement>>('sheet');
  private readonly stickyBarRef = viewChild.required<ElementRef<HTMLElement>>('stickyBar');
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  /** The rendered `.app-dock` element, or `undefined` whenever the template's own
   *  `@if (dockVisible() && !isCoarse())` does not mount it — not `.required`, unlike sheetRef/
   *  stickyBarRef above, because a fresh mount, an empty selection or a coarse pointer all make it
   *  legitimately absent. The constructor effect below measures it rather than requiring it. */
  private readonly dockRef = viewChild<ElementRef<HTMLElement>>('dock');

  /** The dock's own rendered height, in px — mirrored into `DockClearanceService.reserve()` below
   *  and reused here for the page's own `pb-40` content guard (usage-stats-page.html), so both
   *  guards read the one measured number instead of drifting apart. Zero whenever the dock is not
   *  mounted at all. */
  protected readonly dockHeightPx = signal(0);

  // The route guard admits 7TV editors (canViewUsageStats), but creating a vote session is a
  // management action (ChannelManagementAuthorizationFilter on the endpoint) — the button only
  // shows where the click can succeed. Same pattern as VoteSessionListPage's own header link,
  // gated behind the identical canManage computed.
  private readonly permissionsResource = rxResource({
    params: () => this.channelName(),
    stream: ({ params }) => this.channelService.getPermissions(params),
  });
  protected readonly canManage = computed(
    () => this.permissionsResource.value()?.canManage ?? false,
  );
  /**
   * Tag maintenance is open to everyone who may see this page (managers and 7TV editors), the same
   * audience as the server's usage-stats check on the tag routes. Deliberately not `canManage`:
   * mass delete, vote sessions and the settings stay manager-only.
   */
  protected readonly canEditTags = computed(
    () => this.permissionsResource.value()?.canViewUsageStats ?? false,
  );
  // hasValue(), not value()?. — an errored resource's value() throws. Gates the automatic-sync note:
  // the worker only re-reads active channels, so the note would be false for a deactivated one.
  protected readonly botActive = computed(
    () => this.permissionsResource.hasValue() && this.permissionsResource.value().isBotActive,
  );

  // A computed, not a field read in the constructor: channelName is a required input and reading it
  // during construction throws NG0950. computed() is lazy, so the first read happens inside
  // liveReload's toObservable effect, by which time the input is set.
  private readonly liveUrl = computed(() => channelLiveUrl(this.channelName()));

  protected readonly cellPx = ATLAS_CELL_PX;
  protected readonly rowHeight = ATLAS_ROW_PX;
  protected readonly sheetWidth = signal(0);
  protected readonly columns = computed(() => atlasColumns(this.sheetWidth()));

  /** Where the sidecar pins, measured against the toolbar rather than hard-coded — the filter row
   *  wraps into one, two or three rows depending on the width, and a fixed offset would leave a gap
   *  at one end and clip the panel's first line at the other. */
  protected readonly sidecarTop = signal(ATLAS_STICKY_TOP_PX + SIDECAR_GAP_PX);

  // trackedSince is not known until the set-status response lands, so the first request uses the
  // widest span the endpoint accepts — identical rows for any channel younger than that. Once the
  // response arrives, the constructor effect below pulls from() forward to the tracking start, so
  // "all time" never keeps claiming a year of data on a channel tracked for days.
  protected readonly from = signal(allTimeStart(null));
  protected readonly to = signal(toIsoDate(new Date()));
  protected readonly sortKey = signal<SortKey>('usage');
  protected readonly sortDirection = signal<SortDirection>('desc');

  protected readonly sortKeyOptions: SegmentedControlOption[] = [
    { value: 'usage', labelKey: 'usageStats.sortByUsage' },
    { value: 'lastUsed', labelKey: 'usageStats.sortByLastUsed' },
    { value: 'added', labelKey: 'usageStats.sortByAdded' },
  ];

  protected readonly sortDirectionOptions: SegmentedControlOption[] = [
    { value: 'desc', labelKey: 'usageStats.sortDescending' },
    { value: 'asc', labelKey: 'usageStats.sortAscending' },
  ];

  // "All time" is the default because this page exists to answer "has this emote ever been used".
  // A rolling 7-day window answered a different question and got it wrong twice over: it made a
  // long-serving emote that had a quiet week look like a deletion candidate, and on a freshly
  // joined channel it reached back before tracking started, so the very first thing a new user saw
  // was the incomplete-data warning banner. Owned here rather than inside the menu so the page can
  // name the range it is showing without reaching into a child; must match from()/to() above.
  protected readonly rangePreset = signal<DateRangePreset>('all');

  /**
   * The `/totals` rows exactly as the last successful request returned them, and the set they were
   * answered for — fixed when the request went out and never re-derived afterwards: the explicit
   * set, or for a request without one (the endpoint's active-set fallback, spec 6.5) the active id
   * known at that moment, or `null` = unknown when none was known. Written together, in
   * `loadTotals`' success branch only, so the pair always describes one answer — the same
   * discipline as `totalsChannel`/`totalsRange` below.
   */
  private readonly totalsRows = signal<EmoteUsageTotalDto[]>([]);
  private readonly totalsSetId = signal<string | null>(null);
  /** Whether those rows were requested as a non-active set's view — the set against the active id
   *  known at request time. Written with the pair above, in the same place, for the same reason. */
  private readonly totalsNonActive = signal(false);

  /**
   * The grid's rows: the `/totals` rows unioned with the shown set's live 7TV membership
   * (`mergeSetView`, spec #200 7.1, E16). In the active set's view this is a lossless 1:1 mapping —
   * no live list is ever fetched there — so every consumer that predates set views sees exactly the
   * rows it always did. In a non-active view the union only happens once the member list is there
   * (`liveMembers`); until then `viewLoading()` keeps the skeleton up (8.3), and without a readable
   * list the rows stay the DB rows alone.
   *
   * Keyed by `slotKey` everywhere below (plan 377, 2.3): the `slotId` of a slot card, the 7TV id of
   * an emote-mode row or a grouped live member (as before slots), a `live:` key per entry for a
   * live member without a counted row in a slot response. A live member without a counted row has
   * no `Emote.Id` at all, and two of those must still be two distinct cells (NG0955, AK 54/55);
   * two slot cards of one emote share their 7TV id and must still be two cells (AK 34).
   */
  protected readonly emotes = computed<EmoteUsageTotal[]>(() => {
    const rows = this.totalsRows();
    if (this.liveMembersState() === 'none') {
      return mergeSetView(rows, null, true);
    }
    // `'left'` rows (counted under this set, no longer in it on 7TV) are dropped here: the active
    // set's view never shows an archived emote, and the asymmetry misled a moderator into copying
    // removed emotes. Dropped *before* every consumer below, so bands, sums, the Pareto denominator,
    // the count, mark-all and the drilldown never see them. Rows that ARE in the set but carry no
    // counts (E17) stay. Without a readable member list `mergeSetView` marks everything `'live'`;
    // the shared set-view lock covers the actions in that state.
    const members = this.liveMembers();
    const merged = mergeSetView(rows, members?.emotes ?? null, false);
    // Departure may only be inferred from a COMPLETE list: with any other one (a gap read, #457,
    // or an inconsistent one), a counted emote missing from the list may well still be in the set,
    // so nothing is hidden. Its `'left'` row stays visible and stays out of deleting, voting and
    // copying (each of them takes `'live'` rows only); the caption says why. The partial list's
    // extra live-only rows stay visible — they are real members.
    const readState = this.liveMembersReadState();
    return readState !== null && readState !== 'complete'
      ? merged
      : merged.filter((row) => row.membership === 'live');
  });
  protected readonly setStatus = signal<EmoteSetStatus | null>(null);
  /**
   * The channel's active set — but only once the status on hand belongs to the channel in the URL.
   * `setStatus()` keeps the previous channel's answer until the new one lands (see
   * `setStatusChannel`), and every consumer of this id (the dropdown's fallback, the `/totals` and
   * `/series` request, the dock's delete target) would otherwise ask the new channel about the old
   * channel's set for exactly that window. `null` = not known for this channel (yet, or at all).
   */
  protected readonly activeEmoteSetId = computed(() =>
    this.setStatusChannel() === this.channelName()
      ? this.setStatus()?.activeEmoteSetId || null
      : null,
  );
  protected readonly trackedSince = computed(() => this.setStatus()?.trackedSince ?? null);

  // --- Imported coverage (chat-log backfill, spec 2026-10-09 §7) ---------------------------------

  /**
   * Which days of the shown set came from a chat archive. Asked for the dropdown's set once the set
   * list has confirmed it (the same hold-back as the rows, `awaitingEmoteSetId`) and never without a
   * known set: a channel without an active set has nothing imported to disclose. The scope is part of
   * the answer so that a stale one can never be read for another set.
   */
  /**
   * What the coverage is asked for: the dropdown's set, or — only on the degraded path — the channel's
   * *active* set by leaving the parameter out (§5.6). That path is: the set status of this channel
   * failed (so no active id is known), and the URL names no set, so `/totals` is answered through the
   * server's own active-set fallback all the same. Without this, those numbers would show with no
   * range and no source link while the coverage endpoint is healthy. As soon as the status succeeds
   * the scope switches to the then-known set; there is never both. `null` = nothing to ask.
   * The sentinel starts with `*`, outside the set-id alphabet, like `UsageStatService`'s markers.
   */
  private readonly importCoverageScope = computed<string | null>(() => {
    const emoteSetId = this.selectedEmoteSetId();
    if (this.awaitingEmoteSetId()) {
      return emoteSetId;
    }
    if (emoteSetId === null && this.setStatusFailedChannel() === this.channelName()) {
      return ACTIVE_COVERAGE_SCOPE;
    }
    return emoteSetId;
  });

  private readonly importCoverageResource = rxResource({
    params: () => {
      const scope = this.importCoverageScope();
      return scope === null || this.awaitingEmoteSetId()
        ? undefined
        : { channelName: this.channelName(), scope };
    },
    stream: ({ params }) =>
      this.importCoverageService
        .getCoverage(
          params.channelName,
          params.scope === ACTIVE_COVERAGE_SCOPE
            ? { kind: 'active' }
            : { kind: 'set', emoteSetId: params.scope },
        )
        .pipe(map((coverage) => ({ ...params, coverage }))),
  });

  /**
   * The last coverage read successfully for the scope now on screen. A failed refetch (a flush-driven
   * reload that hits a 429, say) keeps serving it instead of dropping the attribution from numbers
   * that stay on screen; a different channel or set starts over with nothing latched. The first read
   * failing leaves the plain sentence — the numbers then have no disclosure, which is the same
   * degraded state as the disclosure endpoint being down. `hasValue()` guards `.value()`, which
   * re-throws once the resource errored.
   */
  private readonly lastImportCoverage = signal<{
    readonly channelName: string;
    readonly scope: string;
    readonly coverage: ImportCoverage;
  } | null>(null);

  protected readonly importCoverage = computed<ImportCoverage | null>(() => {
    const scope = this.importCoverageScope();
    const read = this.importCoverageResource.hasValue()
      ? this.importCoverageResource.value()
      : this.lastImportCoverage();
    return read?.channelName === this.channelName() && read.scope === scope ? read.coverage : null;
  });

  /** Wording keys of the first caption sentence, or `null` = the plain tracked-since sentence. */
  protected readonly importCaption = computed(() => importCaptionFor(this.importCoverage()));

  /** Where reliable counting starts for this set (D34/D49) — a date, or the full `trackedSince`
   *  timestamp whenever the live start governs, so nothing changes for a channel without imports. */
  protected readonly coverageStart = computed(() => {
    const since = this.trackedSince();
    if (!since) {
      return null;
    }
    const sinceDate = since.slice(0, 10);
    const start = coverageStartFor(this.importCoverage(), sinceDate);
    return start === sinceDate ? since : start;
  });

  /**
   * Whether the coverage question for the scope on screen has an answer, a failure included — or has
   * none to wait for. "All time" waits for this (`rangeResolved`): its start depends on the viewed
   * set's first imported day, and asking before would fetch the grid twice. Matches the answer's own
   * channel/set (`importCoverage()`), so a set switch is unsettled until the new set answers; a
   * failed first read settles it as "nothing imported" (the plain tracking start).
   */
  private readonly importCoverageSettled = computed(() => {
    if (this.importCoverageScope() === null) {
      return true;
    }
    if (this.awaitingEmoteSetId()) {
      return false;
    }
    return (
      this.importCoverage() !== null ||
      (this.importCoverageResource.status() === 'error' && !this.importCoverageResource.isLoading())
    );
  });

  /** Where "all time" starts: the earliest imported day of the viewed set if before the tracking
   *  start, else the tracking start. Date-only. */
  protected readonly allTimeEarliest = computed(() =>
    allTimeEarliestFor(this.importCoverage(), this.trackedSinceDate()),
  );

  /** The date the "range starts before" warning names, and whether imported days precede it. */
  protected readonly rangeBeforeTrackingKey = computed(() =>
    hasImportedDaysBefore(this.importCoverage(), this.coverageStart()?.slice(0, 10) ?? null)
      ? 'usageStats.rangeBeforeTrackingPatchy'
      : 'usageStats.rangeBeforeTracking',
  );

  /** The last imported day itself (the wire's `importedTo` is exclusive). */
  protected readonly importedToInclusiveDate = computed(() => {
    const coverage = this.importCoverage();
    return coverage ? importedToInclusive(coverage) : null;
  });

  // --- Set dropdown (spec #200, 8.1) --------------------------------------------------------
  //
  // `emoteSetId` in the URL means "follow the active set" when empty (T4.0 decision (a), operator
  // decision 2026-09-21) — never the active id written out. `listQueryState` is built for paginated
  // lists, but this page has exactly the shape it already solves (a filter value that must survive
  // reload/deep-link/back, replace rather than push, defaults stripped from the URL), so this reuses
  // it as a plain field rather than hand-rolling those same rules a sixth time
  // (core/routing/list-query-state.ts's own doc comment).
  private readonly setQuery = listQueryState({ emoteSetId: '' });
  private readonly emoteSetIdParam = computed(() => this.setQuery.params().emoteSetId);

  /**
   * The channel's set list for the dropdown — loaded once per channel (E19: never re-triggered by a
   * set switch, and the constructor's live-reload subscription never touches it either, only a loud
   * `channel.synced` reload does, explicitly, further down). `rxResource` rather than a hand-rolled
   * subscription because nothing here needs the bespoke channel/range bookkeeping `setStatus`/
   * `emotes` carry — a stale answer surviving one tick into a channel switch is the same acceptable
   * staleness `permissionsResource` above already has.
   */
  private readonly emoteSetListResource = rxResource({
    params: () => this.channelName(),
    stream: ({ params }) => this.emoteSetService.listChannelEmoteSets(params),
  });
  /**
   * `hasValue()` guards `.value()` deliberately: a `resource()`'s `.value()` *re-throws* the load
   * error once `status()` is `'error'` (Angular's own contract for it — a plain `?? null` around it
   * still crashes, because the throw happens before the `??` ever sees a value to fall back on).
   * Found live (2026-09-21): a 503/502 on `/emote-sets` took the whole page down through this
   * computed rather than degrading it — every `data-atlas-index` cell along with it, since the read
   * happens inside a template binding and Angular has nothing to catch it with.
   */
  /**
   * The last set list that was read successfully, and the channel it belongs to (operator decision
   * 2026-09-22). Once a channel's list has been read, a later failed reload — the loud
   * `channel.synced` one, typically a 503/429 from 7TV — must not take it away: the page keeps
   * serving this answer, so neither the pin below nor a silent fallback to the active set can be
   * triggered by a background request nobody asked for. Keyed by channel, so a channel switch starts
   * over with nothing latched.
   */
  private readonly lastReadSetList = signal<{
    readonly channelName: string;
    readonly list: EmoteSetListResponse;
  } | null>(null);

  protected readonly emoteSetList = computed<EmoteSetListResponse | null>(() => {
    if (this.emoteSetListResource.hasValue()) {
      return this.emoteSetListResource.value();
    }
    const latched = this.lastReadSetList();
    return latched?.channelName === this.channelName() ? latched.list : null;
  });
  /** Only the first read of a channel's list shows as busy — a background reload keeps serving the
   *  list on hand (`lastReadSetList`) and must not flip the trigger to "loading" under the user. */
  protected readonly emoteSetListLoading = computed(
    () => this.emoteSetListResource.isLoading() && this.emoteSetList() === null,
  );
  /** Unreadable in the sense that matters: failed, with no successfully read list for this channel
   *  to fall back on. A failed *re*load after a good read is not "unavailable" (decision
   *  2026-09-22) — see `lastReadSetList`. */
  protected readonly emoteSetListUnavailable = computed(
    () => this.emoteSetListResource.error() !== undefined && this.emoteSetList() === null,
  );

  /**
   * Set once the set list has failed to load for the channel now on screen *before it was ever read
   * successfully* (operator decisions 2026-09-21, #3, refined 2026-09-22): an unreadable list can
   * neither confirm nor reject a `emoteSetId` from the URL, so the page shows the active set — and
   * keeps showing it even once a later read (the loud `channel.synced` reload) succeeds, because
   * jumping the view to a set nobody just chose, mid-session, would be worse than staying on the
   * degraded but stable answer. Two things lift it: a channel switch (it is keyed by channel), and an
   * explicit choice in the dropdown (`onEmoteSetSelected`) — the pin never moves the view unrequested,
   * but a deliberate choice is never ignored. A list that *was* read once never pins at all: a later
   * failed reload is absorbed by `lastReadSetList`.
   */
  private readonly pinnedToActiveChannel = signal<string | null>(null);
  protected readonly isPinnedToActiveSet = computed(
    () => this.pinnedToActiveChannel() === this.channelName(),
  );

  /**
   * The set this page actually shows. Resolves the URL's `emoteSetId` against the set list and every
   * fallback rule spec 8.1 and the operator's 2026-09-21 decisions name: `''` (or a pinned channel)
   * follows the active set; while the list is still loading this already answers with the active set
   * as a safe default ({@link awaitingEmoteSetId} is what actually holds the totals/series request
   * back, not this); an id the list does not confirm as `kind === 'NORMAL'` — unknown, or hidden
   * (decision #4, a `PERSONAL`/`GLOBAL`/`SPECIAL` id counts exactly like unknown) — falls back to
   * the active set, silently.
   */
  protected readonly selectedEmoteSetId = computed<string | null>(() => {
    const active = this.activeEmoteSetId();
    const param = this.emoteSetIdParam();
    if (param === '' || this.isPinnedToActiveSet()) {
      return active;
    }
    const list = this.emoteSetList();
    if (list === null) {
      return active;
    }
    const match = list.sets.find((set) => set.id === param && set.kind === 'NORMAL');
    return match ? match.id : active;
  });

  /** The selected set's own name, for `app-import-trigger`'s confirm-dialog title (spec 8.6, T4.5)
   *  — `null` when the list has not (or no longer) named it, which `toImportTarget`
   *  (`import-trigger.ts`) then falls back to the id for, same as every other unnamed set. */
  protected readonly selectedEmoteSetName = computed(
    () =>
      this.emoteSetList()?.sets.find((set) => set.id === this.selectedEmoteSetId())?.name ?? null,
  );

  /**
   * True only while a `emoteSetId` the URL actually carries cannot yet be trusted or rejected,
   * because the set list for this channel has not answered — holds the totals/series load back the
   * same way `rangeResolved` already holds it back for "all time" (T4.2 decision #2), so a fresh
   * mount/deep-link never fires one request for the active set only to immediately refetch for the
   * URL's real target, and never shows a spurious #94 selection-pruned notice for that first, wrong
   * answer. `false` whenever there is nothing in the URL to wait for (decision #2: "ohne id in der
   * URL, don't wait").
   */
  protected readonly awaitingEmoteSetId = computed(() => {
    if (this.emoteSetIdParam() === '' || this.isPinnedToActiveSet()) {
      return false;
    }
    return this.emoteSetList() === null;
  });

  /**
   * True once the list has answered and the URL's id is confirmed neither the active set nor a
   * selectable (`NORMAL`) member of it — the one case that must silently clean the URL rather than
   * just fall back for this render (decision #3: a *readable* list that rejects the id removes it;
   * an *unreadable* one keeps it, because removing it would discard information a later successful
   * read could still have used).
   */
  private readonly shouldClearStaleEmoteSetIdParam = computed(() => {
    const param = this.emoteSetIdParam();
    if (param === '' || this.isPinnedToActiveSet()) {
      return false;
    }
    const list = this.emoteSetList();
    if (list === null) {
      return false;
    }
    return !list.sets.some((set) => set.id === param && set.kind === 'NORMAL');
  });

  // --- Set view (spec #200, 8.2-8.5) -----------------------------------------------------------

  /**
   * The set the rows on screen belong to — their fixed identity (`totalsSetId`), `null` when they
   * were answered while no active set was known. Deliberately **not** `totalsSetId ?? today's active
   * id`: rows fetched through the endpoint's fallback while the status request had failed would
   * otherwise be relabelled retroactively as whatever set the status names once it recovers — after
   * a 7TV set switch in between, one set's rows under another set's name, with every write path
   * open. An unknown identity never equals a known selected set, so `viewSwitching` keeps writes
   * locked until rows answered for an explicit, known set land (spec §36, unknown active set).
   */
  private readonly shownSetId = computed(() => this.totalsSetId());

  /**
   * Whether the rows on screen were loaded as a view of a set other than the channel's active one —
   * decided when they were *requested* (`totalsNonActive`, written together with the rows), not
   * re-derived from today's active id. Between a dropdown switch and the new rows landing the sheet
   * still shows the previous set's rows, and when a sync makes the viewed set the active one, the
   * rows on screen are still the ones merged as a non-active view until the reload
   * (`viewKindStale`) replaces them — every lock and caption below has to describe what is on
   * screen, never what is about to be.
   */
  protected readonly isNonActiveView = computed(() => this.totalsNonActive());

  /**
   * True while the rows on screen were loaded under a different active set than the one known now —
   * the viewed set just became (or stopped being) the channel's active set. The constructor reloads
   * the rows the moment this turns true; until they land, `viewSwitching` locks every write path, so
   * a delete can never be offered on rows merged for the other kind of view.
   */
  private readonly viewKindStale = computed(() => {
    const shown = this.totalsSetId();
    if (shown === null) {
      return false;
    }
    return this.totalsNonActive() !== (shown !== this.activeEmoteSetId());
  });

  /**
   * "Selected ≠ shown": the dropdown (or the URL, or a channel switch) already names a set whose rows
   * are not on screen yet — in flight, or failed — or the rows on screen are stale in kind
   * (`viewKindStale`). The same predicate `importScopeCurrent` guards the push with; here it also
   * locks deleting and voting with a visible reason (`deleteLockReasonKey`), because the dock stays
   * mounted across a set switch and would otherwise offer a 7TV delete in the active set while
   * another set is already chosen.
   */
  protected readonly viewSwitching = computed(
    () => this.shownSetId() !== this.selectedEmoteSetId() || this.viewKindStale(),
  );

  /**
   * Whether the set status has come back for the channel in the URL, successfully or not. Until it
   * has, `activeEmoteSetId()` is `null` and "the chosen set is not the active one" cannot be told
   * apart from "the active set is not known yet" — a deep link to the active set would then ask
   * for its member list, and a deep link to another set would ask twice (the status landing
   * recomputes the params and the resource cancels the first request), each of them a permit spent
   * at the Api's limiter. `setStatusFailedChannel` is never cleared (accepted gap: X failed → Y →
   * back to X opens the gate early).
   */
  private readonly setStatusOutcomeKnown = computed(
    () =>
      this.setStatusChannel() === this.channelName() ||
      this.setStatusFailedChannel() === this.channelName(),
  );

  /**
   * The member list's request key: defined only for a chosen set that is not the active one, and
   * only once the status outcome is known. Structural equality, so a recompute without a content
   * change hands the resource the same params and cancels nothing.
   */
  private readonly liveMembersParams = computed(
    () => {
      if (!this.setStatusOutcomeKnown()) {
        return undefined;
      }
      const emoteSetId = this.selectedEmoteSetId();
      return emoteSetId !== null && emoteSetId !== this.activeEmoteSetId()
        ? { channelName: this.channelName(), emoteSetId }
        : undefined;
    },
    {
      equal: (a, b) =>
        a === b || (a?.channelName === b?.channelName && a?.emoteSetId === b?.emoteSetId),
    },
  );

  /**
   * The chosen non-active set's live 7TV member list (spec 8.3, E16) — requested beside `/totals`
   * and `/series` when a non-active set is selected, never for the active set. Bound to the selected
   * set, not to any reload: a silent `usage.flushed` reload never touches it; the loud ones
   * (`channel.synced`, the refresh button) reload it explicitly and ask the Api to bypass its cache
   * (`reloadLiveMembers`). Read through `liveMembers`/`liveMembersState` only — `.value()` re-throws
   * in the error state (see `emoteSetList`).
   */
  private readonly liveMembersResource = rxResource({
    params: () => this.liveMembersParams(),
    stream: ({ params }) => {
      const asked = this.liveMembersRefreshFor;
      this.liveMembersRefreshFor = null;
      const refresh =
        asked?.channelName === params.channelName && asked.emoteSetId === params.emoteSetId;
      // Cached, not the plain method: switching back to a recently-shown set within the cache's
      // TTL must cost no request at all (operator decision 2026-09-22) — see
      // SevenTvEmoteSetService.loadCachedEmoteSetPreview's doc for the TTL and why these are the only
      // callers that get it. `refresh` (channel.synced, the refresh button) still bypasses it.
      return this.emoteSetService.loadCachedEmoteSetPreview(params.channelName, params.emoteSetId, {
        refresh,
      });
    },
  });

  /**
   * The member list a loud reload was asked for (`reloadLiveMembers`) — read and cleared by the
   * stream above, so only that one request carries `refresh: true` (spec 8.3: the loud reload fetches
   * the list anew; a params-driven load after a set switch may use the Api's cache). A plain field,
   * not a signal: it must never itself retrigger the resource.
   *
   * Also the mark a settled run of our own leaves for a non-active target set that is not the chosen
   * one (restore-per-set spec, addendum N2): the next load of exactly that set bypasses the cache,
   * and the next load of any other set — or a channel switch — drops the mark.
   *
   * A refused `reloadLiveMembers` puts back what it found rather than clearing it (#293).
   */
  private liveMembersRefreshFor: {
    readonly channelName: string;
    readonly emoteSetId: string;
  } | null = null;

  /**
   * Where the member list of the set on screen stands. `'loading'` only while a request is actually
   * in flight — never derived from "the list does not match the rows", which used to stay true
   * forever once the rows' own request failed after a switch (the member list then either belonged
   * to the new set or was idle) and so kept the skeleton up with the refresh button disabled.
   * Anything settled that is not the shown set's list is `'unavailable'`; whether the view is
   * mid-switch is `viewSwitching`'s business, not this one's.
   */
  protected readonly liveMembersState = computed<LiveMembersState>(() => {
    // Gate closed with a set chosen: the request has not been allowed to start yet (the status
    // decides whether the chosen set is the active one), which is neither 'none' nor 'unavailable'.
    if (!this.setStatusOutcomeKnown() && this.selectedEmoteSetId() !== null) {
      return 'loading';
    }
    if (!this.isNonActiveView()) {
      return 'none';
    }
    const resource = this.liveMembersResource;
    // Matched against the set the rows belong to, so a list still held from the previously chosen
    // set can never be unioned with the new set's rows.
    if (resource.hasValue() && resource.value().emoteSetId === this.shownSetId()) {
      return 'ready';
    }
    return resource.isLoading() ? 'loading' : 'unavailable';
  });

  /**
   * Whether the non-active view's member list is still about to change — any request in flight,
   * including a loud reload. Wider than `liveMembersState() === 'loading'` on purpose: a reload
   * keeps the previous list renderable (`'ready'`, no skeleton), but reconciling the selection
   * against it would miss a live member the new list drops — and nothing would reconcile again
   * afterwards. `reconcileSelection` therefore waits for this, not for the render state.
   */
  private readonly liveMembersSettling = computed(
    () => this.isNonActiveView() && this.liveMembersResource.isLoading(),
  );

  private readonly liveMembers = computed(() =>
    this.liveMembersState() === 'ready' ? this.liveMembersResource.value() : null,
  );

  /** The shown member list's three-way verdict (#457), read fail-closed (`previewReadState`), or
   *  `null` while there is no list (the active view, or one not ready). */
  private readonly liveMembersReadState = computed(() => {
    const members = this.liveMembers();
    return members ? previewReadState(members) : null;
  });

  /** The sheet's loading state: the rows' own request, plus — in a non-active view — the member list
   *  they are unioned with (8.3: "die Vereinigung erst, wenn beide da sind"). A loud reload keeps the
   *  previous list on screen while it refetches, so it never flashes the skeleton. */
  protected readonly viewLoading = computed(
    () => this.isLoading() || this.liveMembersState() === 'loading',
  );

  /**
   * A set switch that settled without the chosen set's rows: the request for them failed, so the
   * rows still on screen belong to a set that is no longer the chosen one. The sheet then shows the
   * error with a way to retry instead of those rows (they would read as the chosen set's), and the
   * refresh button is free again — `viewLoading()` is false by definition here.
   */
  protected readonly setSwitchFailed = computed(
    () => !this.viewLoading() && this.viewSwitching() && this.errorMessage() !== null,
  );

  /** The shown set's entry in the dropdown's list — its name and observation intervals. */
  private readonly shownSetSummary = computed(
    () => this.emoteSetList()?.sets.find((set) => set.id === this.shownSetId()) ?? null,
  );

  /**
   * The channel's latest set-status read has failed and nothing has read it successfully since —
   * neither the initial request (load()) nor a later refresh (`channel.synced`, the flush probe).
   * Whether the set on screen is still the active one is then unknown, and every 7TV write that
   * would have to know locks (`actionSetViewLockReasonKey`). Only the lock follows from it: after a
   * failed *refresh* the channel stays claimed and the last known active set stays the selected one
   * (see `refreshSetStatus`), so neither the dock nor a running delete's panel is taken away, and
   * nothing is reloaded. Read from its own flag (`setStatusUnavailableFor`) rather than derived
   * from `setStatusChannel`, which a failed refresh no longer touches.
   */
  private readonly setStatusUnavailable = computed(
    () => this.setStatusUnavailableFor() === this.channelName(),
  );

  /**
   * The "objective" reasons a non-active set view blocks a writer, independent of *which* writer:
   * the channel's set status could not be read (`setStatusUnavailable` — a reason for the active view
   * too), the view is switching (`viewSwitching`: the chosen set's rows are not on screen yet, or their
   * request failed), the member list could not be read (503/429), the member list is not a complete
   * read, or the member list is still loading for the first time in a settled, non-switching view
   * (same "not loaded yet" reason as switching — a list not yet confirmed readable must not be
   * trusted either way). A *loud* reload (`channel.synced`, the refresh button) does not hit that
   * last case: it keeps serving the previous list as `'ready'` while it refetches (spec's own
   * "second review round" addendum in DECISIONS), so it locks only if that previous list was itself
   * incomplete — never merely for being mid-reload. `null` for a settled active view and for a
   * non-active view whose member list loaded clean, both under a known status.
   *
   * Two readings of the same reasons since #457, differing only for a gap read (7TV lists fewer
   * entries than it counts, consistently — every listed entry is present, nothing can be concluded
   * about the rest):
   *
   * - **The action lock** (`actionSetViewLockReasonKey`) — deleting, voting and copying. `null`
   *   under a gap: each of them acts on listed (`'live'`) cards only, and none concludes anything
   *   about a hidden entry. Deleting is set-aware since K5/T5.3 and reads the set live before it
   *   starts (`[readLiveAliasesFromSet]`, #457), so a gap at that moment blocks an id-only batch;
   *   voting creates a set-session over the shown set since K6, whose ballot the server checks
   *   against the listed entries; copying takes the listed rows and names the omitted count in its
   *   confirmation. An inconsistent list still locks all three: a read that may be wrong cannot back
   *   any of them.
   * - **The strict lock** (`strictSetViewLockReasonKey`) — tagging. Also locked under a gap: the
   *   server refuses a set it cannot read completely (`tag_source_set_incomplete`), its answer would
   *   report a hidden entry as "not in the set", and its alias choice would shift (#457, DECISIONS).
   */
  private readonly actionSetViewLockReasonKey = computed<string | null>(() =>
    this.setViewLockReasonKey(true),
  );

  /** See `actionSetViewLockReasonKey`: the same reasons, and a gap read locks too. Only ever
   *  compared against `null` — tagging shows no reason text. */
  private readonly strictSetViewLockReasonKey = computed<string | null>(() =>
    this.setViewLockReasonKey(false),
  );

  /**
   * The action lock's reason (`actionSetViewLockReasonKey`) as the *copy* wording (`usageStats.setView.importLock.*`),
   * or `null` when import is not locked by it. The delete/vote texts name only those two actions,
   * so the header's transfer button and the dock shortcut get their own sentence for the same
   * four reasons. Shown next to the header button because on a loaded active-set view the dock —
   * the only other place the reason appears — is not mounted without a selection.
   */
  protected readonly importLockReasonKey = computed<string | null>(() => {
    const key = this.actionSetViewLockReasonKey();
    return key === null
      ? null
      : key.replace('usageStats.setView.lock.', 'usageStats.setView.importLock.');
  });

  /**
   * Why deleting is locked in the view on screen, as a translation key, or `null` when it is not
   * (spec 8.3, 8.8): the view is switching, or the member list could not be read / came back
   * incomplete / is still loading — `actionSetViewLockReasonKey` above. A plain non-active view with
   * a good member list is no longer locked for deleting since K5/T5.3: the run is set-aware
   * (T5.1/T5.2) and the confirmation names the set (spec 8.8), so there is nothing left this lock
   * protected against.
   */
  protected readonly deleteLockReasonKey = computed<string | null>(() =>
    this.actionSetViewLockReasonKey(),
  );

  /**
   * Set names by id, for the name-twin marker's tooltip (E24, AK 59). Used to also feed the
   * mass-delete panel's `[setNames]` input (K5/T5.3), which resolved a finished delete run's own
   * frozen set for the restore confirmation — dead since #253/T9, when that confirmation started
   * naming the set fresh from the shared pre-check's own target list instead (Plan-253 §6, Nr. 1),
   * and the input was removed. A twin the list does not (or no longer) name still gets a stable
   * handle: the id's last six characters, the same short form the audit view uses for a set — that
   * fallback lives at each reader, not here, so a reader missing from this map is unambiguous
   * (`undefined`, not a pre-shortened string masquerading as a name).
   */
  protected readonly emoteSetNames = computed(
    () => new Map((this.emoteSetList()?.sets ?? []).map((set) => [set.id, set.name])),
  );

  /**
   * The honesty sentences the set view adds to the caption line under the sheet, in this order: what
   * the set has counted in the selected range, whether any counts exist at all, then the member
   * list's own caveat. Empty while the view is still loading.
   *
   * **Range-scoped and count-based.** The first/last counted day come from the channel series, whose
   * server-side bounds cover the requested range only (and archived emotes too), so a count outside
   * the range never produces a sentence. A non-active set names its counted span (`countedRange`,
   * or `countedOn` for a single day); the active set only says when its counts begin if another set
   * of the channel counted earlier in the range (`countedFrom`, from `channelFirstCountedDay`) — a
   * quiet start of the range is no set change and keeps today's empty caption. While the series is
   * pending or failed no series-derived sentence is shown (checked here, not left to the loader
   * clearing the signal); `noCounts` stays totals-based and independent of it.
   */
  protected readonly setViewCaptions = computed<CaptionSentence[]>(() => {
    if (this.viewLoading() || this.viewSwitching()) {
      return [];
    }
    const nonActive = this.isNonActiveView();
    const sentences: CaptionSentence[] = [];

    const series = this.seriesPending() || this.seriesFailed() ? null : this.channelSeries();
    const first = series?.firstCountedDay ?? null;
    const last = series?.lastCountedDay ?? null;
    if (series && first && last) {
      if (nonActive) {
        sentences.push(
          first === last
            ? {
                key: 'usageStats.setView.facts.countedOn',
                params: { date: this.formatDate(first) },
              }
            : {
                key: 'usageStats.setView.facts.countedRange',
                params: { from: this.formatDate(first), to: this.formatDate(last) },
              },
        );
      } else if (series.channelFirstCountedDay && series.channelFirstCountedDay < first) {
        sentences.push({
          key: 'usageStats.setView.facts.countedFrom',
          params: { date: this.formatDate(first) },
        });
      }
    }
    if (!nonActive) {
      return sentences;
    }
    if (!this.totalsRows().some((row) => row.totalUseCount > 0)) {
      sentences.push({ key: 'usageStats.setView.facts.noCounts' });
    }

    const state = this.liveMembersState();
    const members = this.liveMembers();
    const readState = this.liveMembersReadState();
    if (state === 'unavailable') {
      sentences.push({ key: 'usageStats.setView.membersUnavailable' });
    } else if (members && readState === 'gap') {
      // #457: replaces the truncated sentence for a gap read — it names what is missing and the
      // rule the actions follow, rather than calling the whole list incomplete.
      const omitted = previewOmittedCount(members);
      sentences.push({
        key: pluralKey(omitted, 'usageStats.setView.gap'),
        params: {
          count: this.formatCount(omitted),
          total: this.formatCount(members.totalCount),
        },
      });
    } else if (members && readState !== null && readState !== 'complete') {
      sentences.push({
        key: 'usageStats.setView.truncated',
        params: { total: this.formatCount(members.totalCount) },
      });
    }
    return sentences;
  });

  /** Date-only form, which is what the range menu and the vote-session ballot both speak. */
  protected readonly trackedSinceDate = computed(() => this.trackedSince()?.slice(0, 10) ?? null);

  /** `?? null` guards against an older Api response taken mid-deploy, which simply omits the field —
   *  that must read exactly like "no bot ever seen here", not throw or render `undefined`. */
  protected readonly botsExcludedKey = computed(() =>
    botsExcludedCaptionKey(this.setStatus()?.botsExcludedSince ?? null),
  );

  /** Same `?? null` guard and the same reason as `botsExcludedKey`: an older Api response taken
   *  mid-deploy omits the field, and that has to read exactly like "no shared chat ever seen
   *  here". */
  protected readonly sharedChatSeparatedKey = computed(() =>
    sharedChatSeparatedCaptionKey(this.setStatus()?.sharedChatSeparatedSince ?? null),
  );

  /** Why the last 7TV sync produced nothing, or null when it worked (or was never attempted). */
  protected readonly syncFailureReason = computed(
    () => this.setStatus()?.syncFailureReason ?? null,
  );
  protected readonly syncFailureKey = sevenTvSyncFailureKey;

  /**
   * Exact-name collisions in the channel's active 7TV set (issue #45). Guarded on
   * `setStatusChannel() === channelName()`, the same check `importScopeCurrent` uses for the
   * identical reason: `setStatus()` keeps the previous channel's answer on screen until the new
   * one's request lands (see `setStatusChannel`'s own comment), so reading `setStatus()` alone here
   * would flash the outgoing channel's collisions under the incoming channel's heading for exactly
   * that window.
   */
  protected readonly duplicateNames = computed<DuplicateEmoteName[]>(() =>
    this.setStatusChannel() === this.channelName() ? (this.setStatus()?.duplicateNames ?? []) : [],
  );
  /** Collapsed by default on every mount and every channel switch — see the constructor effect that
   *  resets it, keyed on channelName() alone so a range change or a silent reload never collapses a
   *  list the user just opened. */
  protected readonly duplicatesExpanded = signal(false);
  protected readonly duplicateNoticeKey = computed(() =>
    pluralKey(this.duplicateNames().length, 'usageStats.duplicateNames.notice'),
  );

  // The selected range reaches back further than we have been counting, so its leading part is
  // silently empty. Saying so is the difference between "this emote is dead" and "we weren't here".
  protected readonly rangeStartsBeforeTracking = computed(() => {
    // "All time" is not a range someone chose that happens to start too early, so without imports
    // it never warns about its own definition. With imports it starts at the first imported day, and
    // a stretch of imported days before the counting start (not adjacent to it) leaves a real gap in
    // the default view: warn then, and only then.
    const allTime = this.rangePreset() === 'all';
    if (
      allTime &&
      !hasImportedDaysBefore(this.importCoverage(), this.coverageStart()?.slice(0, 10) ?? null)
    ) {
      return false;
    }

    const trackedSince = this.coverageStart();
    if (!trackedSince) {
      return false;
    }

    // Day against day: `from()` is an ISO day (UTC, see toIsoDate), while the counting start can be
    // a precise timestamp. A range that starts ON the counting start's day loses nothing, so
    // comparing it with the timestamp would warn falsely for every start later than 00:00Z.
    const trackingStartDay = trackedSince.slice(0, 10);
    // A cleared custom start field leaves `from` empty (not a day) — nothing to compare then.
    const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
    const from = this.from();
    return isDay(from) && isDay(trackingStartDay) && from < trackingStartDay;
  });
  protected readonly isLoading = signal(false);
  protected readonly skeletonCells = Array.from({ length: 48 }, (_, i) => i);
  protected readonly isAwaitingSync = signal(false);
  protected readonly errorMessage = signal<string | null>(null);

  private syncPoll?: Subscription;

  /**
   * Feedback for a silent reload's selection reconciliation (#94) — held as key+count together
   * rather than two separate signals, because both must clear atomically once the timeout fires;
   * two independent signals could leave a stale count paired with a cleared key (or vice versa) if
   * a second prune landed between their two writes. `key` is already the resolved `.one`/`.other`
   * key from pluralKey(), matching every other transient-feedback signal in the codebase
   * (resyncFeedbackKey et al.) — only the count still needs interpolating in the template.
   */
  protected readonly selectionPrunedFeedback = signal<{ key: string; count: number } | null>(null);
  private selectionPrunedFeedbackTimeout: ReturnType<typeof setTimeout> | null = null;

  /**
   * The transient status message (`docs/UI-Designsprache.md` §4.5) for a confirmed run the arbiter
   * refused to start (contract P2, #256 T4) — unlike `selectionPrunedFeedback` above, this page
   * holds no timer of its own: `SevenTvRunArbiter.refusedStart()` already carries its own
   * `REFUSED_START_FEEDBACK_MS` window, so this only projects it into the message key plus the
   * blocking kind's already-translated noun (`refusedStartMessage`'s own doc explains why the noun
   * has to be resolved here rather than through the template's `transloco` pipe). Reads `lang()`
   * first so a language switch while the notice is showing re-translates it — same reasoning as
   * `import-confirm-dialog.ts`'s `leaderboardOrigin`.
   */
  protected readonly refusedStartNotice = computed(() => {
    this.languageService.lang();
    const refused = this.arbiter.refusedStart();
    return refused === null
      ? null
      : refusedStartMessage(refused.blockedBy, (key) => this.translocoService.translate(key));
  });

  // Survives search and filter (supersedes S2-16, 2026-09-18): a filter change narrows what is on
  // screen, never what is selected — the filter lost its onChange hook entirely, there is nothing
  // left for it to call. What used to be pruned here now only shows up as selection.hiddenSelectedCount().
  protected readonly usageFilter = new EmoteUsageFilter<EmoteUsageTotal>();

  /** The rows the filters let through — none while a chosen tag's keys are still on their way
   *  (`tagFilterPending`): the filter would let every row through for that window, and everything
   *  built on this list (the grid, mark-all, "Übertragen", the export, the count line) would act
   *  on the whole set for a tag that may hold nothing. */
  protected readonly filteredEmotes = computed(() =>
    this.tagFilterPending() ? [] : this.usageFilter.apply(this.emotes()),
  );

  /**
   * Every row that has a count under the shown set — the only rows bands, sort, sums, the Pareto
   * denominator, the distribution strip and the fill bars may see (spec 8.2, F16). A `null` row is
   * split off *before* any of them, never coerced: `null` means "no counts under this set", which is
   * not the same statement as 0 (E17). `'left'` rows never get this far (`emotes`).
   */
  protected readonly countedEmotes = computed(() => this.emotes().filter(isCounted));

  protected readonly sortedEmotes = computed(() => {
    const key = this.sortKey();
    const factor = this.sortDirection() === 'desc' ? -1 : 1;
    const value = (emote: CountedEmote) =>
      key === 'usage' ? emote.totalUseCount : sortableLastUsed(emote.lastUsedDate);

    const items = this.filteredEmotes().filter(isCounted);
    // Name as the tiebreaker: "last used" collapses to a handful of distinct days, and without it
    // equal-day emotes would reshuffle on every refetch.
    items.sort((a, b) => factor * (value(a) - value(b)) || byName(a, b));
    return items;
  });

  /** The rows with no counts under the shown set, as their own trailing group in name order
   *  (AK 56) — independent of the sort toolbar, which orders by numbers these rows do not have. */
  private readonly uncountedEmotes = computed(() =>
    this.filteredEmotes()
      .filter((emote) => emote.totalUseCount === null)
      .sort(byName),
  );

  // Derived from the WHOLE set, not from the filtered view: the weight classes are a property of
  // the channel, and they must not move under the user because they typed three letters into the
  // name filter. Otherwise an emote would change band while nothing about it changed.
  private readonly bandThresholds = computed(() =>
    usageBandThresholds(this.countedEmotes().map((emote) => emote.totalUseCount)),
  );

  /** Usage of the whole set — the denominator every band share is measured against. */
  private readonly totalUsage = computed(() =>
    this.countedEmotes().reduce((sum, emote) => sum + emote.totalUseCount, 0),
  );

  protected readonly bands = computed(() =>
    groupIntoUsageBands(
      this.sortedEmotes(),
      (emote) => emote.totalUseCount,
      this.bandThresholds(),
      this.totalUsage(),
    ),
  );

  /**
   * The bands of the WHOLE set, for the distribution strip's segment bar.
   *
   * A second grouping rather than a reuse of bands(): the strip describes the set ("Das ganze Set,
   * nach Nutzung gereiht"), while a band header describes what sits under it. With a name filter
   * active the two say different things on purpose.
   */
  protected readonly usageSegments = computed(() =>
    groupIntoUsageBands(
      this.countedEmotes(),
      (emote) => emote.totalUseCount,
      this.bandThresholds(),
      this.totalUsage(),
    ).filter((band) => band.usage > 0),
  );

  /**
   * The atlas's true display order: bands first, the chosen sort within each band. Everything
   * position-dependent — shift-click ranges, keyboard navigation, the export — reads this rather
   * than sortedEmotes(), or a shift-click would select a range the user never saw as contiguous.
   */
  /** The bands, then — only in a set view that has any — the trailing "no counts under this set"
   *  group (spec 8.2, AK 56). */
  private readonly atlasGroups = computed(() => {
    if (this.addedMode()) {
      return this.addedGroups();
    }
    const groups: { key: AtlasGroupKey; items: readonly EmoteUsageTotal[]; share: number }[] = [
      ...this.bands(),
    ];
    const uncounted = this.uncountedEmotes();
    if (uncounted.length > 0) {
      groups.push({ key: 'uncounted', items: uncounted, share: 0 });
    }
    return groups;
  });

  /** "Recently added" replaces the usage bands by local-day groups (and hides the distribution
   *  strip and the fill bars, which are measures of those bands). */
  protected readonly addedMode = computed(() => this.sortKey() === 'added');

  /**
   * Every displayed row — counted or not, since a freshly added emote may have no counts yet and is
   * exactly what this sort is for — in local-day groups, newest first unless the direction is
   * ascending. `'left'` rows are treated as in the other modes: `emotes()` drops them unless the
   * live member list is truncated, and then they show up here exactly as they show up in the bands.
   */
  private readonly addedGroups = computed(() =>
    groupByAddedDay(this.filteredEmotes(), this.sortDirection(), (emote) => emote.emoteName).map(
      (group) => ({
        key: addedGroupKeyOf(group.key),
        items: group.items as readonly EmoteUsageTotal[],
        share: 0,
      }),
    ),
  );

  protected readonly atlasOrder = computed(() =>
    this.atlasGroups().flatMap((group) => group.items),
  );

  protected readonly rows = computed(
    () => packAtlasRows<EmoteUsageTotal, AtlasGroupKey>(this.atlasGroups(), this.columns()).rows,
  );

  /** Fill-bar width per card (`slotKey`) — precomputed per band peak so the template stays a
   *  lookup. */
  protected readonly fillPercents = computed(() => {
    const map = new Map<string, number>();
    for (const band of this.bands()) {
      for (const emote of band.items) {
        map.set(emote.slotKey, usageFillPercent(emote.totalUseCount, band.peak));
      }
    }
    return map;
  });

  /** Ranked usage curve of the whole set — the orientation device above the sheet. */
  protected readonly distribution = computed(() =>
    usageDistribution(
      this.countedEmotes().map((emote) => emote.totalUseCount),
      DISTRIBUTION_BUCKETS,
    ),
  );

  /**
   * The band each bar of the strip belongs to, so the curve carries the same four colours as the
   * headers below it. Against the strip's actual bar count, not the requested one — a set smaller
   * than the bucket budget gets one bar per emote, and the colouring has to follow that.
   */
  protected readonly bandBars = computed(() =>
    usageBandBars(
      this.countedEmotes().map((emote) => emote.totalUseCount),
      this.bandThresholds(),
      this.distribution().length,
    ),
  );

  protected readonly concentration = computed(() =>
    topFifthShare(this.countedEmotes().map((emote) => emote.totalUseCount)),
  );

  protected readonly deadCount = computed(
    () => this.countedEmotes().filter((emote) => emote.totalUseCount === 0).length,
  );

  private readonly totalUses = computed(() =>
    this.countedEmotes().reduce((sum, emote) => sum + emote.totalUseCount, 0),
  );

  /** Position in the set's usage ranking — the inspector's "#003", stable across sort changes.
   *  Counted rows only: a row without counts has no place in a ranking by counts. Per card
   *  (`slotKey`): two slot cards of one emote hold two places (D1). */
  private readonly usageRank = computed(() => {
    const ranks = new Map<string, number>();
    [...this.countedEmotes()]
      .sort((a, b) => b.totalUseCount - a.totalUseCount)
      .forEach((emote, index) => ranks.set(emote.slotKey, index + 1));
    return ranks;
  });

  // Plural follows the number that is actually spelled first ("1 von 409 Emote", not "Emotes").
  protected readonly emoteCountKey = computed(() =>
    pluralKey(this.atlasOrder().length, 'emoteCount'),
  );

  // Display list is atlasOrder() (filtered, sorted, banded — the basis for shift ranges and
  // visibility); universe is the unfiltered emotes() (Konzept "Auswahl überlebt Suche und Filter"
  // 1) — selectedItems() resolves against the latter, so a filter change can no longer make a
  // marked-but-hidden row unresolvable to the delete/export/vote-session run that reads it.
  //
  // Keyed by the card's `slotKey` (plan 377, 2.3), not `Emote.Id` (spec #200, 7.2, AK 54): a set
  // view's live member without a counted row has no Guid, and keying on a `null` would fold every
  // such row into one selection entry; nor the 7TV id alone, which two slot cards of one emote
  // share (AK 34). For an emote-mode row the key still is the 7TV id, so in emote mode nothing
  // changes. The class itself is untouched — it has always been generic over its key.
  protected readonly selection = new ListSelection(
    this.atlasOrder,
    (emote) => emote.slotKey,
    this.emotes,
  );

  // --- Tags (#201 T-B: spec 7.0, 7.0a, 9.1, 9.2) -------------------------------------------------

  /**
   * The tag list's request key. Waits for the permissions (plan 3.2: only where the usage stats may
   * be read at all) and for the set status's outcome, so the list is asked once, for the active set
   * the page knows — not first without a set and again once the status lands. Without an active set
   * (or with a failed status) the server resolves the set itself and answers `inSetCount: null`.
   * Structural equality, like `liveMembersParams`: a recompute without a content change must not
   * refetch.
   */
  private readonly tagsParams = computed(
    () => {
      const permissions = this.permissionsResource.hasValue()
        ? this.permissionsResource.value()
        : undefined;
      if (!permissions?.canViewUsageStats || !this.setStatusOutcomeKnown()) {
        return undefined;
      }
      return { channelName: this.channelName(), emoteSetId: this.activeEmoteSetId() };
    },
    {
      equal: (a, b) =>
        a === b || (a?.channelName === b?.channelName && a?.emoteSetId === b?.emoteSetId),
    },
  );

  /** The channel's tags with their counts against the active set (spec 6.2). Reloaded after every
   *  own tag action (9.6) and on a loud `channel.synced`, never polled. */
  protected readonly tagsResource = rxResource({
    params: () => this.tagsParams(),
    stream: ({ params }) =>
      this.tagService.list(params.channelName, params.emoteSetId ?? undefined),
  });

  /** `hasValue()` first — a failed list re-throws from `value()` (see `emoteSetList`). A failure
   *  reads as "no tags": the select is a filter, not a place to report that its options are gone. */
  protected readonly tags = computed<EmoteTagSummary[]>(() =>
    this.tagsResource.hasValue() ? this.tagsResource.value().tags : [],
  );

  /** E18: the tag select exists only once the channel has a tag — no permanent control for the
   *  channels that never use them. */
  protected readonly tagFilterShown = computed(() => this.tags().length > 0);

  /** The tag the filter is set to, resolved against the loaded list — `null` while no tag is chosen,
   *  and while the list that would name it is not loaded (yet). */
  protected readonly selectedTag = computed<EmoteTagSummary | null>(() => {
    const tagId = this.usageFilter.tagId();
    return tagId === null ? null : (this.tags().find((tag) => tag.id === tagId) ?? null);
  });

  /** Request key for the chosen tag's entries — keyed on `selectedTag()`, not on the raw filter id,
   *  so a tag id carried over from another channel (the filter outlives a channel switch) is never
   *  asked for under this one: the stale-tag effect in the constructor drops it instead. */
  private readonly tagFilterEntriesParams = computed(
    () => {
      const tag = this.selectedTag();
      return tag === null
        ? undefined
        : { channelName: this.channelName(), tagId: tag.id, emoteSetId: this.activeEmoteSetId() };
    },
    {
      equal: (a, b) =>
        a === b ||
        (a?.channelName === b?.channelName &&
          a?.tagId === b?.tagId &&
          a?.emoteSetId === b?.emoteSetId),
    },
  );

  /**
   * The chosen tag's 7TV ids — the filter's key set (E18). The page loads them, not the filter
   * (plan 3.2); the constructor hands them to `usageFilter.setTagKeys` once they belong to the tag
   * still chosen, which is why the answer carries its own `tagId`.
   */
  protected readonly tagFilterEntriesResource = rxResource({
    params: () => this.tagFilterEntriesParams(),
    stream: ({ params }) =>
      this.tagService
        .listEntries(params.channelName, params.tagId, params.emoteSetId ?? undefined)
        .pipe(
          map((response) => ({
            tagId: params.tagId,
            keys: new Set(
              response.entries.map((entry) => entry.sevenTvEmoteId),
            ) as ReadonlySet<string>,
          })),
        ),
  });

  /**
   * The chosen tag's keys are on their way: the filter lets every row through until they land
   * (`EmoteUsageFilter.apply`), so for that window the unfiltered list would stand in for the tag's.
   * `filteredEmotes()` is therefore empty meanwhile, and everything derived from it (the grid, the
   * mark-all button, "Übertragen", the export, the count line) waits instead of flashing — a tag
   * without emotes would otherwise offer "alle markieren" over the whole set for a moment. The
   * sheet shows its skeleton for the window. Not pending when the load failed (the filter then
   * deliberately lets every row through, and the error banner says so) nor when no tag list can
   * name the tag.
   */
  protected readonly tagFilterPending = computed(
    () =>
      this.usageFilter.tagId() !== null &&
      this.usageFilter.tagKeys() === null &&
      !this.tagFilterEntriesResource.error() &&
      !this.tagsResource.error() &&
      (this.selectedTag() !== null || this.tagsResource.isLoading()),
  );

  /** A failed "remove from tag" (7.0a) — the dialog-less one of the two tag writes, so the page has
   *  to say it itself. Cleared by the next attempt, a tag change and a channel switch. */
  private readonly tagRemovalErrorKey = signal<string | null>(null);

  /** What the tag filter's error banner says: a failed removal first, else the entries load that
   *  failed (the filter then lets every row through, see `EmoteUsageFilter.apply`, and the banner is
   *  what keeps that from reading as "every emote is in the tag"). */
  protected readonly tagErrorKey = computed(() => {
    const removalError = this.tagRemovalErrorKey();
    if (removalError !== null) {
      return removalError;
    }
    // A failed tag list while a tag is chosen: the select is gone (it
    // needs the list), but the filter still narrows the grid with the keys it has — this banner is
    // what keeps that narrowing from going unexplained. "Filter zurücksetzen" stays as the way out.
    if (this.usageFilter.tagId() !== null) {
      const listError = this.tagsResource.error();
      if (listError instanceof HttpErrorResponse) {
        return apiErrorTranslationKey(listError);
      }
    }
    const loadError = this.tagFilterEntriesResource.error();
    return loadError instanceof HttpErrorResponse ? apiErrorTranslationKey(loadError) : null;
  });

  /**
   * Gate for both tag buttons in the dock (spec 7.0 step 1, 9.1, plan 3.2): a fine pointer, a
   * manager (E9), a scope that still describes the channel and set on screen, a view of the
   * active set, or of another of the channel's sets whose member list is complete (#338: the
   * server snapshots a non-active set from its own membership-proven read, so it needs the list
   * to be ready and complete: `strictSetViewLockReasonKey() === null` — a gap read keeps tagging
   * locked, #457) and something marked. `shownSetId() !== null` because a channel without an active
   * set has `null === null` there, and gets no dock button (spec 8). No `startLocked` — nothing here
   * writes to 7TV.
   */
  protected readonly tagAssignShown = computed(() => {
    const shown = this.shownSetId();
    return (
      !this.isCoarse() &&
      this.canEditTags() &&
      this.importScopeCurrent() &&
      shown !== null &&
      (shown === this.activeEmoteSetId() || this.strictSetViewLockReasonKey() === null) &&
      this.selection.selectedItems().length > 0
    );
  });

  /** "Aus ‚Tag' entfernen" (7.0a): the same gate, plus a tag filter that names a loaded tag. */
  protected readonly tagUnassignShown = computed(
    () => this.tagAssignShown() && this.selectedTag() !== null,
  );

  /** The marked emotes that are actually in the chosen tag — what the removal sends and what its
   *  label counts. Empty until the tag's keys are loaded; a marked emote outside the tag (the
   *  selection survives the filter) would be a no-op on the server and is not counted. */
  private readonly tagUnassignIds = computed(() => {
    const keys = this.usageFilter.tagKeys();
    if (keys === null || this.usageFilter.tagId() === null) {
      return [];
    }
    // Distinct: a tag holds an emote per 7TV id (D3), two slot cards of it are one entry.
    return selectedSevenTvIds(this.selection.selectedItems()).filter((id) => keys.has(id));
  });

  /** The removal button's count; at 0 it is disabled. */
  protected readonly tagUnassignCount = computed(() => this.tagUnassignIds().length);

  /**
   * Why the removal button is locked, as visible text beside it (§10) — once the tag's keys are
   * loaded and none of the marked emotes is among them. `null` while the keys are still loading or a
   * removal is in flight: those are the loading state of an action, a disabled button without text
   * (§6.1).
   */
  protected readonly tagUnassignLockReasonKey = computed(() =>
    this.usageFilter.tagKeys() !== null && this.tagUnassignCount() === 0
      ? 'tags.actions.unassignLockReason.noneInTag'
      : null,
  );

  /** The reason's element id, for the button's `aria-describedby`. One page instance at a time, so
   *  a fixed id cannot collide. */
  protected readonly tagUnassignLockReasonId = 'tag-unassign-lock-reason';

  protected readonly tagRemovalPending = signal(false);

  /**
   * The transient acknowledgement of a tag write (§4.5, spec 7.0 step 4 and 7.0a) — on the count
   * line, which survives the case it reports (the dock does not, once the selection empties), in a
   * region pair of its own (plan 2026-10-03, 1.3: sharing `selectionPrunedFeedback`'s would let one
   * message overwrite the other). One or two sentences.
   */
  protected readonly tagFeedback = signal<readonly CaptionSentence[] | null>(null);
  private tagFeedbackTimeout: ReturnType<typeof setTimeout> | null = null;
  /** The channel the tag filter was last set up for — see the channel-switch effect. */
  private tagFilterChannel: string | null = null;

  /**
   * The cell the inspector is describing, held by id rather than by object: a refetch hands out
   * fresh instances for the same rows, and an object reference would leave the inspector pinned to
   * a row that no longer exists. Falls back to the busiest emote so the line is never empty —
   * before the first hover, the top of the set is the honest thing to be looking at.
   */
  // Held by `slotKey`, like the selection (plan 377, 2.3).
  private readonly inspectedId = signal<string | null>(null);
  protected readonly inspected = linkedSignal<
    {
      failed: boolean;
      pending: boolean;
      order: readonly EmoteUsageTotal[];
      id: string | null;
    },
    EmoteUsageTotal | null
  >({
    source: () => ({
      failed: this.setSwitchFailed(),
      pending: this.tagFilterPending(),
      order: this.atlasOrder(),
      id: this.inspectedId(),
    }),
    computation: ({ failed, pending, order, id }, previous) => {
      // A failed switch keeps the previous set's rows loaded but not on screen (`setSwitchFailed`)
      // — the sidecar must not go on describing one of them either.
      if (failed) {
        return null;
      }
      // While a chosen tag's emotes load the view is empty on purpose (`filteredEmotes`). The
      // sidecar and the inspector line keep what they showed, so neither the sidecar column nor
      // the sticky bar collapses for one request and comes back (no layout jump).
      if (pending) {
        return previous?.value ?? null;
      }
      return (id ? order.find((emote) => emote.slotKey === id) : undefined) ?? order[0] ?? null;
    },
  });

  protected readonly inspectedRank = computed(() => {
    const emote = this.inspected();
    // The rank is a position in the usage ranking, which the "Recently added" mode does not show.
    return emote && !this.addedMode() ? (this.usageRank().get(emote.slotKey) ?? null) : null;
  });

  protected readonly inspectedBand = computed<AtlasGroupKey>(() => {
    const emote = this.inspected();
    if (!emote) {
      return 'dead';
    }
    if (this.addedMode()) {
      return addedGroupKeyOf(addedDayKeyOf(emote));
    }
    return emote.totalUseCount === null
      ? 'uncounted'
      : usageBandOf(emote.totalUseCount, this.bandThresholds());
  });

  protected readonly inspectedShare = computed(() => {
    const emote = this.inspected();
    const total = this.totalUses();
    return emote && emote.totalUseCount !== null && total > 0 ? emote.totalUseCount / total : null;
  });

  /**
   * Every emote's daily curve for the current range, fetched once (see UsageStatService.
   * getChannelSeries for why it is not one request per emote). `null` while in flight; a failure
   * leaves it null and sets seriesFailed, because a missing curve must not take the sidecar's
   * numbers with it — they come from the totals and are still true.
   *
   * Deliberately NOT refetched on live usage events, unlike the totals beside it. A 30-second flush
   * moves the last day of the curve by a few counts, which is invisible at sidecar width, while the
   * response covers the whole set — so the refetch would cost the most and show the least. The
   * curve therefore states the range as of the last range change, exactly like the drilldown
   * dialog's own cached series has always done.
   *
   * Two exceptions, both only possible in slot mode (plan 377, 2.11): an emote whose rows
   * moved to slots (or back) since the series loaded, and a slot row with uses the series has no
   * entry for. Either would draw a flat line under a positive count, so the series is fetched once
   * more past the cache — see `refetchDriftedSeries`. In emote mode neither can occur.
   */
  private readonly channelSeries = signal<ChannelUsageSeries | null>(null);
  protected readonly seriesFailed = signal(false);
  protected readonly seriesPending = computed(
    () => this.channelSeries() === null && !this.seriesFailed(),
  );
  /** The request `channelSeries` answers, written with it. */
  private readonly seriesScope = signal<SeriesScope | null>(null);

  /**
   * Where the rows on screen and the held series disagree (`seriesDrift`) — `null` unless both
   * describe the same (channel, set, range): rows of a new range against the old range's series are
   * not a drift, just a reload still under way.
   */
  private readonly heldSeriesDrift = computed(() => {
    const series = this.channelSeries();
    const scope = seriesScopeKey(this.seriesScope());
    if (!series || scope === null || scope !== seriesScopeKey(this.totalsScope())) {
      return null;
    }
    return seriesDrift(this.totalsRows(), series.emotes);
  });

  /** The ids and slots of `heldSeriesDrift` as lookups for the cards. */
  private readonly driftedSeriesKeys = computed(() => {
    const drift = this.heldSeriesDrift();
    return {
      ids: new Set(drift?.mismatchedIds ?? []),
      slots: new Set(drift?.staleSlotIds ?? []),
    };
  });

  /** Whether the bounded series refetch is in flight or a `load()` series request is — the latest
   *  one only, see `latestSeries`. A plain field: nothing reads it reactively. */
  private seriesInFlight = false;
  /** A quiet refresh was asked for while a series request was out; run once when it ends. */
  private seriesRefreshQueued = false;

  /** The drift signatures already refetched for, since the last `load()`. */
  private readonly seriesRefetchSignatures = new Set<string>();

  /** When the last drift refetch went out (`Date.now()`), for `SERIES_REFETCH_MIN_INTERVAL_MS`. */
  private lastSeriesRefetchAt: number | null = null;

  /** The deferred re-check for a drift that arose inside the minimum spacing. */
  private seriesRefetchTimer: ReturnType<typeof setTimeout> | null = null;

  // "Last asked wins" for the two range-dependent readouts. Both are fired from an effect and from
  // event handlers, so two can be in flight at once — a range change on top of an unfinished load,
  // a live-event refetch overtaking the initial one. Without this, the slower answer overwrites the
  // faster one, and the sidecar cannot even notice: it takes its axis from the range echoed by the
  // response (see inspectedPoints), so a superseded answer draws a silently wrong span.
  private readonly latestTotals = latestOnly<EmoteUsageTotalDto[]>();

  /**
   * Set when a same-channel reload's rows landed while the non-active view's member list was still
   * loading: reconciling the selection (#94's `retainAmong`) against the half-built view would prune
   * a marked live member that merely has no counted row yet. The constructor's effect runs the
   * reconciliation once the list has settled (loaded or failed). See `reconcileSelection`.
   */
  private readonly selectionReconcilePending = signal(false);
  private readonly latestSeries = latestOnly<ChannelUsageSeries>();

  /**
   * "Last asked wins" for the set status — ONE instance shared by every path that reads it: load()'s
   * own request, `refreshSetStatus` (channel.synced and the flush probe), the sync-failure recheck
   * poll and the first-sync wait (`awaitSync`). Since a failed read locks deleting and voting
   * (`setStatusUnavailableFor`), an answer that arrives out of order is harmful in both directions:
   * an old failure would lock over a newer success, an old success lift the lock over a newer
   * failure. The channel guards at each call site stay — they keep another channel's answer out,
   * this orders the answers within one channel.
   *
   * The two background reads (the recheck poll, the first-sync probes) never take a generation
   * while a load() or `refreshSetStatus` read is in flight — see `requestBackgroundSetStatus`.
   */
  private readonly latestSetStatus = latestOnly<EmoteSetStatus>();

  /**
   * How many load()/`refreshSetStatus` status reads are in flight — the reads that lock on failure
   * and, after a sync, reload the rows. A background read skips while this is above zero, so it can
   * never supersede one of them (Codex review, O2). A plain field: nothing reads it reactively.
   */
  private statusReadsInFlight = 0;

  /**
   * How many times load() has raised the skeleton (`isLoading`). A `/totals` answer takes it down
   * again only if no later load() has started since its request went out (see loadTotals) — the
   * winning answer lowers it whether it was silent or not, so a silent reload that overtakes a loud
   * one no longer leaves the skeleton up for good; an answer to a request older than the current
   * load() leaves it to that load. A plain field: nothing reads it reactively.
   */
  private loadStarts = 0;

  /** The channel whose set status has come back *successfully*. Held as a channel rather than a
   *  flag so that navigating to another one makes the range provisional again. Deliberately not
   *  written on a failed attempt (see load()) — that used to make a transient failure permanent by
   *  making this equal the channel anyway, which silenced every later retry for it, refresh button
   *  included. A failed *initial* attempt (load()) un-claims it instead: nothing was known for the
   *  channel yet. A failed *refresh* (`refreshSetStatus`) leaves it alone — the last known set stays
   *  the selected one, and only `setStatusUnavailableFor` records the failure. Un-claiming there
   *  turned the selected set `null` when the URL follows the active set and tore the mass-delete
   *  panel down in the middle of a run (O2 review, second round). */
  private readonly setStatusChannel = signal<string | null>(null);

  /** The channel whose set status request has *failed* — narrower than setStatusChannel above: it
   *  unblocks the "all time" placeholder (see rangeResolved) once a failed attempt makes it clear no
   *  tracking start is coming, without also gating load()'s own retry guard, and opens the
   *  member-list gate (`setStatusOutcomeKnown`). Written by every failed read of the status, load()'s
   *  and `refreshSetStatus`' alike — the latter matters when a refresh overtook a channel's initial
   *  request, which then never answers. Never cleared (accepted gap: X failed → Y → back to X). */
  private readonly setStatusFailedChannel = signal<string | null>(null);

  /** The channel whose latest set-status read failed, until a successful read for it
   *  (`adoptSetStatus`) clears it — the lock `setStatusUnavailable`. Written by every failed read
   *  (load() and `refreshSetStatus`); the first-sync probes and the sync-failure poll swallow their
   *  failures and write nothing. */
  private readonly setStatusUnavailableFor = signal<string | null>(null);

  /** The channel the rows in `emotes()` were loaded for — the totals counterpart to
   *  setStatusChannel above, and written in the very same place the rows are (loadTotals' success
   *  branch, so a failed refetch leaves it naming the channel whose rows are still on screen).
   *  Exists because the two requests answer independently: knowing that *something* has finished
   *  loading says nothing about whether the rows and the set id describe the same channel. */
  private readonly totalsChannel = signal<string | null>(null);

  /** The `[from, to]` range the rows in `emotes()` were loaded for — totalsChannel's range
   *  counterpart, written alongside it in the very same place for the very same reason: `from()`/
   *  `to()` move the moment a range-menu change or a live `usageFlushed`/`channel.synced` event
   *  starts a reload, while `emotes()` still holds the previous response until that reload's own
   *  success branch replaces it. `openExport` reads this instead of `from()`/`to()` so the exported
   *  file cannot label one moment's rows with another moment's range. */
  private readonly totalsRange = signal<{ readonly from: string; readonly to: string } | null>(
    null,
  );

  /** The request the rows in `totalsRows` answer, as sent — written with them, and compared with
   *  `seriesScope` before the two are checked against each other (`heldSeriesDrift`). */
  private readonly totalsScope = signal<SeriesScope | null>(null);

  /** The channel for which an active-set request is in flight or has already answered, success or
   *  failure. A plain field, not a signal: writing it must never itself retrigger load()'s effect —
   *  only reading channelName()/from()/to()/rangeResolved() should. A signal here would double-fire
   *  the request when a failure flips rangeResolved from false to true (see setStatusFailedChannel):
   *  that recompute reruns the effect once to release the placeholder, and if the guard reacted to
   *  the same write it would ask a second time on that very rerun. refresh() resets this explicitly,
   *  which is what lets the refresh button, and only the refresh button, ask again on an unchanged
   *  channel. */
  private requestedSetStatusFor: string | null = null;

  /** Bounds how many `usageFlushed` bursts may still trigger an active-set refetch, counted from
   *  each base status request — see the class doc for why an OR-linked staleness check on the two
   *  completion fields was asking again after nearly every flush. Reset alongside
   *  `requestedSetStatusFor` in load(), the same bookkeeping and therefore the same trigger set:
   *  mount, channel switch and explicit reload, but not a range change. */
  private readonly setStatusFlushProbeGate = new SetStatusFlushProbeGate();

  /**
   * False while "all time" still means the placeholder span rather than this channel's tracking
   * start — see from()'s declaration. The set-status request is what resolves it.
   *
   * Compares the range itself rather than just asking whether the status has landed, because the
   * correction runs in a second effect: on the flush after the status arrives, this one is already
   * up to date while from() is still the placeholder, and a "has it landed" test would wave that
   * intermediate state through. Comparing values does not care which effect runs first.
   */
  private readonly rangeResolved = computed(() => {
    if (this.rangePreset() !== 'all') {
      return true;
    }
    if (this.setStatusChannel() === this.channelName()) {
      // A channel with no tracking start keeps the placeholder, and this holds for it too.
      // The start also depends on the viewed set's imported days, so "resolved" waits for that
      // answer too — otherwise the grid is asked once for the tracking start and again for the
      // earlier import start.
      return this.importCoverageSettled() && this.from() === allTimeStart(this.allTimeEarliest());
    }
    // A failed attempt never learns a tracking start, so nothing will ever correct the range for
    // this channel — treating it as resolved is what stops "all time" from waiting forever.
    // The coverage still has to answer: on the degraded path it is asked for the active set.
    return this.setStatusFailedChannel() === this.channelName() && this.importCoverageSettled();
  });

  // Keyed by `slotId ?? sevenTvEmoteId` (plan 377, F4): a slot entry joins its slot card, an
  // emote-mode entry the emote-mode row of its 7TV id — equivalent to a join by `emoteId`, since a
  // 7TV id has either one emote-mode row or only slot rows in one response, but a set view's row
  // need not have an `Emote.Id` at all (spec 6.5 step 1, 7.2).
  private readonly seriesByEmote = computed(
    () =>
      new Map(
        this.channelSeries()?.emotes.map((entry) => [seriesJoinKey(entry), entry.days]) ?? [],
      ),
  );

  /**
   * The first day live days are known for, when the shown range contains imported days (#366) —
   * `null` = nothing is clipped. Read from the series' own range so it agrees with the live days it
   * clips, not with a `from()`/`to()` that may already be moving.
   */
  protected readonly liveKnownFrom = computed(() => {
    const series = this.channelSeries();
    return series
      ? liveKnownFromFor(this.importCoverage(), this.trackedSinceDate(), series.from, series.to)
      : null;
  });

  /** Channel-level, so converted once per response rather than per emote inspected. */
  protected readonly liveDayDates = computed(() => {
    const series = this.channelSeries();
    return series
      ? liveDaysFrom(offsetsToDates(series.liveDays, series.from), this.liveKnownFrom())
      : [];
  });

  /** The clipping date as the sentences name it; empty when nothing is clipped. */
  protected readonly liveKnownFromLabel = computed(() => {
    const date = this.liveKnownFrom();
    return date ? this.formatDate(date) : '';
  });

  protected readonly inspectedPoints = computed(() => {
    const series = this.channelSeries();
    const emote = this.inspected();
    // A row without counts under the shown set has no curve either: zero-filling it would draw a
    // flat baseline, i.e. claim "counted, never used" — the one statement E17 rules out. The same
    // for a row the held series cannot speak for (plan 377, 2.11): it shows as loading instead.
    if (!series || !emote || emote.totalUseCount === null || this.isCurveDrifted(emote)) {
      return [];
    }
    // An emote absent from the response had no usage in the range — the same statement its absent
    // days would make, one level up. Zero-filling here is what turns that into a flat baseline.
    return fillOffsetSeries(
      this.seriesByEmote().get(seriesJoinKey(emote)) ?? [],
      series.from,
      series.to,
    );
  });

  /** The sidecar's curve skeleton: the series is loading, or cannot yet speak for this row. */
  protected readonly inspectedCurvePending = computed(() => {
    const emote = this.inspected();
    return this.seriesPending() || (emote !== null && this.isCurveDrifted(emote));
  });

  /**
   * The day the inspected emote entered the set — the first day its curve may speak for. `null` when
   * 7TV reported no date: then nothing is trimmed and nothing is claimed.
   */
  protected readonly inspectedDrawFrom = computed(
    () => this.inspected()?.firstSeenAt?.slice(0, 10) ?? null,
  );

  protected readonly inspectedPeak = computed(() =>
    seriesPeak(this.inspectedPoints(), this.inspectedDrawFrom() ?? undefined),
  );

  /**
   * How many live days this emote could have been used on, and how many of those it went unused —
   * the emote-specific counterpart of the channel-wide count that used to stand under the curve and
   * read identically for every row.
   */
  protected readonly inspectedCoverage = computed(() =>
    liveDayCoverage(
      this.inspectedPoints(),
      this.liveDayDates(),
      this.inspectedDrawFrom() ?? undefined,
    ),
  );

  protected readonly noLiveInfoKey = NO_LIVE_INFO_KEY;

  protected readonly inspectedLiveParams = computed(() => ({
    ...this.inspectedCoverage(),
    date: this.liveKnownFromLabel(),
  }));

  protected readonly inspectedLiveKey = computed(() =>
    liveDayCaptionKey(
      this.inspectedCoverage(),
      this.liveDayDates().length > 0,
      this.liveKnownFrom() !== null,
    ),
  );

  /** Channel-wide and range-dependent, so it is stated once at the top rather than on every emote. */
  protected readonly liveDaysInRangeKey = computed(() => {
    const count = this.liveDayDates().length;
    const base = liveDaysCaptionBaseKey(count, this.liveKnownFrom(), this.trackedSinceDate());
    return base === null ? null : pluralKey(count, base);
  });

  /** The single tab stop in the grid (WAI-ARIA grid pattern) — arrow keys move it. */
  protected readonly activeIndex = signal(0);

  /**
   * Every marked `'live'` card with the way it enters a delete run (`deleteRowKindOf`, plan 378,
   * section 3), in the order of `emotes()` (`selectedItems()` resolves against it) — the one classification `selectedForDelete` and
   * `pendingRemovalSlots` both read, so the run and the dock's projection cannot disagree about a
   * card. A `'left'` card is never here (spec #200, 8.2): it is no longer in the set, so there is
   * nothing to remove (E23, AK 57).
   */
  private readonly markedDeleteRows = computed(() =>
    this.selection
      .selectedItems()
      .filter((emote) => emote.membership === 'live')
      .map((card) => ({ card, row: deleteRowKindOf(card) })),
  );

  // Resolved items, not selection.selectedKeys(): the delete engine needs sevenTvEmoteId and the
  // display name, which only the loaded row carries. selectedItems() resolves against the
  // unfiltered universe (emotes()), not the filtered atlasOrder(), so a row a name/usage filter is
  // currently hiding still resolves here and stays part of the run — a filter change no longer
  // clears or prunes the selection at all (Konzept "Auswahl überlebt Suche und Filter"). What
  // cannot resolve is a key that was actually removed from emotes() (reload, finished delete),
  // which retainAmong()/clear() already keep out of selectedKeys() before this ever reads it.
  //
  // One row per marked card that removes one set entry (plan 378, 4.9): a dated slot card, and a
  // per-entry Klasse-3 card with 7TV's add date (R1 a), each go in as an **entry row** — its own
  // alias only, never the names of its siblings, which the run leaves where they are; the protocol
  // and a restore must not bring them back either. A held card (provisional, undated or with a date
  // the strict check refuses) is not in the run at all.
  //
  // No row sets `confirmationNames` (plan 378, A9; operator decision B-1, 2026-10-13): the
  // confirmation lists each row's `name` — an entry row its one alias, so one marked slot card
  // next to a sibling reads "1 Emote löschen?"; an id row its first marked card's name, as before
  // slots (an emote-mode duplicate cell `×2` included). The title still counts the listed names.
  // Plan 377's per-id transition named every alias of the id there, because its one `REMOVE` took
  // them all; an entry row's `REMOVE` takes only its own. The panel keeps the field for any host
  // whose row does take more than it shows.
  //
  // One row per 7TV id for every other card (an **id row**, as before slots): a `REMOVE` without an
  // alias takes every entry of the id, so `aliases` is the union over every `'live'` card of the id
  // in `emotes()`, marked or not. A row without `Emote.Id` goes in like any other since K5 (spec
  // 7.2): the run is keyed by the 7TV id and the protocol writes `emoteId: null` for it. A #74
  // duplicate cell is one row with both aliases — one `REMOVE` takes both entries (Sonde 5, branch
  // A), and the protocol keeps both names so the restore can re-add each. In emote mode every
  // card is an id row and there is one card per id, so this is exactly the per-row mapping it always
  // was.
  //
  // Rows keep the order of their cards in `emotes()`; an id row stands where its first marked card
  // does.
  protected readonly selectedForDelete = computed<DeletableEmote[]>(() => {
    const liveById = groupBySevenTvId(this.emotes().filter((emote) => emote.membership === 'live'));
    const markedIdCards = new Map<string, EmoteUsageTotal[]>();
    const order: ({ entry: DeletableEmote } | { sevenTvEmoteId: string })[] = [];
    for (const { card, row } of this.markedDeleteRows()) {
      if (row.kind === 'entry') {
        order.push({
          entry: {
            emoteId: card.emoteId ?? undefined,
            sevenTvEmoteId: card.sevenTvEmoteId,
            name: row.target.alias,
            aliases: [row.target.alias],
            // Feeds the delete-confirm dialog's hidden-by-filter block (Konzept "Auswahl überlebt
            // Suche und Filter" 2.1) — `isVisible` reads the same atlasOrder() the dock's own
            // hiddenSelectedCount is built from, so the two count the same cards.
            hidden: !this.selection.isVisible(card),
            entry: row.target,
          },
        });
      } else if (row.kind === 'id') {
        const group = markedIdCards.get(card.sevenTvEmoteId);
        if (group) {
          group.push(card);
        } else {
          markedIdCards.set(card.sevenTvEmoteId, [card]);
          order.push({ sevenTvEmoteId: card.sevenTvEmoteId });
        }
      }
    }
    return order.map((slot) => {
      if ('entry' in slot) {
        return slot.entry;
      }
      const { sevenTvEmoteId } = slot;
      const marked = markedIdCards.get(sevenTvEmoteId) ?? [];
      const idCards = liveById.get(sevenTvEmoteId) ?? marked;
      const cards = [...marked, ...idCards];
      const aliases = [
        ...new Set(cards.flatMap((emote) => [...emote.aliases, ...emote.siblingNames])),
      ];
      return {
        emoteId: cards.find((emote) => emote.emoteId !== null)?.emoteId ?? undefined,
        sevenTvEmoteId,
        name: marked[0].emoteName,
        aliases,
        // As for an entry row above; an id counts as hidden only when every marked card of it is.
        hidden: marked.every((emote) => !this.selection.isVisible(emote)),
      };
    });
  });

  /**
   * The names of the marked cards held out of the delete run (plan 378, 4.9, A10): a slot card 7TV
   * has not dated yet (spec D11 — the next reconciliation dates it), an uncounted entry 7TV gave no
   * date, or a card whose date fails the strict check. They are held **before** the confirmation —
   * the confirmation, the delete button's count and the projection name only what the run takes —
   * and the dock names them in a line of their own, so a marked card never drops out unexplained.
   * In the order of `emotes()`, like the run's rows; never re-sorted here.
   */
  protected readonly pendingSyncNames = computed(() =>
    this.markedDeleteRows().flatMap(({ card, row }) =>
      row.kind === 'held' ? [card.emoteName] : [],
    ),
  );

  /** Wording for the dock's pending-sync line — the same helper the announcer uses, so the shown
   *  and the spoken sentence cannot drift apart. */
  protected readonly pendingSyncKey = computed(() =>
    pendingSyncNoticeKey(this.pendingSyncNames().length),
  );

  /** `pendingSyncNames()` as `DockOutcomeAnnouncer` speaks it: empty whenever the dock's line is not
   *  on screen — the same gates as `dockHiddenSelectedCount` (the dock's `!isCoarse()`, the marking
   *  half's set gate) — so spoken and shown stay the same statement (docs/UI-Designsprache.md §4.5). */
  protected readonly dockPendingSyncNames = computed(() =>
    !this.isCoarse() && this.selectedEmoteSetId() !== null ? this.pendingSyncNames() : [],
  );

  /** The delete run the rows on screen can still be told about: the last one, when it ran in this
   *  channel and over the set shown, in the active view (a non-active view only refreshes, edge 9a). `null` while a run is in flight (`lastRun()` is `null` then) and
   *  for a run of another channel or set. */
  private readonly shownDeleteRun = computed(() => {
    const run = this.deleteService.lastRun();
    return run !== null &&
      run.channelName === this.totalsChannel() &&
      run.setId === this.shownSetId() &&
      !this.isNonActiveView()
      ? run
      : null;
  });

  /** The `result` of the last delete run whose `done` rows have already been deselected (#453). A
   *  plain field: no computed reads it, and it only has to make the second `reloadRequested` for the
   *  same run — the restore effect's — a no-op for the selection. */
  private consumedDeleteResult: RunResult | null = null;

  /** The run `result` whose retry hint the user has moved on from (a selection gesture, a set or
   *  channel switch). Per result, so a `retainAmong` prune that leaves the count positive does not
   *  bring the hint back, and the next run's result is never pre-dismissed. */
  private readonly retryHintDismissedFor = signal<RunResult | null>(null);

  /** How many marked rows the shown run left undeleted (skipped, failed, cancelled, `unknown`) and
   *  that are still marked — `done` rows are not counted, so this is right before `onDeleted` has
   *  deselected them. Derived from `lastRun()` alone, so a run for which the panel emits nothing
   *  (all rows skipped) is covered too. */
  private readonly retryCount = computed(() => {
    const run = this.shownDeleteRun();
    if (run === null) {
      return 0;
    }
    const done = new Set(this.selectionKeysOfRunKeys(run.result.doneKeys));
    const notDone = new Set(
      this.selectionKeysOfRunKeys(
        run.result.items.filter((item) => item.status !== 'done').map((item) => item.key),
      ),
    );
    return this.selection.selectedKeys().filter((key) => notDone.has(key) && !done.has(key)).length;
  });

  /** The retry hint's count as the dock shows and `DockOutcomeAnnouncer` speaks it, `0` when the
   *  hint is not on screen: nothing left over, dismissed for this run, or the dock's own gates
   *  (`!isCoarse()`, the marking half's set gate) are closed. */
  protected readonly dockRetryCount = computed(() => {
    const run = this.shownDeleteRun();
    return run !== null &&
      !this.isCoarse() &&
      this.selectedEmoteSetId() !== null &&
      this.retryHintDismissedFor() !== run.result
      ? this.retryCount()
      : 0;
  });

  protected readonly retryHintKey = computed(() =>
    pluralKey(this.dockRetryCount(), 'usageStats.delete.retryHint'),
  );

  /**
   * How many slots of the shown set deleting the marked rows would free (spec 8.2, AK 58; D27), per
   * row kind (plan 378, 4.9): an entry row frees its one slot; an id row frees every entry of the id
   * — summed over **every** `'live'` card of that id, so a #74 duplicate cell (one card, two set
   * entries, one `REMOVE` takes both — Sonde 5, branch A) counts two; a held card frees none, it is
   * not in the run. `'left'` rows occupy no slot of the set any more and free none. In emote mode
   * every card is an id row with one card per id, so this is the same sum as before.
   */
  protected readonly pendingRemovalSlots = computed(() => {
    let entrySlots = 0;
    const idRowIds = new Set<string>();
    for (const { card, row } of this.markedDeleteRows()) {
      if (row.kind === 'entry') {
        entrySlots += 1;
      } else if (row.kind === 'id') {
        idRowIds.add(card.sevenTvEmoteId);
      }
    }
    return this.emotes()
      .filter((emote) => emote.membership === 'live' && idRowIds.has(emote.sevenTvEmoteId))
      .reduce((sum, emote) => sum + emote.slotCount, entrySlots);
  });

  /**
   * Capacity and occupied slots of the shown set, for the slot bar and the dock's projection. The
   * active set's come from its status (`Channel.ActiveEmoteSetCapacity`); a non-active set's only
   * from its own member list (`capacity`/`totalCount`, spec 8.3) — never the active set's numbers
   * under another set's name. `null` while that list is loading or unreadable.
   */
  protected readonly slotBudget = computed<{ capacity: number | null; occupied: number } | null>(
    () => {
      // A failed switch shows no set at all — never the previous set's budget under the new choice.
      if (this.setSwitchFailed()) {
        return null;
      }
      if (this.liveMembersState() === 'none') {
        const status = this.setStatus();
        return status ? { capacity: status.capacity, occupied: status.occupiedSlots } : null;
      }
      const members = this.liveMembers();
      return members ? { capacity: members.capacity, occupied: members.totalCount } : null;
    },
  );

  /**
   * The ballot a NULL-session created from the selection would carry: `Emote.Id` Guids, resolved
   * from the selected rows at the moment it is read — which, handed to the dialog as a signal, is
   * the moment it submits (spec E4, 7.2: the grid's keys are 7TV ids, a null session still speaks
   * Guids). Live, not a snapshot, for the same reason the dialog always took a live signal (#132).
   * Every row of the active set's view has a Guid, so nothing is ever dropped here — this is only
   * ever read for that view (`openCreateVoteSession`), never for a non-active one, which builds a
   * SET-session ballot from `voteBallotSevenTvEmoteIds` instead (spec 6.9, K6).
   *
   * Distinct (plan 377, 2.5): two slot cards of one emote share its Guid, and a ballot holds an
   * emote once — the server dedupes as well, but the button and the dialog count what is sent.
   */
  private readonly voteBallotEmoteIds = computed(() => [
    ...new Set(
      this.selection
        .selectedItems()
        .flatMap((emote) => (emote.emoteId !== null ? [emote.emoteId] : [])),
    ),
  ]);

  /**
   * The ballot a SET-session created from the selection would carry: 7TV emote ids, the same live
   * resolution as `voteBallotEmoteIds` above, just against the id every row of *any* view — active
   * or not, Guid or class-2b — always has (spec 6.9, 7.2). Read only for a non-active view
   * (`openCreateVoteSession`); the active view's button still speaks Guids.
   *
   * `membership === 'live'` only (K6 whole-branch review, Fable B — mirrors `selectedForDelete`'s
   * own filter above): a `'left'` row is no longer a member of the set on 7TV at all, and
   * `VoteSessionService.CreateAsync`'s set-session branch validates the whole ballot all-or-nothing
   * against the *live* membership (spec section 9 step 2) — one stale id in the request would fail
   * the entire create with 400 `emote_ids_invalid`, silently dropping every other selected emote
   * along with it.
   *
   * Distinct, for the same reason as `voteBallotEmoteIds` (plan 377, 2.5).
   */
  private readonly voteBallotSevenTvEmoteIds = computed(() => [
    ...new Set(
      this.selection
        .selectedItems()
        .flatMap((emote) => (emote.membership === 'live' ? [emote.sevenTvEmoteId] : [])),
    ),
  ]);

  /**
   * The size of the ballot `openCreateVoteSession` would actually send for the view shown right
   * now — `voteBallotSevenTvEmoteIds().length` in a non-active view, `voteBallotEmoteIds().length`
   * in the active one. Not `selection.selectedItems().length`: that counts every selected row
   * regardless of membership, so a non-active view's selection of `'left'`-only rows would read as
   * non-empty here while the ballot it would actually submit is empty (`membership === 'live'`
   * only, see `voteBallotSevenTvEmoteIds`'s own doc comment) — exactly the button-enabled-but-
   * dialog-opens-empty gap this closes.
   */
  protected readonly voteBallotSize = computed(
    () =>
      (this.isNonActiveView() ? this.voteBallotSevenTvEmoteIds() : this.voteBallotEmoteIds())
        .length,
  );

  /** Voting is locked exactly when deleting is (`actionSetViewLockReasonKey`): mid-switch (spec
   *  §36: the selected set is not yet the one shown), or while the shown non-active set's member
   *  list is loading, unreadable or inconsistent — not under a gap read (#457). A settled non-active view is otherwise a legitimate
   *  place to vote from since K6 (spec 9): it creates a set-session over the *shown* set rather
   *  than the null-session the active view creates. The dialog re-checks this at submit time. */
  protected readonly voteLocked = computed(() => this.voteLockReasonKey() !== null);

  /** The reason behind `voteLocked`, for the vote dialog, which re-checks it at submit time (the
   *  dialog outlives the moment its button was enabled): `actionSetViewLockReasonKey`, the same
   *  reason — and therefore the same paragraph — the dock shows next to the delete button. */
  protected readonly voteLockReasonKey = computed<string | null>(() =>
    this.actionSetViewLockReasonKey(),
  );

  /**
   * A delete run of this page is still writing, its `unknown` rows are being read back once more
   * (`settling`, #275, Plan-275 Festlegung 14), or its closing bookkeeping call (`sync-deleted`) is
   * still out — `onDeleted` edits the rows on screen once that call answers, so the set on screen
   * must not change until then. Locks the set dropdown with a visible reason.
   */
  protected readonly deleteRunActive = computed(
    () =>
      this.deleteService.isRunning() ||
      this.deleteService.run()?.phase === 'settling' ||
      this.deleteService.syncReport() === 'pending',
  );

  /**
   * The action bar is bound to the selection, but it must not disappear the moment a finished
   * delete clears it: the run summary carries the protocol download, and that file is the only
   * durable record of what was removed. So a live or settled run keeps the dock mounted.
   *
   * Mirrors each half's own template gate rather than just asking whether something is selected —
   * see actionDockHasContent for why the bar would otherwise render empty. The import clause repeats
   * `app-import-progress-section`'s gate exactly, `run()` included, since that component draws
   * nothing without a run to name.
   *
   * `importNoticePending`/`restoreNoticePending` (#149 P2, independent review) cover the one case
   * neither `deleteShown`/`restoreShown`/`importShown` can: a fresh pre-run duplicate check
   * (`already-present-filter.ts`) that filtered away *every* row. The engine then refuses to start
   * — no run, no queue — so without these two flags the dock (and the notice-carrying section/panel
   * inside it) would never mount for exactly the outcome the notice exists to report, and a user who
   * confirmed a restore of duplicates-only rows would see nothing happen at all.
   */
  protected readonly dockVisible = computed(() =>
    actionDockHasContent({
      hasActiveSet: this.selectedEmoteSetId() !== null,
      markedCount: this.selection.selectedKeys().length,
      deleteShown: this.deleteService.isRunning() || this.deleteService.queue().length > 0,
      // A confirmed delete whose pre-run live alias read is still out — or whose abort notice is
      // still showing — is invisible in every other clause here, marked count included: the reload
      // that prunes the selection is exactly the case this covers. See that signal's own doc.
      deleteConfirmPending: this.deleteService.confirmedRunPending(),
      restoreShown: this.restoreService.isRunning() || this.restoreService.queue().length > 0,
      // An import copies INTO this channel's set only when this channel is the chosen target — but
      // the run stays visible on every usage-stats page it is opened from (R9), source included, so
      // its start does not silently disappear the moment the picker closes. Deliberately NOT gated
      // on the set status, which is the whole point of the section sitting outside that gate.
      importShown:
        this.importService.run() !== null &&
        (this.importService.isRunning() || this.importService.queue().length > 0),
      importNoticePending: this.importService.duplicateNoticePending(),
      restoreNoticePending: this.restoreService.duplicateNoticePending(),
      // `app-undo-progress-section`'s own gate: it draws for a shown run whatever phase it is in,
      // and for the transient skipped notice of a start that left no run (#254).
      undoShown: this.undoService.run() !== null,
      undoNoticePending: this.undoService.noticePending(),
    }),
  );

  /**
   * Whether the push scope this page would capture still describes the channel in the URL — see
   * importScopeIsCurrent for the window this closes and for why neither isLoading() nor the set
   * status alone would do it. Gates the copy button visibly (a silently inert button reads as a
   * broken one) and openImportTarget itself.
   */
  //
  // Plus one condition of the set view's own (spec #200, 7.3): the loaded rows must belong to the
  // set now selected. Between a dropdown switch and the new rows landing the grid still shows the
  // previous set, and a capture there would pair one set's rows with the other set's id.
  protected readonly importScopeCurrent = computed(
    () =>
      importScopeIsCurrent(this.channelName(), this.setStatusChannel(), this.totalsChannel()) &&
      this.shownSetId() === this.selectedEmoteSetId(),
  );

  /**
   * Whether the header "Exportieren" button is disabled — Konzept "Auswahl überlebt Suche und
   * Filter" nachtrag (2026-09-19). Disabled only when there is nothing at all to act on: the
   * visible list AND the selection both empty. Used to disable on `atlasOrder().length === 0`
   * alone, which meant a filter that hid every row locked this out even while a selection built
   * across several searches survived underneath it — the exact bug this nachtrag fixes, one level
   * above the same mistake in `retainVisible()`. The dialog itself (`ExportDialog`) is what then
   * keeps a genuinely empty scope from being chosen or submitted once it opens.
   */
  protected readonly exportButtonDisabled = computed(
    () => this.atlasOrder().length === 0 && this.selection.selectedItems().length === 0,
  );

  /**
   * Whether the header "Übertragen" button is disabled — same empty-scope reasoning as
   * `exportButtonDisabled` above, plus the two locks the push shares with `app-import-trigger`
   * (see the template comment above both buttons): any 7TV-writing run active or settling, or a
   * confirmed one still being checked before its start (`startLocked`, #280), or the set
   * status/rows still belonging to the previous channel (`importScopeCurrent`).
   */
  protected readonly transferButtonDisabled = computed(
    () =>
      (this.importableVisible().length === 0 && this.importableSelection().length === 0) ||
      this.arbiter.startLocked() ||
      !this.importScopeCurrent() ||
      this.actionSetViewLockReasonKey() !== null,
  );

  /** Whether the sheet is actually showing the rows `atlasOrder()` describes — the same condition
   *  that picks the grid `@else` branch in the template (`usage-stats-page.html`'s
   *  `isLoading()`/`isAwaitingSync()`/`atlasOrder().length === 0` chain), pulled out as one named
   *  source rather than re-derived at the one other place that needs it (`showMarkAll` below). While
   *  `isLoading()` is true, `atlasOrder()` can still be non-empty — it still describes the OUTGOING
   *  query until `loadTotals()`'s response lands (see that method's own comment) — which is exactly
   *  the state this excludes. */
  protected readonly sheetShowsRows = computed(
    () => !this.viewLoading() && !this.isAwaitingSync() && this.atlasOrder().length > 0,
  );

  /** Whether the toolbar's mark-all control exists at all — a fine pointer (no write path off a
   *  phone, same reasoning as everywhere else selection appears) and the sheet actually showing a
   *  non-empty current view (`sheetShowsRows`). Scope is `atlasOrder()`, not `emotes()`: the button
   *  marks what the sheet is showing, filtered, sorted and banded, not the channel's whole universe
   *  underneath an active filter.
   *
   *  Codex/Opus review: this used to read `atlasOrder().length > 0` alone, which stayed true while
   *  the sheet itself showed the "sync pending" banner in place of the grid (`emotes()` — and with
   *  it `atlasOrder()` — is filled by the totals endpoint independently of the 7TV set status). The
   *  toolbar button was therefore live over rows nobody could see, and a press marked them into a
   *  dock with zero visible feedback (the dock mounts off `activeEmoteSetId`, which is exactly what
   *  is missing while the banner shows). Requiring `sheetShowsRows()` closes that window; it also
   *  makes the loading case redundant here, see `markAllDisabled` below. */
  protected readonly showMarkAll = computed(() => !this.isCoarse() && this.sheetShowsRows());

  /** Disabled once every row the sheet currently shows is already marked — a press that could not
   *  add anything is not a control worth pressing. Vacuously true on an empty view, which never
   *  matters in practice: `showMarkAll()` already hides the button there.
   *
   *  No loading gate here any more (Codex/Opus review): `showMarkAll()` now requires
   *  `sheetShowsRows()`, which is already false for the whole window `isLoading()` covers, so the
   *  button cannot be on screen while a reload is in flight in the first place — a second gate here
   *  for the same case would just be two locks on one door. The per-band select-all button in the
   *  template loses the same dead binding for the same reason, only more directly: it sits inside
   *  the grid `@else` branch itself, which `isLoading()` never reaches at all. */
  protected readonly markAllDisabled = computed(() =>
    this.atlasOrder().every((emote) => this.selection.isSelected(emote)),
  );

  /**
   * Count of the grid selection that would actually be captured by the dock's copy shortcut —
   * built on `selection.selectedItems()`, the one source every displayed count now reads from
   * (Konzept "Auswahl überlebt Suche und Filter" 1, "eine Zahl je Knopf, aus einer Quelle"), NOT
   * the raw `selection.selectedKeys()`. A key that a reload actually dropped from the unfiltered
   * `emotes()` universe (an emote deleted externally, which the totals query filters via
   * `!e.IsArchived`) does not resolve here even before `retainAmong()`/`clear()` catch up and prune
   * `selectedKeys()` itself — so this count can briefly run ahead of a stale key set, never behind
   * it. A name/usage filter hiding a marked row, by contrast, no longer touches either number at
   * all. Gating the shortcut and its label on the raw key count would let `importShortcutLocked`
   * report "unlocked" with zero resolvable rows, so a click runs into `openImportTarget`'s
   * `captured.selection.length === 0` guard and silently does nothing — no dialog, no feedback. If
   * only some rows survive, the label would announce more emotes than the run actually copies.
   */
  protected readonly importShortcutSelectionCount = computed(
    () => this.importableSelection().length,
  );

  /**
   * The marked rows the copy flow may take: `membership === 'live'` only. `emotes()` already
   * drops `left` rows; this stays as defense in depth, because copying one would put an emote into
   * the target that the source set no longer holds. Same rule as `selectedForDelete` and
   * `voteBallotSevenTvEmoteIds`; the dialog's counts and the copied rows read this one source.
   *
   * Deduplicated per set entry (`dedupeImportRows`) **before** the capture, so the dialog counts
   * exactly what the run will copy. Two slot cards of one emote are two entries under two aliases
   * and both are copied (#444, reversing plan 377 A6, which kept one per 7TV id): the copy
   * reproduces the source set entry by entry.
   */
  private readonly importableSelection = computed(
    () =>
      dedupeImportRows(
        this.selection
          .selectedItems()
          .filter((emote) => emote.membership === 'live')
          .map(toImportRow),
      ).rows,
  );

  /** `importableSelection`'s counterpart for the "visible" scope (the grid as filtered). */
  private readonly importableVisible = computed(
    () =>
      dedupeImportRows(
        this.atlasOrder()
          .filter((emote) => emote.membership === 'live')
          .map(toImportRow),
      ).rows,
  );

  /** Wording for the dock's hidden-by-filter secondary line (Konzept "Auswahl überlebt Suche und
   *  Filter" 2.2) — only ever read from the template behind `shownHiddenSelectedCount() > 0`,
   *  so the "no permanent control" rule (Frontend-Zurückhaltung) lives in the `@if`, not here.
   *  The key comes from the same helper the announcer uses, so the shown and the spoken sentence
   *  cannot drift apart. */
  protected readonly hiddenSelectedFilterKey = computed(() =>
    hiddenByFilterNoticeKey(this.shownHiddenSelectedCount()),
  );

  /** `selection.hiddenSelectedCount()` as the dock shows and speaks it: held at its last value while
   *  a chosen tag's emotes load. The view is empty for that window on purpose (`filteredEmotes`),
   *  which would read every marked emote as hidden for one request — a dock line that would come
   *  and go (a layout jump) and be spoken. */
  protected readonly shownHiddenSelectedCount = linkedSignal<
    { pending: boolean; count: number },
    number
  >({
    source: () => ({
      pending: this.tagFilterPending(),
      count: this.selection.hiddenSelectedCount(),
    }),
    // While pending the view is empty, so `count` is the whole marked count: it caps the held
    // value, which therefore cannot outlive a selection cleared inside that window.
    computation: ({ pending, count }, previous) =>
      pending ? Math.min(previous?.value ?? 0, count) : count,
  });

  /**
   * The same number again, but 0 whenever the dock's hidden-by-filter line is not on screen —
   * what `DockOutcomeAnnouncer` speaks (docs/UI-Designsprache.md §4.5). The visible line is
   * `aria-hidden`, so this is the only voice it has, and it must say exactly what is shown: the
   * line lives behind the dock's `!isCoarse()` gate and behind the marking half's active-set gate,
   * and a selection is only reachable with a fine pointer in the first place. `dockVisible()` is
   * implied by an active set plus a non-zero marked count and is therefore not repeated here.
   */
  protected readonly dockHiddenSelectedCount = computed(() =>
    !this.isCoarse() && this.selectedEmoteSetId() !== null ? this.shownHiddenSelectedCount() : 0,
  );

  /**
   * The dock's own marked-count row (`usageStats.dock.marked`, next to `selection.selectedItems()
   * .length`) is created by the same set gate (`@if (selectedEmoteSetId() && activeEmoteSetId();
   * as setId)`) that fills it — the exact case §4.5 describes for `dockHiddenSelectedCount` above: appearing content does not announce
   * itself. This used to feed the announcer the raw, continuously live `selection.selectedItems()
   * .length`, which meant an individual mark or unmark — already announced by its own cell's
   * `aria-pressed` flip — spoke a *second* time here, one paragraph per click; ten keyboard marks
   * became ten status paragraphs (Opus review). Only a bulk-mark gesture (the toolbar's "mark all",
   * the per-band one) has no cell of its own to announce through, so only those two write
   * `bulkMarkAnnouncement`/`bulkMarkSnapshot` (see `markAll()`/`selectBand()`) — the number is the
   * selection size *after* the gesture, not a running total.
   *
   * 0 whenever the row itself is not on screen, same gates as `dockHiddenSelectedCount` above, plus
   * two more: 0 whenever the selection is empty, and 0 whenever the live selection no longer matches
   * `bulkMarkSnapshot` — the exact key set the last bulk gesture left behind. The second condition is
   * the one a plain "did it reach zero" check misses (Codex P2, follow-up 2026-09-19): unmarking a
   * *single* row after a bulk mark leaves the selection non-empty, so the old code kept showing the
   * stale total, and a second "mark all" that happened to land back on the very same number then
   * wrote that number again — an unchanged `role="status"` paragraph announces nothing for a mutation
   * that did not touch its text, so a real second bulk gesture went unheard. Any non-bulk change
   * (an individual click, `retainAmong()`'s pruning, `clear()`) now retires the row instead — the
   * `@if` in `DockOutcomeAnnouncer` unmounts it — so the *next* bulk gesture always remounts it fresh,
   * a genuine DOM mutation, even when the number it carries repeats. `matchesBulkMarkSnapshot()`
   * holds the one place this comparison happens; nothing else re-derives it.
   */
  private readonly bulkMarkAnnouncement = signal(0);

  /** Selection key snapshot the last bulk-mark gesture (`markAll()`/`selectBand()`) left behind, or
   *  `null` before either has ever fired — see `dockMarkedCount`'s comment for what this guards
   *  against. A signal, not a plain field, because `dockMarkedCount` reads it: a `computed()` that
   *  reaches through the instance for mutable state never reacts to it (rule 14). It would happen to
   *  work today, since every write here is paired with a `bulkMarkAnnouncement` write that does
   *  invalidate the computed — but that is a coincidence of call order, not a property anyone should
   *  have to preserve. */
  private readonly bulkMarkSnapshot = signal<ReadonlySet<string> | null>(null);

  protected readonly dockMarkedCount = computed(() =>
    !this.isCoarse() &&
    this.dockVisible() &&
    this.selectedEmoteSetId() !== null &&
    this.selection.selectedItems().length > 0 &&
    this.matchesBulkMarkSnapshot()
      ? this.bulkMarkAnnouncement()
      : 0,
  );

  /**
   * Whether the dock's copy shortcut (Designsprache §8.7, an allowance on revocation rather than a
   * requirement) is disabled.
   * `!isCoarse()` and an active 7TV set are deliberately not part of this — the shortcut only ever
   * renders inside the dock's own `!isCoarse()` gate and the marking half's set gate, so
   * re-checking either here would test a condition it can never actually violate. See
   * importShortcutDisabled for why the remaining three locks are exactly the header button's, and
   * importShortcutSelectionCount for why the count feeding it is not the raw selection size.
   */
  protected readonly importShortcutLocked = computed(() =>
    importShortcutDisabled({
      selectionCount: this.importShortcutSelectionCount(),
      importScopeCurrent: this.importScopeCurrent(),
      hasActiveRun: this.arbiter.startLocked(),
      setViewLocked: this.actionSetViewLockReasonKey() !== null,
    }),
  );

  /** Occupied slots after the pending selection would be deleted — the dock's one number. Counted
   *  in slots, not rows (`pendingRemovalSlots`, AK 58), against the shown set's own budget. */
  protected readonly projectedSlots = computed(() => {
    const budget = this.slotBudget();
    if (budget?.capacity == null) {
      return null;
    }
    return {
      projected: Math.max(budget.occupied - this.pendingRemovalSlots(), 0),
      capacity: budget.capacity,
    };
  });

  constructor() {
    effect(() => {
      this.load(
        this.channelName(),
        this.from(),
        this.to(),
        this.rangeResolved(),
        this.selectedEmoteSetId(),
        this.awaitingEmoteSetId(),
      );
    });

    // Decision #3: a *readable* set list that rejects the URL's id (unknown, or hidden per decision
    // #4) removes it — silently and without a history step (setParams always replaces). A pinned
    // channel (list unreadable) or an empty param never reaches shouldClearStaleEmoteSetIdParam as
    // true in the first place, so this cannot fight the pin logic below.
    effect(() => {
      if (this.shouldClearStaleEmoteSetIdParam()) {
        untracked(() => this.setQuery.setParams({ emoteSetId: '' }));
      }
    });

    // Decision #3, other half (refined 2026-09-22): once the set list has failed to load for the
    // channel now on screen *without ever having been read*, pin the display to the active set, so a
    // later successful read (the loud channel.synced reload below) cannot jump the view out from
    // under someone reading it. `emoteSetListUnavailable()` is already false for a failed reload
    // after a good read — `lastReadSetList` absorbs that one, so it never pins. Reading
    // channelName() here is what makes the pin channel-scoped rather than global.
    effect(() => {
      if (this.emoteSetListUnavailable()) {
        const channelName = this.channelName();
        untracked(() => this.pinnedToActiveChannel.set(channelName));
      }
    });

    // Latches every successful read of the set list for its channel (decision 2026-09-22) — what
    // `emoteSetList()` keeps serving when a later reload fails.
    effect(() => {
      if (this.emoteSetListResource.hasValue()) {
        const list = this.emoteSetListResource.value();
        const channelName = this.channelName();
        untracked(() => this.lastReadSetList.set({ channelName, list }));
      }
    });

    // Latches every successful coverage read — what `importCoverage()` keeps serving when a later
    // reload of the same scope fails.
    effect(() => {
      if (this.importCoverageResource.hasValue()) {
        const read = this.importCoverageResource.value();
        untracked(() => this.lastImportCoverage.set(read));
      }
    });

    // The viewed set just became (or stopped being) the channel's active set, under rows merged for
    // the other kind of view (`viewKindStale`) — reload them now rather than wait for the next event;
    // `viewSwitching` keeps delete and vote locked until they land. Silent: nobody asked for this,
    // so neither the skeleton nor the selection may move under the user. Runs once per flip — a
    // failed reload leaves the lock (and the error state) standing instead of retrying in a loop.
    // Only while the selected set is still the one on screen: when the flip also moved the
    // selection (the URL follows the active set), the load effect above is already on it.
    effect(() => {
      if (
        this.viewKindStale() &&
        this.shownSetId() === this.selectedEmoteSetId() &&
        this.totalsChannel() === this.channelName() &&
        !this.awaitingEmoteSetId()
      ) {
        untracked(() =>
          this.loadTotals(this.channelName(), this.from(), this.to(), this.selectedEmoteSetId()),
        );
      }
    });

    // #94's reconciliation, deferred: a same-channel reload's rows landed while a non-active view's
    // member list was still loading (see selectionReconcilePending). Runs once the list settles.
    effect(() => {
      if (this.selectionReconcilePending() && !this.liveMembersSettling()) {
        untracked(() => this.reconcileSelection());
      }
    });

    // Keyed on channelName() alone, deliberately separate from load()'s effect above: that one also
    // reruns on a bare range correction, and an expanded collision list the user just opened must
    // not collapse under them just because "all time" resolved against the tracking start a moment
    // later. A genuine channel switch is the only thing that should re-collapse it.
    effect(() => {
      this.channelName();
      this.duplicatesExpanded.set(false);
    });

    this.watchOwnRunSettles();

    // A selection made in a desktop window would otherwise survive invisibly into the touch mode and
    // reappear on the way back.
    effect(() => {
      if (this.isCoarse()) {
        this.selection.clear();
      }
    });

    // A set or channel switch retires the retry hint of the run before it.
    effect(() => {
      this.channelName();
      this.shownSetId();
      untracked(() => this.dismissRetryHint());
    });

    // Resolves "all time" against the tracking start as soon as it is known — the initial from()
    // is only a placeholder (see its declaration). Every consumer of from() (grid request,
    // drilldown, export, vote-session prefill) inherits the corrected value. Re-selecting "all" in
    // the menu writes the same date again, which a signal treats as no change — so this cannot loop.
    effect(() => {
      const earliest = this.allTimeEarliest();
      if (this.rangePreset() === 'all' && earliest) {
        this.from.set(allTimeStart(earliest));
      }
    });

    // The column count follows the element that actually holds the cells. The incumbent grid read
    // window.innerWidth while the shell capped content at 1024 px, which is how a 2560 px monitor
    // ended up with eight 113 px cards in a 992 px container. The cap is 1280 px since #93; the
    // numbers here are the 2026-08-06 measurement and stay as measured.
    effect((onCleanup) => {
      const element = this.sheetRef().nativeElement;
      this.sheetWidth.set(element.clientWidth);
      const observer = new ResizeObserver((entries) => {
        this.sheetWidth.set(entries[0].contentRect.width);
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    effect((onCleanup) => {
      const element = this.stickyBarRef().nativeElement;
      const measure = () =>
        this.sidecarTop.set(ATLAS_STICKY_TOP_PX + element.offsetHeight + SIDECAR_GAP_PX);
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // A shorter list must not leave the tab stop pointing past its end — the next arrow key would
    // then find no row to move from and the grid would be unreachable by keyboard.
    effect(() => {
      if (this.activeIndex() >= this.atlasOrder().length) {
        this.activeIndex.set(0);
      }
    });

    // Mirrors the dock's ACTUAL rendered height into the shared clearance signal, not a fixed
    // guess mirrored from dockVisible() (Codex review, 2026-09-24) — a delete/import/restore run
    // with several failed or in-progress rows can grow `.app-dock`'s scrollable inner container up
    // to 70vh (usage-stats-page.html's `max-h-[70vh]`), well past what any single constant could
    // cover, and a footer padded for less than that would sit under the dock's own overflow.
    // Measuring the rendered element rather than re-deriving visibility also folds the isCoarse()
    // gate in for free: the dock's own `@if (dockVisible() && !isCoarse())` in the template
    // unmounts it under a coarse pointer exactly like it does when dockVisible() goes false, so
    // dockRef() reads undefined either way and the branch below releases the reservation without a
    // second, separately-maintained condition here.
    effect((onCleanup) => {
      const element = this.dockRef()?.nativeElement;
      if (!element) {
        this.dockHeightPx.set(0);
        this.dockClearance.release();
        return;
      }

      const measure = () => {
        const height = element.offsetHeight;
        this.dockHeightPx.set(height);
        this.dockClearance.reserve(height);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // The chosen tag's keys reach the filter once they are loaded — and only if they belong to the
    // tag still chosen: a slow answer for a tag the user has since left must not narrow the grid to
    // it (rule 14: the filter reads signals, so this is a write into one, not a mutation behind it).
    effect(() => {
      if (!this.tagFilterEntriesResource.hasValue()) {
        return;
      }
      const loaded = this.tagFilterEntriesResource.value();
      if (loaded.tagId === this.usageFilter.tagId()) {
        this.usageFilter.setTagKeys(loaded.keys);
      }
    });

    // The chosen tag was deleted elsewhere: its entries answer 404 — reload the list so the dead
    // tag is dropped (the reconciliation below), the way the tags page does.
    effect(() => {
      const loadError = this.tagFilterEntriesResource.error();
      if (
        loadError instanceof HttpErrorResponse &&
        apiErrorTranslationKey(loadError) === TAG_NOT_FOUND_KEY
      ) {
        untracked(() => this.tagsResource.reload());
      }
    });

    // A chosen tag the loaded list does not name — deleted meanwhile, or carried over from the
    // previous channel (the filter outlives a channel switch) — is dropped from the filter rather
    // than left narrowing the grid with a select that can no longer show it. Only against a list
    // that actually loaded: a failed or still-loading list proves nothing.
    effect(() => {
      const tagId = this.usageFilter.tagId();
      if (tagId === null || !this.tagsResource.hasValue()) {
        return;
      }
      if (!this.tagsResource.value().tags.some((tag) => tag.id === tagId)) {
        this.usageFilter.setTag(null);
      }
    });

    // Tag state belongs to one channel. On a switch the chosen tag goes too: tag ids are per
    // channel, and the filter (created once per page instance) would otherwise apply the previous
    // channel's keys to the new channel's rows — 7TV ids are shared across channels, so some would
    // match — before the new list could name, or fail to name, that tag. The acknowledgement and a
    // removal error go with it, like the selection-pruned notice (load()); keyed on the channel
    // alone, since a range change does not touch tags.
    effect(() => {
      const channelName = this.channelName();
      untracked(() => {
        if (this.tagFilterChannel !== null && this.tagFilterChannel !== channelName) {
          this.usageFilter.setTag(null);
        }
        this.tagFilterChannel = channelName;
        this.resetTagFeedback();
        this.tagRemovalErrorKey.set(null);
      });
    });

    this.destroyRef.onDestroy(() => {
      this.syncPoll?.unsubscribe();
      if (this.seriesRefetchTimer !== null) {
        clearTimeout(this.seriesRefetchTimer);
      }
      this.resetSelectionPrunedFeedback();
      this.resetTagFeedback();
      // Leaving the page must give the reservation back immediately — otherwise a switch to a
      // channel with no active set (dockVisible() never becomes false again on THIS instance,
      // since the component is destroyed first) would leave the footer needlessly clear on every
      // later route until a page that sets its own reservation happens to override it.
      this.dockClearance.release();
    });

    // Live refresh after the worker's usage flush and after real emote-inventory changes
    // (`channel.synced` only fires when a sync actually changed something — add/remove on 7TV,
    // set swap, mass delete).
    // The row reload is deliberately quiet: neither the selection nor the skeleton may move under a
    // user who did not ask for anything — this update arrives unrequested. (The one exception is a
    // sync that moves the selected set itself: the load effect reloads loudly then, see below.)
    liveReload(this.liveUrl, {
      accept: [
        LIVE_EVENT_TYPES.usageFlushed,
        LIVE_EVENT_TYPES.channelSynced,
        LIVE_EVENT_TYPES.backfillProgress,
      ],
      debounceMs: CHANNEL_RELOAD_DEBOUNCE_MS,
    }).subscribe((seen) => {
      // A backfill block moves the imported range; the worker also publishes `usage.flushed` per
      // committed block, so the rows follow on their own below. Only the disclosure is refetched here.
      if (seen.has(LIVE_EVENT_TYPES.backfillProgress)) {
        this.importCoverageResource.reload();
      }
      // A sync can move the active set id, its capacity or the occupied-slot count — nothing else in
      // EmoteSetStatus moves on a sync, so it always earns a refetch. And the rows wait for it, a
      // flush in the same burst included: asked under the page's own active id, they would be
      // requested for a set the sync may just have replaced — stamped as the active view, and
      // reconciled against, so a marked emote without counts in the old set would drop out of the
      // selection before the status even named the new one (O2 review fix). refreshSetStatus
      // reloads the rows once the status is in (`reloadRowsAfter`).
      if (seen.has(LIVE_EVENT_TYPES.channelSynced)) {
        // This event is what awaitSync is really waiting for — the probes are only there for the
        // case where it never shows up. The status is refetched right below, so letting the
        // remaining probes run would only ask the same question again. This path is unconditional
        // and does not touch setStatusFlushProbeGate — a sync is a real inventory change, not the
        // bounded "did the flush catch up yet" question the gate answers.
        this.stopAwaitingSync();
        // The set LIST changes far less often than status/totals, but it does change (a new set
        // created on 7TV, one renamed) — and this is the one loud signal spec E19 ties a re-fetch
        // to. Never on the silent `usage.flushed` branch below.
        this.emoteSetListResource.reload();
        // The tags' in-set counts are read against the set's current members (spec 9.6) — a sync
        // that changed them changes the counts. Same loud-only rule as the set list.
        this.tagsResource.reload();
        // Same rule one level down (spec 8.3): a non-active view's member list follows the loud
        // reload, never the silent one. A no-op while no non-active set is selected. Deliberately
        // not held back for the status (AK 52): should the status make the chosen set the active
        // one, `liveMembersParams` turns `undefined` and the resource drops this request itself.
        this.reloadLiveMembers();
        // A flush in the same burst moved the numbers under the series too; the status-first path
        // refreshes it once the set is known to have stayed.
        this.refreshSetStatus({
          reloadRowsAfter: true,
          refreshSeriesAfter: seen.has(LIVE_EVENT_TYPES.usageFlushed),
        });
        return;
      }
      // A burst of nothing but `backfill.progress` has no rows to reload.
      if (!seen.has(LIVE_EVENT_TYPES.usageFlushed)) {
        return;
      }
      // Not while a URL-carried set is still unconfirmed: `selectedEmoteSetId()` answers with the
      // active set as a placeholder until the set list is in (see `awaitingEmoteSetId`), and rows
      // requested for that placeholder would briefly claim to be the chosen set's.
      if (!this.awaitingEmoteSetId()) {
        this.loadTotals(this.channelName(), this.from(), this.to(), this.selectedEmoteSetId());
        this.refreshSeriesQuietly();
      }
      if (
        seen.has(LIVE_EVENT_TYPES.usageFlushed) &&
        this.setStatusFlushProbeGate.shouldRefreshOn(this.setStatus())
      ) {
        // A flush can move the same DTO's botsExcludedSince and sharedChatSeparatedSince: each is
        // set the moment a flush first counts that kind of usage for this channel, not by a sync.
        // Both are MINs over growing dates and therefore provably done changing once they hold a
        // date, but most channels never take part in a shared-chat session at all, so
        // sharedChatSeparatedSince alone staying null must not license asking forever — the gate
        // caps this at the first few bursts after a mount/channel switch (see its own doc) instead
        // of deriving "still worth asking" from the data. A failure here locks deleting and voting
        // just like a sync's failed refresh does — deliberately: a status we cannot read is unknown,
        // whichever event asked for it. Nothing else follows (see refreshSetStatus).
        this.refreshSetStatus();
      }
    });

    // Keeps a shown sync-failure reason current — see the constant's comment for why polling is the
    // only option here. A signal effect already gives "start when true, stop when false, restart on
    // change" for free: syncFailureReason() and channelName() are the only two reads before the
    // timer is built, so a resolved reason, a cleared reason or a channel switch all clean up the
    // same way, through onCleanup — which also cancels an in-flight request, not just future ticks,
    // so a channel switch mid-poll cannot land a foreign channel's status on this page (getSetStatus
    // is a plain HttpClient call with no shareReplay, so unsubscribing does cancel it).
    effect((onCleanup) => {
      const reason = this.syncFailureReason();
      if (!reason) {
        return;
      }
      const channelName = this.channelName();

      const recheck = timer(SYNC_FAILURE_RECHECK_INTERVAL_MS, SYNC_FAILURE_RECHECK_INTERVAL_MS)
        .pipe(switchMap(() => this.requestBackgroundSetStatus(channelName)))
        .subscribe((status) => {
          if (!status || this.channelName() !== channelName) {
            return;
          }
          this.adoptSetStatus(channelName, status);
          // Mirrors awaitSync's own resolution: a resolved set id needs the grid filled in, which a
          // status refresh alone does not do. Read now rather than closed over at effect start,
          // because the range can change while this keeps polling (see the comment above — range
          // changes do not re-run this effect) and a stale from/to would fetch the wrong window.
          // Not while a URL-carried set is unconfirmed (see the live-reload subscription above).
          if (status.activeEmoteSetId && !this.awaitingEmoteSetId()) {
            this.loadTotals(channelName, this.from(), this.to(), this.selectedEmoteSetId());
          }
        });
      onCleanup(() => recheck.unsubscribe());
    });
  }

  // See VoteSessionDetailPage.trackRow for the full reasoning: rows() rebuilds fresh row arrays on
  // every recompute, so tracking by index (not identity) keeps the row views stable and avoids
  // rebuilding every cell — the inner @for (… track emote.slotKey) still reconciles row content
  // correctly on a resize (DECISIONS 2026-08-30; the inner key is the card's slotKey since #377).
  protected trackRow(index: number): number {
    return index;
  }

  protected refresh(): void {
    // Forces a fresh active-set request even though the channel has not changed: load()'s guard
    // above only exists to stop a bare range correction from asking twice, and must not also
    // swallow the one deliberate retry a previously failed request needs.
    this.requestedSetStatusFor = null;
    // A failed first coverage read leaves the resource in error with unchanged params, so nothing
    // else would ask again. `reload()` is a no-op without params (no set known). It does not flip the
    // loading state synchronously, so the direct load() below still goes out with the range as it is;
    // if the coverage then moves "all time" to an earlier first imported day, the load effect asks
    // the totals a second time with the corrected `from`. Accepted: a deliberate, rare user action,
    // and the alternative (holding the refresh back on a state that has not changed yet) risks no
    // request at all.
    this.importCoverageResource.reload();
    // A loud reload (spec 8.3): the member list too, not just the numbers. No-op in the active view.
    this.reloadLiveMembers();
    this.load(
      this.channelName(),
      this.from(),
      this.to(),
      this.rangeResolved(),
      this.selectedEmoteSetId(),
      this.awaitingEmoteSetId(),
    );
  }

  /**
   * Handles a choice from `<app-emote-set-menu>`. Writes the URL — plus lifting a pin, see below —
   * and nothing else (T4.0/T4.2 decision #1) — every consequence of a set switch (clearSeriesCache, retainAmong, the totals/series
   * refetch) already follows from `selectedEmoteSetId()` changing under the constructor's load
   * effect. Choosing the active set writes `''`, not its own id (setParams already treats a value
   * equal to the default as "remove the param" — see list-query-state.ts), so the URL never spells
   * out an id it would just have to recognise as "the active one" again on the next read.
   */
  protected onEmoteSetSelected(id: string): void {
    // The trigger is disabled while a delete run is out (`deleteRunActive`); this guards a choice
    // that outraces that lock.
    if (this.deleteRunActive()) {
      return;
    }
    // A deliberate choice lifts the pin for this channel (operator decision 2026-09-22): the pin
    // exists so the view never moves *unrequested*, not to ignore a choice. The dropdown can only be
    // opened on a readable list, so the chosen id goes through the usual validation from here on.
    if (this.isPinnedToActiveSet()) {
      this.pinnedToActiveChannel.set(null);
    }
    this.setQuery.setParams({ emoteSetId: id === this.activeEmoteSetId() ? '' : id });
  }

  /** Signature takes `string` because SegmentedControl is untyped by design — one control for every
   *  small mutually-exclusive set, and a generic there would have to be threaded through every use. */
  protected setSortKey(key: string): void {
    if (this.sortKey() === key) {
      return;
    }

    this.sortKey.set(key as SortKey);
    // Every key change starts at "most first" again. Carrying an ascending order over to a
    // different column silently answers a question nobody asked twice.
    this.sortDirection.set('desc');
    // A different sort key reorders the whole grid, and a shift-range anchor is a position in the
    // OLD order — keeping it would let the next shift-click sweep up rows the user never saw next
    // to each other. The selection itself survives, though (Konzept 2.3, the operator's decision):
    // the reorder says nothing about which rows are still wanted, only the anchor is stale.
    this.selection.resetAnchor();
  }

  /** Keeps the selection on purpose: reversing a list the user is still looking at does not move
   *  anything out from under a shift-range anchor the way a different column does. */
  protected setSortDirection(direction: string): void {
    this.sortDirection.set(direction as SortDirection);
  }

  protected inspect(emote: EmoteUsageTotal): void {
    this.inspectedId.set(emote.slotKey);
  }

  /** Pointer or focus landing on a cell makes it both the inspected row and the grid's tab stop. */
  protected onCellFocus(emote: EmoteUsageTotal, index: number): void {
    this.inspectedId.set(emote.slotKey);
    this.activeIndex.set(index);
  }

  /**
   * Whether a row has a history to open (spec #200, 7.2, drilldown gate): `/daily` asks by
   * `Emote.Id` and answers in counts, so a row without either — a live member with no counts under
   * the shown set — has nothing the dialog could show.
   */
  protected canDrilldown(emote: EmoteUsageTotal): boolean {
    return emote.emoteId !== null && emote.totalUseCount !== null;
  }

  /** The name-twin marker's set names (E24, AK 59) — see `emoteSetNames`. */
  protected nameTwinSetNames(emote: EmoteUsageTotal): string {
    const names = this.emoteSetNames();
    return emote.nameTwinEmoteSetIds.map((id) => names.get(id) ?? id.slice(-6)).join(', ');
  }

  /**
   * On a fine pointer a click selects. On a coarse one it opens the drilldown instead — there is no
   * write path left to select for once the 7TV token can no longer be copied off a phone, so the
   * whole cell means exactly one thing there. Either way it pins the inspector to the clicked cell.
   *
   * The pinning is what makes the inspector usable without a pointer at all: on a touch screen
   * there is no hover to drive it, so without this the line would keep describing the busiest emote
   * no matter what the user tapped. Safari also does not focus a button on click, so relying on the
   * focus handler alone would leave the same gap on a desktop browser.
   */
  protected onCellClick(emote: EmoteUsageTotal, index: number, event: MouseEvent): void {
    this.inspectedId.set(emote.slotKey);
    this.activeIndex.set(index);

    // On a coarse pointer the cell has only one meaning left. Returning before the selection call
    // rather than gating the whole method keeps inspectedId/activeIndex in sync, which is what the
    // sidecar and the roving tab stop read.
    if (this.isCoarse()) {
      this.openDrilldown(emote);
      return;
    }

    this.dismissRetryHint();
    this.selection.onRowClick(emote, event);
  }

  protected onAtlasKeydown(event: KeyboardEvent): void {
    // Space marks, Enter opens the history. They used to do the same thing, because both fire a
    // native click on a <button> — which left the keyboard with no way at all to reach the per-cell
    // trigger without giving it a second tab stop in a grid that deliberately has one.
    if (event.key === 'Enter') {
      const emote = this.atlasOrder()[this.activeIndex()];
      if (emote) {
        // Before the browser turns this keydown into a click on the cell, which would select it.
        event.preventDefault();
        this.openDrilldown(emote);
      }
      return;
    }

    const next = moveInAtlas(this.rows(), this.activeIndex(), event.key);
    if (next === null) {
      return;
    }

    // Only now: an unhandled key (typing into nothing, Tab out of the grid) must keep its default.
    event.preventDefault();
    this.activeIndex.set(next);
    this.focusCell(next);
  }

  /** Adds every row of one atlas group to the selection — the "never used" band, or one add day. */
  protected selectBand(key: AtlasGroupKey): void {
    const group = this.atlasGroups().find((candidate) => candidate.key === key);
    if (group) {
      this.dismissRetryHint();
      this.selection.selectMany(group.items);
      // A bulk gesture, unlike an individual click, has no cell of its own to announce through —
      // see `dockMarkedCount`'s comment for why only these two writers exist.
      this.recordBulkMarkAnnouncement();
    }
  }

  /** The toolbar's mark-all control (see `showMarkAll`/`markAllDisabled`) — scope is the current
   *  filtered/sorted/banded view, exactly what `atlasOrder()` returns and the sheet is showing. */
  protected markAll(): void {
    this.dismissRetryHint();
    this.selection.selectMany(this.atlasOrder());
    // See `selectBand()`'s comment just above for why this writes here and `dockMarkedCount`'s own
    // comment for why the announcer needs it at all.
    this.recordBulkMarkAnnouncement();
  }

  protected fillPercent(emote: EmoteUsageTotal): number {
    // Band peaks are not on screen in the "Recently added" mode, so a bar measured against one would
    // claim a comparison the sheet does not show.
    return this.addedMode() ? 0 : (this.fillPercents().get(emote.slotKey) ?? 0);
  }

  /** Compact figure printed onto the sprite — "9,4k" fits a 64 px cell, "9412" does not. */
  protected shortCount(count: number): string {
    const locale = toLocale(this.languageService.lang());
    return count >= 1000
      ? `${(count / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })}k`
      : count.toLocaleString(locale);
  }

  protected formatCount(count: number): string {
    return count.toLocaleString(toLocale(this.languageService.lang()));
  }

  protected formatPercent(share: number): string {
    return share.toLocaleString(toLocale(this.languageService.lang()), {
      style: 'percent',
      maximumFractionDigits: share < 0.1 ? 1 : 0,
    });
  }

  /**
   * Whole percent for a band's share, its own function rather than a mode of formatPercent(): that
   * one also renders the concentration sentence, which is deliberately allowed a decimal.
   *
   * A live band that rounds to nothing reads as "<1 %" instead of "0 %" — with a name filter active
   * a band can legitimately be down to a fraction of a percent, and zero is what the dead band
   * means.
   */
  protected formatBandShare(share: number): string {
    const locale = toLocale(this.languageService.lang());
    if (share > 0 && share < 0.005) {
      return `<${(0.01).toLocaleString(locale, { style: 'percent' })}`;
    }
    return share.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 });
  }

  /** The "no counts" group gets an outline instead of a band fill: it is not a fifth band on the
   *  lightness ramp (§2.5), and a filled chip would claim a place on it. */
  protected bandFill(band: AtlasGroupKey): string {
    return isUsageBand(band) ? USAGE_BAND_FILL[band] : 'inset-ring-1 inset-ring-border-strong';
  }

  protected isAddedDayGroup(key: AtlasGroupKey): boolean {
    return key.startsWith('day:');
  }

  /**
   * The heading of a group as a translation key plus its parameters: a usage band, the "no counts"
   * group, or an add day ("Today · 16.10." / "Yesterday · …" / the bare date, "Date unknown").
   * Reads the language and the clock on every call, like `formatDate`, so a switch re-renders it.
   */
  protected groupTitle(key: AtlasGroupKey): { key: string; params: Record<string, string> } {
    if (key === 'unknown-date') {
      return { key: 'usageStats.addedGroup.unknown', params: {} };
    }
    if (!key.startsWith('day:')) {
      return { key: `usageStats.bands.${key}.title`, params: {} };
    }
    const day = key.slice(4);
    const kind = addedDayKind(day, new Date());
    return { key: `usageStats.addedGroup.${kind}`, params: { date: this.formatDate(day) } };
  }

  protected trendFor(
    emote: Pick<EmoteUsageTotal, 'totalUseCount' | 'previousWindowUseCount' | 'firstSeenAt'>,
  ): UsageTrend {
    const trackedSince = this.coverageStart();
    // No counts under the shown set means no trend either — "unknown" is the one honest answer, and
    // never a "falling" computed from a coerced 0.
    if (!trackedSince || emote.totalUseCount === null || emote.previousWindowUseCount === null) {
      return 'unknown';
    }

    return usageTrend({
      totalUseCount: emote.totalUseCount,
      previousWindowUseCount: emote.previousWindowUseCount,
      firstSeenAt: emote.firstSeenAt,
      windowStart: this.from(),
      windowEnd: this.to(),
      trackedSince,
    });
  }

  protected isUnderObservation(emote: EmoteUsageTotal): boolean {
    return isUnderObservation(emote.firstSeenAt, new Date());
  }

  /** Whole days the emote has been in the set; floored at 0 so a clock skew cannot read as "-1". */
  protected observationDays(emote: EmoteUsageTotal): number {
    return Math.max(daysInSet(emote.firstSeenAt, new Date()) ?? 0, 0);
  }

  // Day zero gets its own wording: "seit 0 Tagen" is not a sentence anyone writes.
  protected observationLabelKey(emote: EmoteUsageTotal): string {
    const days = this.observationDays(emote);
    return days === 0
      ? 'usageStats.observationToday'
      : pluralKey(days, 'usageStats.observationAge');
  }

  protected formatDate(iso: string | null): string {
    if (!iso) {
      return '—';
    }

    // A bare yyyy-MM-dd value (lastUsedDate, peak.date, botsExcludedSince, sharedChatSeparatedSince
    // — all date-only, no time
    // of their own) must read as local midnight, not UTC midnight: `new Date('yyyy-MM-dd')` parses
    // as the latter, and toLocaleDateString then renders it in the viewer's zone, which reads as the
    // previous day for anyone west of UTC. A value that already carries a time part (e.g.
    // trackedSince, a full UTC timestamp) has its own offset and must parse unshifted, so only the
    // 10-character date-only form gets the local-midnight treatment.
    const date =
      iso.length === 10
        ? new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
        : new Date(iso);

    // LOCALE_ID is bootstrap-time static and cannot follow a runtime language switch, so dates go
    // through toLocale() — same as the admin pages.
    return date.toLocaleDateString(toLocale(this.languageService.lang()), {
      dateStyle: 'medium',
    });
  }

  // `doneKeys` are the run's keys (plan 378, 4.3): the bare 7TV id of an id row (spec #200, E18),
  // `${sevenTvEmoteId}#${cardKey}` of an entry row — so rows are matched by `sevenTvEmoteId` and the
  // card key, never by the Guid a row may not have. A 7TV id never contains `#` (Crockford base32),
  // so a key with a `#` is an entry row's, and the id ends at its first `#`; a per-entry Klasse-3
  // card key carries further `#`s of its own, so an entry key is matched whole against each card's
  // own `entryRowKey`, never taken apart at a later `#`.
  //
  // Edits the rows on screen only when they are the run's own set of the run's own channel: the set
  // dropdown is locked for the length of the run (`deleteRunActive`), but a sync can still move the
  // active set, and the delete service outlives a channel switch. A run of another channel has
  // nothing to say about this one's rows; a run whose set is no longer the one on screen reloads
  // instead of subtracting another set's emotes and slots (the selection reconciles against it).
  protected onDeleted(doneKeys: string[]): void {
    const run = this.deleteService.lastRun();
    if (run?.channelName !== this.totalsChannel()) {
      return;
    }
    if (run.setId !== this.shownSetId() || this.isNonActiveView()) {
      this.refresh();
      return;
    }
    const deletedIds = new Set(doneKeys.filter((key) => !key.includes('#')));
    const deletedEntryKeys = new Set(doneKeys.filter((key) => key.includes('#')));
    // An entry row took exactly its own card's entry: that card goes, one slot frees, and the
    // card's name leaves the sibling hint of every card of the id that stays (`+n` is right at
    // once, spec 9.3). In the active view every card is a `/totals` row keyed by its `slotId`, so
    // the run's card key is the row's.
    const freedEntrySlots = new Set<string>();
    const removedSiblingNames = new Map<string, Set<string>>();
    for (const emote of this.emotes()) {
      const key = entryRowKey(emote.sevenTvEmoteId, emote.slotKey);
      if (emote.membership === 'live' && deletedEntryKeys.has(key) && !freedEntrySlots.has(key)) {
        freedEntrySlots.add(key);
        const names = removedSiblingNames.get(emote.sevenTvEmoteId) ?? new Set<string>();
        removedSiblingNames.set(emote.sevenTvEmoteId, names.add(emote.emoteName));
      }
    }
    // An id row frees one slot per entry, not one (spec 7.2, AK 72) — a #74 duplicate took two
    // with its one `REMOVE`. In the active view a cell's own `slotCount` is always 1 (one name per
    // id, E20), so the run's row is asked first: the panel read the set's live entries before the
    // run (`readLiveAliasesFromSet`) and recorded every alias the `REMOVE` took. Summed over
    // the rows on screen before they are dropped.
    //
    // Per 7TV id, not per card (plan 377, 2.6, A8): an id row that met two slot cards of its id —
    // a run that removes per id, such as a tag removal — took two entries that its one row already
    // counts with its two aliases; taking the larger of the two numbers per card would free four.
    // With one card per id (emote mode) this is the sum it always was.
    const runAliasCounts = new Map(
      run.result.items
        .filter((item) => item.entry === undefined)
        .map((item) => [item.sevenTvEmoteId, item.aliases?.length ?? 0]),
    );
    const cardSlotsById = new Map<string, number>();
    for (const emote of this.emotes()) {
      if (emote.membership === 'live' && deletedIds.has(emote.sevenTvEmoteId)) {
        cardSlotsById.set(
          emote.sevenTvEmoteId,
          (cardSlotsById.get(emote.sevenTvEmoteId) ?? 0) + emote.slotCount,
        );
      }
    }
    const freedSlots = [...cardSlotsById].reduce(
      (sum, [sevenTvEmoteId, cardSlots]) =>
        sum + Math.max(cardSlots, runAliasCounts.get(sevenTvEmoteId) ?? 0),
      freedEntrySlots.size,
    );
    // Only the rows the run deleted leave the selection (#453): skipped, failed and cancelled rows
    // stay marked so the user can start the delete again, and so does whatever was marked meanwhile.
    // Before the cards are dropped below, so the keys still resolve and `selectedItems` is never
    // ahead of the list.
    this.deselectRunRows(run.result, doneKeys);
    this.totalsRows.update((items) =>
      items
        .filter(
          (item) =>
            !deletedIds.has(item.sevenTvEmoteId) &&
            !freedEntrySlots.has(
              entryRowKey(item.sevenTvEmoteId, item.slotId ?? item.sevenTvEmoteId),
            ),
        )
        .map((item) => {
          const removed = removedSiblingNames.get(item.sevenTvEmoteId);
          return removed
            ? {
                ...item,
                siblingNames: item.siblingNames.filter((name) => !removed.has(name)),
              }
            : item;
        }),
    );
    // Freed slots are shown right away rather than waiting for the channel.synced round trip the
    // bookkeeping call triggers — the emptied bar is the feedback the delete was run for. The
    // refetch that follows a moment later confirms or corrects it.
    this.setStatus.update((status) =>
      status
        ? { ...status, occupiedSlots: Math.max(status.occupiedSlots - freedSlots, 0) }
        : status,
    );
  }

  // Hands the dialog a LIVE view of the selection (#132), not a snapshot: this page keeps reloading
  // while the dialog is open (usageFlushed/channel.synced can prune a marked emote that was archived
  // from outside the tab), and a frozen array would keep offering ids the backend's all-or-nothing
  // check would reject on every retry. loadTotals still clears the whole selection outright on a
  // channel/date-range change — that path is unreachable while a modal dialog has focus, so it is
  // not a case the dialog itself needs to guard against.
  protected openCreateVoteSession(): void {
    // voteLocked: the dock's button is disabled whenever voteLocked() holds (switching, loading,
    // unavailable, truncated), not only mid-switch; this guards a click that outraces that (see
    // voteLocked).
    if (this.voteBallotSize() === 0 || this.voteLocked()) {
      return;
    }

    // A non-active view creates a set-session over the *shown* set (spec 6.9, K6) — the active
    // view still creates today's null-session over the active set (E4). shownSetId() is non-null
    // here: voteLocked() above already rejects a click while the view is mid-switch, which is the
    // only state where it can be null (see its own doc comment).
    const shownSetId = this.isNonActiveView() ? this.shownSetId() : null;

    const data: CreateVoteSessionDialogData = {
      channelName: this.channelName(),
      emoteIds: shownSetId !== null ? this.voteBallotSevenTvEmoteIds : this.voteBallotEmoteIds,
      ...(shownSetId !== null ? { setSession: { emoteSetId: shownSetId } } : {}),
      // Live, like the ballot: the dialog outlives the moment the button was enabled, and a set
      // switch started behind it must block the submit rather than create a session over the
      // active set while another set is chosen.
      lockReasonKey: this.voteLockReasonKey,
      // The dialog turns this into the session's "count usage from" prefill. Under "all time" with
      // imported days from() is the first imported day, i.e. before the tracking start — a ballot
      // started from it can reach into the imports, which the drilldown clips on its own.
      usageFromDate: this.from(),
    };
    openCreateVoteSessionDialog(this.dialog, data).closed.subscribe((created) => {
      if (created) {
        this.selection.clear();
        void this.router.navigate(['/channels', this.channelName(), 'vote-sessions', created.id]);
      }
    });
  }

  /** The tag select's `change` (spec 9.2): `''` is "Alle Tags". A new choice also retires a removal
   *  error that named the previous tag. */
  protected onTagFilterChange(value: string): void {
    const tagId = value === '' ? null : Number(value);
    this.tagRemovalErrorKey.set(null);
    this.usageFilter.setTag(tagId !== null && Number.isInteger(tagId) ? tagId : null);
  }

  /**
   * "Tag zuweisen" (spec 7.0): the dialog does the writing, tag by tag; the page acknowledges.
   * The tag list reloads on *every* close, result or not — a tag created inline and then abandoned
   * returns `undefined` but exists on the server. The selection stays as it is (step 4).
   *
   * A selection beyond the server's 2000-id cap is not chunked: the dialog shows the 400
   * (`emote_ids_invalid`) through `apiErrorTranslationKey` like any other failed assignment.
   */
  protected assignTags(): void {
    if (!this.tagAssignShown()) {
      return;
    }
    const channelName = this.channelName();
    // Distinct (plan 377, 2.5): a tag is per 7TV id (D3), two slot cards of one emote are one id.
    const sevenTvEmoteIds = selectedSevenTvIds(this.selection.selectedItems());
    const shown = this.shownSetId();
    // Only for a non-active set: the active-set body stays exactly as before.
    const emoteSetId = shown !== null && shown !== this.activeEmoteSetId() ? shown : undefined;
    openTagAssignDialog(this.dialog, { channelName, sevenTvEmoteIds, emoteSetId }).closed.subscribe(
      (result) => {
        this.tagsResource.reload();
        if (!result || channelName !== this.channelName()) {
          return;
        }
        if (this.usageFilter.tagId() !== null) {
          this.tagFilterEntriesResource.reload();
        }
        this.showTagFeedback(tagAssignedFeedback(result));
      },
    );
  }

  /**
   * "Aus ‚Tag' entfernen" (spec 7.0a): no confirmation — nothing leaves 7TV, the emotes stay in the
   * set. Sends only the marked emotes that are in the tag (`tagUnassignIds`). Afterwards the tag's
   * keys reload, so the removed emotes drop out of the filtered grid while staying marked.
   */
  protected removeFromTag(): void {
    const tag = this.selectedTag();
    const ids = this.tagUnassignIds();
    if (!this.tagUnassignShown() || tag === null || ids.length === 0 || this.tagRemovalPending()) {
      return;
    }
    const channelName = this.channelName();
    this.tagRemovalErrorKey.set(null);
    this.tagRemovalPending.set(true);
    this.tagService
      .removeEntries(channelName, tag.id, ids)
      .pipe(finalize(() => this.tagRemovalPending.set(false)))
      .subscribe({
        next: (result) => {
          if (channelName !== this.channelName()) {
            return;
          }
          this.tagsResource.reload();
          this.tagFilterEntriesResource.reload();
          this.showTagFeedback([
            {
              key: pluralKey(result.removedCount, 'tags.feedback.unassigned'),
              params: { count: result.removedCount, tag: tag.name },
            },
          ]);
        },
        error: (error: HttpErrorResponse) => {
          if (channelName === this.channelName()) {
            const key = apiErrorTranslationKey(error);
            this.tagRemovalErrorKey.set(key);
            // The tag is gone on the server: the list reload drops it from the select (and, via
            // the reconciliation effect, from the filter).
            if (key === TAG_NOT_FOUND_KEY) {
              this.tagsResource.reload();
            }
          }
        },
      });
  }

  // Opened from the inspector, not from the cell: the cell click belongs to the selection, and a
  // 64 px sprite has no room for a second control that would not be a mis-click waiting to happen.
  // The dialog loads the series on its own through the service cache, so nothing is fetched until
  // the user explicitly asks for the history.
  protected openDrilldown(emote: EmoteUsageTotal): void {
    // The drilldown gate (spec 7.2): the trigger is not rendered for such a row, and Enter/a coarse
    // tap land here too — both must be a no-op rather than a request for a Guid that does not exist.
    if (emote.emoteId === null || emote.totalUseCount === null) {
      return;
    }
    const data: EmoteDrilldownData = {
      channelName: this.channelName(),
      from: this.from(),
      to: this.to(),
      emoteId: emote.emoteId,
      // A slot card asks its slot's own series, an emote-mode row the emote's (plan 377, 2.9).
      slotId: emote.slotId ?? null,
      sevenTvEmoteId: emote.sevenTvEmoteId,
      // The set these numbers were counted under, frozen into the dialog (F4, AK 64) — the set of
      // the rows on screen, not a dropdown value that may already be moving.
      emoteSetId: this.shownSetId(),
      emoteName: emote.emoteName,
      imageUrl: emote.imageUrl,
      firstSeenAt: emote.firstSeenAt,
      previousWindowUseCount: emote.previousWindowUseCount ?? undefined,
      trackedSince: this.coverageStart(),
      importCoverage: this.importCoverage(),
      trackedSinceDate: this.trackedSinceDate(),
    };
    openEmoteDrilldownDialog(this.dialog, data);
  }

  /**
   * Exports the *visible* list (filtered + sorted, in atlas order) by default, or — chosen in the
   * dialog — the current selection: the same rows that drive mass-delete and vote-session
   * creation. Client-side serialization on purpose — the read model is already loaded, and a
   * download must never see more than the page does (A12).
   *
   * Sorted by purpose, not by format (#141): usage figures as CSV or JSON, or — when an active
   * 7TV set makes it fulfillable (E3) — the emote list to re-import elsewhere. An option that
   * fails on submit is exactly the trap E3 rules out, which is why the third row is a visibility
   * check rather than an always-shown option.
   *
   * Everything is captured *before* the dialog opens, for the same reason `openImportTarget`
   * captures early (see its docstring): this page keeps reloading while the dialog is open
   * (`usageFlushed`, `channel.synced`), and the keyed selection deliberately survives that reload.
   * Reading `rows`/`filtered`/the scope only after close would let a later reload swap in
   * different rows under an unchanged-looking selection, silently pairing them with the
   * already-captured `emoteSetId` — invisible, because a surviving selection looks exactly like an
   * unchanged one. Capturing up front also means the dialog's own `rowCount`/`selectionCount`
   * (read from this same capture) can no longer promise a count the download later disagrees with.
   *
   * `channelName`/`from`/`to` are captured from `totalsChannel`/`totalsRange`, not from
   * `channelName()`/`from()`/`to()`: `load()` sets `isLoading` without clearing `emotes()`, so an
   * in-flight reload (a range change, a channel switch, a live event) leaves `atlasOrder()` still
   * showing the previous query's rows while the route/range signals already report the next one.
   * Reading those live would label one moment's rows with another moment's query — see
   * `totalsChannel`'s and `totalsRange`'s declarations, which solve the same problem for the import
   * push already.
   *
   * `trendFor` stays a live callback, deliberately not captured — the trend column is derived from
   * live state at serialization time, same as before (E4).
   *
   * The two decisions this method used to make itself — which purposes are on offer, and what each
   * one serializes — now live in `shared/export/usage-export-purposes.ts` as pure functions with
   * their own spec (Regel 12). What is left here is capture, opening the dialog, and handing the
   * choice to that module.
   */
  protected openExport(): void {
    // Falls back to the live signals only in the state exportButtonDisabled() already rules out:
    // before the very first totals response both atlasOrder() and the selection are empty, since
    // selectedItems() resolves against emotes(), which starts as []. totalsChannel()/totalsRange()
    // are still null in that state, and there are no rows to mislabel anyway.
    const range = this.totalsRange();
    const captured: CapturedExportScope = {
      channelName: this.totalsChannel() ?? this.channelName(),
      // The set the rows on screen belong to (spec 7.3). `importScopeCurrent` below — which gates
      // the one purpose that reads this — also requires it to be the selected set.
      emoteSetId: this.shownSetId(),
      emoteSetName: this.shownSetSummary()?.name ?? null,
      from: range?.from ?? this.from(),
      to: range?.to ?? this.to(),
      filtered: this.usageFilter.isAnyActive(),
      selection: this.selection.selectedItems(),
      visible: this.atlasOrder(),
    };

    // E3: the emote-list purpose is only offered when there is a set to source it from and the
    // capture still matches the channel that set belongs to — see `usageExportPurposeOptions`.
    const emoteListOfferable = captured.emoteSetId !== null && this.importScopeCurrent();
    const options = usageExportPurposeOptions(emoteListOfferable);

    const data: ExportDialogData<ExportPurposeId> = {
      rowCount: captured.visible.length,
      filtered: captured.filtered,
      selectionCount: captured.selection.length,
      // Whoever can open this page sees every usage figure — nothing to explain away here.
      noticeKeys: [],
      optionsLegendKey: 'export.purposeLabel',
      options,
    };
    openExportDialog(this.dialog, data).closed.subscribe((choice) => {
      if (!choice) {
        return;
      }
      const rows = choice.scope === 'selection' ? captured.selection : captured.visible;
      const download = buildUsageExportPurposeDownload(choice.optionId, {
        channelName: captured.channelName,
        emoteSetId: captured.emoteSetId,
        emoteSetName: captured.emoteSetName,
        from: captured.from,
        to: captured.to,
        // The filter describes the VISIBLE list, not the content of a selection (Konzept "Auswahl
        // überlebt Suche und Filter" 2.6): a selection built across several searches can hold rows
        // the current filter would hide, so `filtered` would be actively misleading about what the
        // "selection" scope's rows actually are. Only the "visible" scope inherits the filter state.
        filtered: choice.scope === 'selection' ? false : captured.filtered,
        rows,
        scope: choice.scope,
        trendFor: (row) => this.trendFor(row),
      });
      if (download === null) {
        // Unreachable: the emote-list option is only offered when the capture carried a set id
        // (E3) — see `buildUsageExportPurposeDownload`'s own docstring for why this stays a
        // narrowed no-op rather than an assertion.
        return;
      }
      downloadFile(download.filename, download.content, download.mimeType);
    });
  }

  /**
   * The push entry point (#72, K3): pick a scope and a destination, then either save the rows as a
   * file or hand them to the confirm-and-run flow. `selectionCount` gates the scope radiogroup the
   * same way `openExport` does — unless `forcedScope` is given, in which case the dialog skips the
   * radiogroup entirely and closes with exactly that scope (design doc §8.7). The dock's copy
   * shortcut is the one caller that passes `'selection'`; the header button passes nothing, keeping
   * today's behaviour. Both calls go through this one method rather than each freezing their own
   * scope, so the capture discipline below cannot drift between the two entry points.
   *
   * Everything the continuation needs is read *here*, before the dialog opens, and never again
   * afterwards. Unlike the export dialog, this page keeps updating while the picker is open: a
   * `usageFlushed` or `channel.synced` event reloads the grid, and the keyed selection deliberately
   * survives that reload. Reading the rows after the close would therefore let the dialog count one
   * set of emotes while the run copies another — silently, because a surviving selection looks
   * exactly like an unchanged one. The same read pairs the already-captured `emoteSetId` (and
   * channel name) with rows that may no longer belong to it.
   */
  protected openImportTarget(forcedScope?: ExportScope): void {
    // The selected set — the one the rows below were loaded for (importScopeCurrent checks exactly
    // that), so the picker disables the right set as "the source" (spec 7.3, 8.6).
    const emoteSetId = this.selectedEmoteSetId();
    if (
      emoteSetId === null ||
      !this.importScopeCurrent() ||
      this.arbiter.startLocked() ||
      this.actionSetViewLockReasonKey() !== null
    ) {
      // The header button is gated on all three, so this only guards against a click that
      // outraces a channel switch or the arbiter's lock (`startLocked`: a run running or settling,
      // or a confirmed start of any run still being checked before its start, #280) — silently, since
      // nothing has been confirmed yet (Festlegung Nr. 8). The scope check is what keeps a
      // mid-switch capture from pairing the new channel's name with the previous one's set id and
      // rows — see importScopeIsCurrent.
      return;
    }

    const members = this.liveMembers();
    const captured: CapturedImportScope = {
      channelName: this.channelName(),
      emoteSetId,
      selection: this.importableSelection(),
      visible: this.importableVisible(),
      // From the member list the rows above were built from, in the same synchronous read (#457).
      sourceOmittedCount:
        members && this.liveMembersReadState() === 'gap' ? previewOmittedCount(members) : null,
    };
    if (
      (forcedScope === 'selection' && captured.selection.length === 0) ||
      (captured.selection.length === 0 && captured.visible.length === 0)
    ) {
      // The dock shortcut's own template disables the button on an empty selection
      // (importShortcutLocked/importShortcutDisabled) — this only guards a click that outraces
      // that, the same role the emoteSetId/importScopeCurrent check above plays for the header.
      return;
    }

    const data = {
      currentChannelName: captured.channelName,
      visibleCount: captured.visible.length,
      selectionCount: captured.selection.length,
      forcedScope,
      // The picker (spec 8.6) disables only this one set wherever it turns up in the offer list —
      // never the whole current channel. See CapturedImportScope above.
      sourceEmoteSetId: captured.emoteSetId,
    };
    openImportTargetDialog(this.dialog, data).closed.subscribe((choice) => {
      if (!choice) {
        return;
      }
      this.startImportFromChoice(captured, choice);
    });
  }

  // The delete run finished on 7TV, but the backend could not confirm it — refetch instead of
  // filtering locally, so the list never claims a state the server does not share.
  protected onReloadRequested(): void {
    // Not clear() (#453): the delete's `done` rows were removed on 7TV even when the backend cannot
    // confirm it, so they leave the selection; everything else stays marked. A reload that follows a
    // restore finds the delete's result already consumed and only refreshes.
    const run = this.shownDeleteRun();
    if (run !== null) {
      this.deselectRunRows(run.result, run.result.doneKeys);
    }
    this.refresh();
  }

  /** Records that the user has moved on from the retry hint of the run shown now — see
   *  `retryHintDismissedFor`. */
  protected clearSelection(): void {
    this.dismissRetryHint();
    this.selection.clear();
  }

  /** The single writer of `bulkMarkAnnouncement`/`bulkMarkSnapshot` (see `markAll()`/`selectBand()`,
   *  the only two callers) — keeps the pair in lock-step so `dockMarkedCount` never reads one from
   *  before this gesture and the other from after it. Snapshotted *after* `selectMany()` has run,
   *  same reasoning as the comment at each call site: an additive gesture over an already-partially-
   *  marked band/view leaves a different total than the gesture's own item count. */
  private recordBulkMarkAnnouncement(): void {
    this.bulkMarkAnnouncement.set(this.selection.selectedItems().length);
    this.bulkMarkSnapshot.set(new Set(this.selection.selectedKeys()));
  }

  /** Whether the live selection still is exactly what the last bulk-mark gesture left behind — see
   *  `dockMarkedCount`'s comment for what this guards against. `false` before either `markAll()` or
   *  `selectBand()` has ever fired (`bulkMarkSnapshot` still `null`). Content equality, not identity
   *  or a revision counter: `selection.selectedKeys()` is a fresh array on every read, and a no-op
   *  `retainAmong()` call (a routine reload that prunes nothing) must not falsely count as the kind
   *  of change this exists to detect, or the row would flicker off on every silent refresh. */
  private matchesBulkMarkSnapshot(): boolean {
    const snapshot = this.bulkMarkSnapshot();
    if (snapshot === null) {
      return false;
    }
    const current = this.selection.selectedKeys();
    return current.length === snapshot.size && current.every((key) => snapshot.has(key));
  }

  /**
   * The set-view lock's reason (see `actionSetViewLockReasonKey`), read once per lock: with
   * `gapUnlocks`, a gap read of the member list (#457) locks nothing; without, it locks like every
   * other incomplete read.
   */
  private setViewLockReasonKey(gapUnlocks: boolean): string | null {
    // First, ahead of `viewSwitching`: without a readable status the page cannot tell which set is
    // active, so neither "the view is switching" nor anything about the member list is the real
    // reason. After a failed refresh the dock stays with the last known set, whether the URL
    // follows the active set or names one, and this is what it says. (After a failed *initial*
    // read with the URL following the active set, the selected set is `null` and the dock's
    // marking half is not rendered at all.)
    if (this.setStatusUnavailable()) {
      return 'usageStats.setView.lock.statusUnavailable';
    }
    if (this.viewSwitching()) {
      return 'usageStats.setView.lock.switching';
    }
    switch (this.liveMembersState()) {
      case 'none':
        return null;
      case 'unavailable':
        return 'usageStats.setView.lock.membersUnavailable';
      case 'ready': {
        const readState = this.liveMembersReadState();
        return readState === 'complete' || (gapUnlocks && readState === 'gap')
          ? null
          : 'usageStats.setView.lock.truncated';
      }
      case 'loading':
        return 'usageStats.setView.lock.switching';
      default:
        return null;
    }
  }

  /**
   * Moves DOM focus onto a cell that the virtual scroller may not have rendered yet.
   *
   * The straightforward `querySelector().focus()` covers every move inside the mounted range, which
   * is the common case; only a jump past the buffer (Home, End, an arrow at the edge) needs the
   * viewport scrolled first and the focus deferred until CDK has mounted the new range.
   */
  private focusCell(index: number): void {
    const find = () =>
      this.sheetRef().nativeElement.querySelector<HTMLElement>(`[data-atlas-index="${index}"]`);

    const rendered = find();
    if (rendered) {
      rendered.focus();
      return;
    }

    const rowIndex = atlasRowOfIndex(this.rows(), index);
    if (rowIndex < 0) {
      return;
    }
    this.viewport()?.scrollToIndex(rowIndex);
    requestAnimationFrame(() => find()?.focus());
  }

  /**
   * `openImportTarget`'s continuation once a target has been chosen. Works exclusively off the
   * scope captured before the dialog opened (see there) — the run started here reads the very
   * same rows the dialog counted, not whatever the grid holds by the time this fires.
   *
   * `choice.channelName === null` (an untracked target, spec 8.6) is no longer special-cased here
   * (T2.6): the picker itself already ran its own confirmation step before closing with such a
   * choice (`import-target-dialog.ts`), so by the time this method runs there is nothing left to
   * ask — the same `'chosen'` target below carries it straight through `startImportFlow` and
   * `toTargetSelection`'s `'untrackedSet'` branch (spec F5), which resolves the live list itself
   * rather than assuming a channel's *active* set the way the pre-K2 loader used to (F5).
   */
  private startImportFromChoice(captured: CapturedImportScope, choice: ImportTargetChoice): void {
    const rows = choice.scope === 'selection' ? captured.selection : captured.visible;
    const deduped = dedupeImportRows(rows);
    const source: ImportSource = {
      origin: { kind: 'channel', channelName: captured.channelName },
      rows: deduped.rows,
      duplicatesCollapsed: deduped.duplicatesCollapsed,
      // The channel grid only ever supplies rows that already passed server-side EmoteListItem
      // validation — nothing here can be invalid the way a parsed file's rows can be (R6).
      discardedRows: 0,
      // A gap source (#457): the entries 7TV does not list are not among the rows and are never
      // copied; the confirmation says so. Unset otherwise, like every other origin.
      ...(captured.sourceOmittedCount !== null
        ? { sourceOmittedCount: captured.sourceOmittedCount }
        : {}),
    };

    const deps: ImportFlowDeps = {
      dialog: this.dialog,
      emoteAdminService: this.emoteAdminService,
      emoteSetService: this.emoteSetService,
      httpClient: this.httpClient,
      tokenService: this.tokenService,
      importService: this.importService,
      arbiter: this.arbiter,
    };
    startImportFlow(deps, source, { kind: 'chosen', choice });
  }

  // Quiet counterpart to the set-status fetch in load(): no sync-poll, no skeleton. A failed refetch
  // locks, but keeps the last known set: the channel stays claimed, `activeEmoteSetId()` keeps the
  // id on hand, the dock and its mass-delete panel stay mounted, nothing is reloaded, and deleting
  // and voting lock with their own reason (`setStatusUnavailable`) until the next successful read.
  // That makes the older rule — "this runs unrequested, so it must never take the mass-delete panel
  // away over a transient error" — right again. The first O2 fix un-claimed the channel here instead:
  // with the URL following the active set that turned the selected set `null`, which unmounted the
  // panel in the middle of a delete run (the run went on in the service, and the remount could
  // report `deleted` twice) and raised the skeleton through the load effect. The lock alone keeps
  // the dock from deleting into a set that 7TV may already have swapped out, which is what the
  // un-claim was for.
  //
  // The channel is frozen at request time because a live event can fire this while the user has
  // already navigated to another channel within the same route (the import summary's "open target
  // channel" link, see importScopeIsCurrent) — a late answer for the old channel must not land
  // under the new one's name, neither as a success nor as a failure. A success is adopted like
  // load()'s own (`adoptSetStatus`): a channel that only just recovered from a failed status fetch
  // needs exactly that to finally claim it. No first-sync wait starts here — see adoptSetStatus.
  //
  // `reloadRowsAfter` (channel.synced only): once the status is in, reload the rows silently under
  // the selected set — unless the status itself moved the selected set (the load effect reloads
  // then) or flipped `viewKindStale` (the stale effect does). Either way exactly one request per
  // status. A stale flag that stays `true` (an earlier stale reload failed) reloads here: a retry.
  private refreshSetStatus(
    options: { reloadRowsAfter?: boolean; refreshSeriesAfter?: boolean } = {},
  ): void {
    const channelName = this.channelName();
    this.emoteAdminService
      .getSetStatus(channelName)
      .pipe(this.latestSetStatus, this.countStatusRead())
      .subscribe({
        next: (status) => {
          if (this.channelName() !== channelName) {
            return;
          }
          const before = untracked(() => ({
            selected: this.selectedEmoteSetId(),
            stale: this.viewKindStale(),
          }));
          this.adoptSetStatus(channelName, status);
          if (!options.reloadRowsAfter) {
            return;
          }
          untracked(() => {
            const selected = this.selectedEmoteSetId();
            // A moved set reloads everything through the load effect, series included.
            if (selected !== before.selected || this.awaitingEmoteSetId()) {
              return;
            }
            if (options.refreshSeriesAfter) {
              this.refreshSeriesQuietly();
            }
            if (this.viewKindStale() !== before.stale) {
              return;
            }
            this.loadTotals(channelName, this.from(), this.to(), selected);
          });
        },
        error: () => {
          if (this.channelName() !== channelName) {
            return;
          }
          // `setStatusFailedChannel` as in load(): when this refresh overtook the channel's initial
          // request, that one never answers, and without this mark "all time" (`rangeResolved`) and
          // the member-list gate (`setStatusOutcomeKnown`) would wait forever.
          this.setStatusFailedChannel.set(channelName);
          this.setStatusUnavailableFor.set(channelName);
          // Nothing was ever adopted for this channel (the overtaken initial request never
          // answered): the DTO on hand is the previous channel's, and `trackedSince` would carry its
          // start date into this channel's "all time". Once the channel has been claimed, the DTO is
          // its own last known status and stays.
          if (this.setStatusChannel() !== channelName) {
            this.setStatus.set(null);
          }
        },
      });
  }

  /**
   * One read for the two best-effort background paths — a sync-failure recheck tick and a
   * first-sync probe: `null` for a failed read (they swallow failures and lock nothing), no value at
   * all for one superseded by a newer status request (`latestSetStatus` sits before the catch).
   *
   * Skipped outright while a load()/`refreshSetStatus` read is in flight (`statusReadsInFlight`).
   * Taking a generation then would supersede that read: its failure would never lock, its success
   * never reload a sync's rows — and a failed background read would put nothing in their place
   * (Codex review, O2). Skipping rather than giving the background reads an ordering of their own:
   * the in-flight read answers the very same question, and only it knows how to apply a failure;
   * a separate ordering would let an older background success land over a newer failure's lock.
   * What a skip costs is one tick or one probe; the next one asks again. The flush probe is not a
   * background read in this sense — it is a `refreshSetStatus` like a sync's, locks on failure, and
   * its burst reloads the rows itself — so it keeps sharing the ordering.
   */
  private requestBackgroundSetStatus(channelName: string): Observable<EmoteSetStatus | null> {
    if (this.statusReadsInFlight > 0) {
      return EMPTY;
    }
    return this.emoteAdminService.getSetStatus(channelName).pipe(
      this.latestSetStatus,
      catchError(() => of(null)),
    );
  }

  /** Counts a load()/`refreshSetStatus` read in `statusReadsInFlight` from subscribe until it ends
   *  — answered, failed, or superseded (latestOnly completes a superseded read silently). */
  private countStatusRead(): MonoTypeOperatorFunction<EmoteSetStatus> {
    return (source) =>
      defer(() => {
        this.statusReadsInFlight++;
        return source.pipe(finalize(() => this.statusReadsInFlight--));
      });
  }

  /**
   * The one way a successful set-status read lands — load()'s own request, `refreshSetStatus`, the
   * sync-failure poll and the first-sync wait (`awaitSync`) all adopt through here: the DTO, the
   * claim on the channel, and the end of a lock a failed read left for it.
   */
  private adoptSetStatus(channelName: string, status: EmoteSetStatus): void {
    this.setStatus.set(status);
    this.setStatusChannel.set(channelName);
    this.setStatusUnavailableFor.update((failed) => (failed === channelName ? null : failed));
  }

  private load(
    channelName: string,
    from: string,
    to: string,
    rangeResolved: boolean,
    emoteSetId: string | null,
    awaitingEmoteSetId: boolean,
  ): void {
    // A drilldown series cached against the previous channel or range must not survive into this one.
    this.usageStatService.clearSeriesCache();
    this.loadStarts++;
    this.isLoading.set(true);
    this.errorMessage.set(null);
    // A selection-pruned notice (#94) names emotes from the *previous* channel/range's selection —
    // this method is the constructor effect's only entry point, so it runs on every channel switch
    // and every date-range change. A channel switch clears the selection outright in `loadTotals`
    // below (see its channel-switch branch), which would otherwise misattribute a standing
    // notice to whatever channel happens to be on screen when its timeout fires (#94 follow-up P3).
    // A date-range change or the refresh button does NOT clear since the Konzept "Auswahl überlebt
    // Suche und Filter" (überarbeitet 2026-09-19): a narrower or wider range is exactly how a user
    // checks whether a marked emote is still dead, and `loadTotals` reconciles against the new
    // payload instead — resetting the notice here first still matters, because that reconciliation
    // may leave nothing pruned (the old notice would otherwise linger for a range it no longer
    // describes) or produce its own fresh one.
    // The callers that must NOT lose a just-set notice — the live-reload subscription, the
    // sync-failure recheck poll and the stale-view reload — call `loadTotals` directly and never go
    // through this method, so they are unaffected.
    this.resetSelectionPrunedFeedback();

    // The set status is bound to the channel, not to the range: requestedSetStatusFor already names
    // the channel of the last status request (in flight, successful or failed), so a range-only
    // rerun of this effect (the "all time" correction below, or a manual from/to change) finds it
    // already equal to channelName and skips this whole block — only a channel switch, or an
    // explicit refresh() resetting the field, clears that equality. This is what turns the second
    // "all time" effect run from a duplicate active-set request into totals/series only, and it is
    // why the wait for a first sync is ended here and nowhere else: cancelling it on a range change
    // too would kill it one frame after it started, with no status request left on that second run
    // to start it again.
    if (this.requestedSetStatusFor !== channelName) {
      this.requestedSetStatusFor = channelName;
      this.setStatusFlushProbeGate.reset();
      this.stopAwaitingSync();
      this.emoteAdminService
        .getSetStatus(channelName)
        .pipe(this.latestSetStatus, this.countStatusRead())
        .subscribe({
          next: (status) => {
            // An answer for a channel the page has already left must not land under the current
            // one's name — it would re-claim `setStatusChannel` and close the current channel's
            // status gate for good (same guard as refreshSetStatus).
            if (this.channelName() !== channelName) {
              return;
            }
            this.adoptSetStatus(channelName, status);
            // An empty id means SevenTvSyncService has not written a set for this channel. Only worth
            // waiting on while there is no reason: with one, the answer is already final — no sync will
            // ever produce an id until the cause is fixed on 7TV, and channel.synced brings us back
            // (see the live subscription in the constructor) the moment it is.
            //
            // The wait starts here and nowhere else among the four paths that adopt a status: after
            // a `channel.synced` the sync it would wait for has just happened (refreshSetStatus), the
            // sync-failure poll only runs while a failure reason is known (and a reason ends the wait
            // anyway), and awaitSync is the wait itself.
            if (!status.activeEmoteSetId && !status.syncFailureReason) {
              this.awaitSync(channelName);
            }
          },
          // setStatusChannel is deliberately left as-is here — see its own comment. Marking only
          // setStatusFailedChannel keeps "all time" from waiting forever (the honest placeholder
          // fallback, unchanged) without also telling requestedSetStatusFor's guard above that this
          // channel is done asking: a later load() call — most importantly the refresh button, which
          // resets requestedSetStatusFor itself — must still be free to try again.
          error: () => {
            // Ignored for a channel the page has left: it would wipe the current channel's status.
            if (this.channelName() !== channelName) {
              return;
            }
            this.setStatus.set(null);
            this.setStatusFailedChannel.set(channelName);
            this.setStatusUnavailableFor.set(channelName);
            // Un-claims the channel (never claims it — see setStatusChannel's own comment): the
            // status on hand is gone, so nothing may still read as "this channel's set is known" —
            // importScopeCurrent() above all, which would otherwise keep the push and the import
            // doors open with no active set to reason about.
            if (this.setStatusChannel() === channelName) {
              this.setStatusChannel.set(null);
            }
          },
        });
    }

    // Under "all time" the range is still the placeholder span until the status above names the
    // tracking start. Asking now would aggregate a year of rows for a channel counted for days and
    // then discard the answer the moment the corrected range re-runs this effect. The subscription
    // above is what flips rangeResolved, so this always resumes.
    //
    // awaitingEmoteSetId is the same idea for the set dropdown (T4.2 decision #2): a URL carrying a
    // `emoteSetId` this page cannot yet confirm or reject must not fire one request for the active
    // set only to immediately refetch for the URL's real target the moment the set list answers —
    // selectedEmoteSetId() re-running is what resumes this once it does.
    if (!rangeResolved || awaitingEmoteSetId) {
      return;
    }

    this.loadTotals(channelName, from, to, emoteSetId);
    this.loadChannelSeries(channelName, from, to, emoteSetId);
  }

  // No error surface of its own: the sidecar simply carries no curve, and the page's numbers are
  // unaffected. Raising a banner here would report a failure of the secondary readout as a failure
  // of the page.
  private loadChannelSeries(
    channelName: string,
    from: string,
    to: string,
    emoteSetId: string | null,
  ): void {
    this.channelSeries.set(null);
    this.seriesFailed.set(false);
    // load() is the only caller: a fresh series may refetch for any drift again (plan 377, 2.11).
    this.seriesRefetchSignatures.clear();
    // This request is the fresh read; a refresh queued behind the superseded one has nothing to add.
    this.seriesRefreshQueued = false;
    const scope: SeriesScope = { channelName, emoteSetId, from, to };
    this.seriesInFlight = true;
    this.usageStatService
      .getChannelSeries(channelName, from, to, emoteSetId)
      .pipe(this.latestSeries)
      .subscribe({
        next: (series) => this.adoptSeries(series, scope),
        error: () => {
          this.seriesInFlight = false;
          this.seriesFailed.set(true);
          this.runQueuedSeriesRefresh();
        },
      });
  }

  /**
   * Re-reads the channel series after the data underneath it moved (`usage.flushed`), without the
   * reset `loadChannelSeries` does: the held series stays on screen until the answer replaces it,
   * so the sidecar does not flicker. Clearing the service cache is what makes both the series and
   * any drilldown opened afterwards ask the server again — the cache otherwise lives until the
   * channel, range or set changes. Any further "the numbers changed" trigger can call this too.
   */
  private refreshSeriesQuietly(): void {
    // Same hold-back as loadTotals: while the range is a placeholder (all time, status not in yet)
    // the load effect will ask once it resolves, and a request now would carry the wrong dates.
    if (!this.rangeResolved()) {
      return;
    }
    const scope: SeriesScope = {
      channelName: this.channelName(),
      emoteSetId: this.selectedEmoteSetId(),
      from: this.from(),
      to: this.to(),
    };
    // Always, even when the request below has to wait: a drilldown opened meanwhile must not be
    // served the pre-flush answer.
    this.usageStatService.clearSeriesCache();
    // A newer request would supersede the one out (`latestSeries`) and discard its answer, so under
    // flushes arriving faster than /series answers nothing would ever land. Wait for it instead and
    // ask once more afterwards.
    if (this.seriesInFlight) {
      this.seriesRefreshQueued = true;
      return;
    }
    this.seriesInFlight = true;
    this.usageStatService
      .getChannelSeries(scope.channelName, scope.from, scope.to, scope.emoteSetId)
      .pipe(this.latestSeries)
      .subscribe({
        next: (series) => {
          // A refresh that lands is a series load that worked, whatever the earlier one did.
          this.seriesFailed.set(false);
          this.adoptSeries(series, scope);
        },
        error: () => {
          this.seriesInFlight = false;
          // A held series stays; with none (the refresh superseded the initial load), "pending"
          // would otherwise last forever.
          if (this.channelSeries() === null) {
            this.seriesFailed.set(true);
          }
          this.runQueuedSeriesRefresh();
        },
      });
  }

  private adoptSeries(series: ChannelUsageSeries, scope: SeriesScope): void {
    this.seriesInFlight = false;
    this.channelSeries.set(series);
    this.seriesScope.set(scope);
    // Before the drift check: a queued refresh puts a request in flight, and the drift check then
    // waits for its answer, which supersedes this one anyway.
    this.runQueuedSeriesRefresh();
    this.refetchDriftedSeries();
  }

  private runQueuedSeriesRefresh(): void {
    if (this.seriesRefreshQueued) {
      this.seriesRefreshQueued = false;
      this.refreshSeriesQuietly();
    }
  }

  /**
   * The one refetch a drift between rows and series may cause (plan 377, 2.11) — an emote that
   * settled into slots after the series loaded, or a slot with uses the series has no entry for.
   * Runs whenever either side lands, and from its own timer.
   *
   * Bounded three ways: at most once per signature (scope plus the drifted ids and slots) until the
   * next `load()`; never while a series request is in flight, whose answer is checked instead; and
   * at least `SERIES_REFETCH_MIN_INTERVAL_MS` after the previous refetch — a drift arising inside
   * that spacing is checked again when it has passed. A drift that outlives its refetch (the two
   * answers still offset) keeps its rows loading until a new signature or `load()`. A failed
   * refetch leaves the held series in place and is not retried for the same signature.
   */
  private refetchDriftedSeries(): void {
    const drift = this.heldSeriesDrift();
    const scope = this.seriesScope();
    if (
      !drift ||
      !scope ||
      this.seriesInFlight ||
      (drift.mismatchedIds.length === 0 && drift.staleSlotIds.length === 0)
    ) {
      return;
    }
    const signature = [
      seriesScopeKey(scope),
      drift.mismatchedIds.join(','),
      drift.staleSlotIds.join(','),
    ].join('#');
    if (this.seriesRefetchSignatures.has(signature)) {
      return;
    }
    const wait =
      this.lastSeriesRefetchAt === null
        ? 0
        : this.lastSeriesRefetchAt + SERIES_REFETCH_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) {
      this.seriesRefetchTimer ??= setTimeout(() => {
        this.seriesRefetchTimer = null;
        this.refetchDriftedSeries();
      }, wait);
      return;
    }
    this.seriesRefetchSignatures.add(signature);
    this.lastSeriesRefetchAt = Date.now();
    this.seriesInFlight = true;
    this.usageStatService
      .getChannelSeries(scope.channelName, scope.from, scope.to, scope.emoteSetId, {
        refresh: true,
      })
      .pipe(this.latestSeries)
      .subscribe({
        next: (series) => this.adoptSeries(series, scope),
        error: () => {
          this.seriesInFlight = false;
          this.runQueuedSeriesRefresh();
        },
      });
  }

  /** Whether the held series cannot speak for this card's curve (`heldSeriesDrift`). */
  private isCurveDrifted(emote: EmoteUsageTotal): boolean {
    if (emote.totalUseCount === null) {
      return false;
    }
    const drifted = this.driftedSeriesKeys();
    return (
      drifted.ids.has(emote.sevenTvEmoteId) ||
      (emote.slotId !== null && drifted.slots.has(emote.slotId))
    );
  }

  // A transient inline status rather than a toast — there is no toast service (see
  // admin-channels-page's showResyncFeedback, the other
  // existing instance of this exact pattern). Placed at the emote-count line rather than the dock,
  // because the dock unmounts the moment the selection it is bound to reaches zero — precisely the
  // case where every selected emote turned out to be gone (#94).
  private showSelectionPrunedFeedback(count: number): void {
    this.resetSelectionPrunedFeedback();
    this.selectionPrunedFeedback.set({
      key: pluralKey(count, 'usageStats.selectionPruned'),
      count,
    });
    this.selectionPrunedFeedbackTimeout = setTimeout(
      () => this.selectionPrunedFeedback.set(null),
      SELECTION_PRUNED_FEEDBACK_MS,
    );
  }

  // Shared by load() (a channel/range switch invalidates a standing notice, #94 follow-up P3),
  // showSelectionPrunedFeedback() itself (a second prune must not leave the first one's timer
  // racing the new one to clear the signal) and the constructor's destroyRef.onDestroy hook.
  private resetSelectionPrunedFeedback(): void {
    this.selectionPrunedFeedback.set(null);
    if (this.selectionPrunedFeedbackTimeout !== null) {
      clearTimeout(this.selectionPrunedFeedbackTimeout);
      this.selectionPrunedFeedbackTimeout = null;
    }
  }

  // Same §4.5 pattern as showSelectionPrunedFeedback, own signal and own timer (see tagFeedback).
  private showTagFeedback(sentences: readonly CaptionSentence[]): void {
    this.resetTagFeedback();
    this.tagFeedback.set(sentences);
    this.tagFeedbackTimeout = setTimeout(() => {
      this.tagFeedback.set(null);
      this.tagFeedbackTimeout = null;
    }, TAG_FEEDBACK_MS);
  }

  private resetTagFeedback(): void {
    this.tagFeedback.set(null);
    if (this.tagFeedbackTimeout !== null) {
      clearTimeout(this.tagFeedbackTimeout);
      this.tagFeedbackTimeout = null;
    }
  }

  /** Run keys → selection keys (`slotKey`): an entry key (`${id}#${cardKey}`) names the card whose
   *  `entryRowKey` equals it, a bare 7TV id every card of that id (an id row took every entry). One
   *  mapping for the done rows' deselection and the retry count, so the two cannot drift. */
  private selectionKeysOfRunKeys(runKeys: readonly string[]): string[] {
    const ids = new Set(runKeys.filter((key) => !key.includes('#')));
    const entryKeys = new Set(runKeys.filter((key) => key.includes('#')));
    return this.emotes()
      .filter(
        (emote) =>
          ids.has(emote.sevenTvEmoteId) ||
          entryKeys.has(entryRowKey(emote.sevenTvEmoteId, emote.slotKey)),
      )
      .map((emote) => emote.slotKey);
  }

  /** Unmarks the rows `doneKeys` name, once per run `result` (#453). */
  private deselectRunRows(result: RunResult, doneKeys: readonly string[]): void {
    if (this.consumedDeleteResult === result) {
      return;
    }
    this.consumedDeleteResult = result;
    this.selection.deselectKeys(this.selectionKeysOfRunKeys(doneKeys));
  }

  private dismissRetryHint(): void {
    this.retryHintDismissedFor.set(untracked(() => this.deleteService.lastRun())?.result ?? null);
  }

  /**
   * #94's reconciliation of the selection against the rows now loaded. In a non-active set's view
   * the rows are only complete once the member list is there too (a marked live member without a
   * counted row has no `/totals` row to survive on), so while that list is still loading this only
   * records that a reconciliation is owed — the constructor's effect pays it once the list settles,
   * whichever way. A failed list reconciles against the DB rows alone: that is the view on screen.
   */
  private reconcileSelection(): void {
    if (this.liveMembersSettling()) {
      this.selectionReconcilePending.set(true);
      return;
    }
    this.selectionReconcilePending.set(false);
    const removedCount = this.selection.retainAmong(this.emotes());
    if (removedCount > 0) {
      this.showSelectionPrunedFeedback(removedCount);
    }
  }

  /**
   * addendum N2 (restore-per-set spec, AK 37): a restore, delete, import or undo run of our own
   * changes the members of its target set, but a non-active set's member list is read through the
   * Api's 60-s cache, which neither `channel.synced` nor a resync reach — the view would show the old
   * members until the cache expired. So when such a run settles and its result says the set may
   * have changed, and its target is not the active set, the page reloads the list loudly
   * (`refresh: true`) if the target is the chosen set, and otherwise marks it for its next load. The
   * trigger is the settle, not the report: the 7TV mutations are done by then, and waiting for the
   * report would never reload after a failed one. Set ids are globally unique, so no channel
   * comparison is needed. A run that had already settled before this page mounted is not replayed.
   *
   * A settle is recognised by its settled `result` object, not by the run record around it: since
   * #256 a run's report states live on its record, so every report answer replaces the record while
   * the result stays the same object — and must not reload the list once per answer.
   */
  private watchOwnRunSettles(): void {
    this.watchRunSettle(
      () => this.restoreService.run(),
      (run) => (run.result === null ? null : { setId: run.targetSetId, result: run.result }),
    );
    this.watchRunSettle(
      () => this.deleteService.lastRun(),
      (run) => ({ setId: run.setId, result: run.result }),
    );
    // watchRunSettle reloads on mayHaveChangedTheSet — import can change the set on 7TV without a
    // done row.
    this.watchRunSettle(
      () => this.importService.run(),
      (run) =>
        run.settlement !== 'settled' || run.result === null
          ? null
          : { setId: run.targetSetId, result: run.result },
    );
    // The undo (#254) as the import: its `result` exists before its re-read settles it. A `partial`
    // row is `done` in `doneKeys`, so a run that only partly restored an entry still reloads.
    this.watchRunSettle(
      () => this.undoService.run(),
      (run) =>
        run.settlement !== 'settled' || run.result === null
          ? null
          : { setId: run.targetSetId, result: run.result },
    );
    // A mark belongs to the channel it was left on; a channel switch drops it.
    effect(() => {
      this.channelName();
      this.liveMembersRefreshFor = null;
    });
  }

  private watchRunSettle<T extends object>(
    source: () => T | null,
    settledTarget: (run: T) => { setId: string; result: RunResult } | null,
  ): void {
    const settledOf = (run: T | null) => (run === null ? null : settledTarget(run));
    let seen = untracked(() => settledOf(source()))?.result ?? null;
    effect(() => {
      const settled = settledOf(source());
      const result = settled?.result ?? null;
      if (result === seen) {
        return;
      }
      seen = result;
      if (settled !== null && mayHaveChangedTheSet(settled.result)) {
        untracked(() => this.onOwnRunSettled(settled.setId));
      }
    });
  }

  private onOwnRunSettled(targetSetId: string): void {
    if (targetSetId === this.activeEmoteSetId()) {
      // The active set's rows follow `channel.synced` (spec 5.4).
      return;
    }
    if (targetSetId === this.selectedEmoteSetId()) {
      this.reloadLiveMembers();
      return;
    }
    this.liveMembersRefreshFor = { channelName: this.channelName(), emoteSetId: targetSetId };
  }

  /**
   * A loud reload of the member list (spec 8.3: `channel.synced`, the refresh button) — asks the Api
   * to bypass its cache for exactly this request (`liveMembersRefreshFor`). A no-op while the active
   * set is selected (no list is ever fetched there) or while a load is already in flight.
   *
   * `reload()` also refuses in the gap between an earlier successful `reload()` and its loader actually
   * running `stream`, so a refused call puts back the mark it found instead of clearing it (#293): an
   * earlier call's still-unread mark survives, a mark `onOwnRunSettled` left for another set keeps its
   * meaning, and once the in-flight load has consumed its flag nothing is left marked.
   */
  private reloadLiveMembers(): void {
    const emoteSetId = this.selectedEmoteSetId();
    if (emoteSetId === null || emoteSetId === this.activeEmoteSetId()) {
      return;
    }
    const markedBefore = this.liveMembersRefreshFor;
    this.liveMembersRefreshFor = { channelName: this.channelName(), emoteSetId };
    if (!this.liveMembersResource.reload()) {
      this.liveMembersRefreshFor = markedBefore;
    }
  }

  // Ends the wait for the first sync, the in-flight probe included, and takes the banner down with
  // it. Called both when something else has answered the question (a `channel.synced` event) and
  // when the question no longer applies (a channel switch).
  private stopAwaitingSync(): void {
    this.syncPoll?.unsubscribe();
    this.syncPoll = undefined;
    this.isAwaitingSync.set(false);
  }

  // Waits for the worker's 7TV sync to fill in the set id, then loads the totals once more.
  // Deliberately bounded: a channel with no 7TV emote set at all never gets an id, so this has to
  // give up eventually — at which point the ordinary "no active emotes" state is the honest answer.
  private awaitSync(channelName: string): void {
    this.isAwaitingSync.set(true);
    // Separate timers at fixed offsets from now rather than one interval: the gaps are deliberately
    // uneven (see SYNC_PROBE_DELAYS_MS), and merge keeps each offset measured from the same start.
    this.syncPoll = merge(...SYNC_PROBE_DELAYS_MS.map((delay) => timer(delay)))
      .pipe(
        // catchError sits on the inner request, not on the outer pipe: out here it would replace the
        // whole probe stream on the first hiccup and end the wait. Inside, one failed probe just
        // counts as "still empty" and the next probe tries again.
        // A probe overtaken by a newer status request, or skipped for one already in flight (see
        // requestBackgroundSetStatus), ends without a value rather than as "empty".
        switchMap(() => this.requestBackgroundSetStatus(channelName)),
        // Completes on the first status that settles the question — a set id (the sync landed) or a
        // reason (it cannot land). Probing on against a known reason would spend the rest of the
        // window arriving at an answer the first probe already had.
        first((status) => !!status?.activeEmoteSetId || !!status?.syncFailureReason, null),
      )
      .subscribe((status) => {
        this.isAwaitingSync.set(false);
        if (!status || this.channelName() !== channelName) {
          return;
        }

        // Adopted even without a set id: the reason is the whole payload in that case, and the
        // empty state below renders from it.
        this.adoptSetStatus(channelName, status);
        // Range read now rather than closed over when the wait started: a range change keeps the
        // wait alive (see load()), and a stale from/to would fetch the wrong window — the same
        // reasoning as in the failure-reason recheck. Not while a URL-carried set is unconfirmed.
        if (status.activeEmoteSetId && !this.awaitingEmoteSetId()) {
          this.loadTotals(channelName, this.from(), this.to(), this.selectedEmoteSetId());
        }
      });
  }

  /**
   * The one place `/totals` is asked — load() and every *pushed* reload (live reload, sync-failure
   * recheck, first-sync wait, the stale-view reload, a sync's rows after its status) alike.
   *
   * Whether the selection survives the answer is decided by the answer alone: retained (and
   * reconciled) when the rows on screen already belong to the same channel, cleared otherwise — see
   * the `previousTotalsChannel` comparison below, and Konzept "Auswahl überlebt Suche und Filter"
   * (überarbeitet 2026-09-19) Abschnitt 2.3 for why it needs to exist at all. There used to be a
   * `preserveSelection` option that made a pushed reload retain unconditionally; after a channel
   * switch that carried the previous channel's marks into the new one whenever a pushed reload
   * landed first (a 7TV id both channels share survived the reconciliation — a wrong delete
   * candidate), so it is gone (O2 review, second round).
   *
   * A pushed load is also silent, but that needs no flag: this method never raises the skeleton —
   * only load() does — and the answer that wins takes it down whoever asked (`endLoadingFor`). The
   * `silent` option that used to say so only guarded the lowering, which is what left the skeleton
   * up when a silent reload overtook a loud one (O2 review fix).
   *
   * Refuses while "all time" is still the placeholder span (`rangeResolved`): load() never asks then
   * anyway, and a pushed reload in that window — a flush between a channel switch and its status —
   * would fetch a year of rows under the wrong range and take load()'s skeleton down with them. One
   * guard here instead of one per pushed caller; the load effect asks once the range is corrected.
   */
  private loadTotals(
    channelName: string,
    from: string,
    to: string,
    emoteSetId: string | null,
  ): void {
    // Untracked — this runs inside the load effect, which reads `rangeResolved` itself already.
    if (!untracked(() => this.rangeResolved())) {
      return;
    }
    // The kind of view these rows are requested for, frozen now: a sync can move the active id
    // before they land, and `viewKindStale` has to notice exactly that. Untracked — this runs
    // inside the load effect, which must not start re-running on every active-id change.
    const activeAtRequest = untracked(() => this.activeEmoteSetId());
    const nonActive = emoteSetId !== null && emoteSetId !== activeAtRequest;
    // Which load() this request belongs to — see `loadStarts`.
    const loadAtRequest = this.loadStarts;
    this.usageStatService
      .getTotals(channelName, from, to, emoteSetId)
      .pipe(this.latestTotals)
      .subscribe({
        next: (emotes) => {
          // Read before totalsChannel is overwritten below: this is the last channel whose totals
          // actually landed, which is exactly what tells a same-channel reload (date-range change,
          // refresh button, any pushed reload — retain) apart from a genuine channel switch (clear),
          // whoever asked. `null` on the very first load for this component instance always takes
          // the channel-switch branch, which is correct: there is nothing to retain yet.
          const previousTotalsChannel = this.totalsChannel();
          this.totalsRows.set(emotes);
          this.totalsSetId.set(emoteSetId ?? activeAtRequest);
          this.totalsNonActive.set(nonActive);
          // Written next to the rows themselves, never before: until this line runs, the grid still
          // shows the previous channel's emotes (see totalsChannel's declaration).
          this.totalsChannel.set(channelName);
          this.totalsRange.set({ from, to });
          this.totalsScope.set({ channelName, emoteSetId, from, to });
          // The rows on screen are now the answer to the latest request — an error left by an
          // earlier one (a failed set switch that a later reload recovered from) no longer describes
          // them, and would otherwise keep `setSwitchFailed` and the banner up over good rows.
          this.errorMessage.set(null);
          if (previousTotalsChannel === channelName) {
            // Reconciles against the freshly loaded, UNFILTERED view — not atlasOrder()/
            // retainVisible(), which read the filtered view and would wrongly drop a row that
            // merely fell outside the current min/max-usage or name filter this reload changed the
            // numbers under (#94). Against the merged view (`emotes()`), not the bare payload: in a
            // non-active set's view a marked live member without a counted row exists only there
            // (spec #200, 7.1) — see reconcileSelection for the one case that has to wait.
            //
            // This is what makes a date-range change and the refresh button reconcile too, not
            // just a pushed reload: both are a different SIGHT
            // of the same channel, not a different context, and changing the range is precisely how
            // a mod checks whether a marked-dead emote is still dead under a wider or narrower
            // window (live-test finding, 2026-09-19 — the Konzept originally kept these on `clear()`
            // and was corrected after this feedback). An emote the narrower range does not return is
            // pruned here like any other data-driven removal, with the existing #94 notice. A set
            // switch in the dropdown is the same kind of change — a different sight of the same
            // channel — and lands here too (AK 51).
            this.reconcileSelection();
          } else {
            // A genuine channel switch: different emotes, different grounding set entirely — nothing
            // in the old selection can even resolve against the new payload in a meaningful sense
            // (see the Konzept, same section: an id collision across channels is coincidence, not
            // continuity), so it is not a pruning case but a hard reset.
            this.selectionReconcilePending.set(false);
            this.selection.clear();
          }
          this.endLoadingFor(loadAtRequest);
          this.refetchDriftedSeries();
        },
        // 401 is not handled here — apiAuthInterceptor resets the session and redirects for every
        // /api/ call in the app.
        //
        // The endpoint's own error codes beat the blanket "could not load" this used to show: a
        // hand-typed custom range wider than the API's 366-day guard came back as range_too_large and
        // was rendered as a generic failure, which reads as "the server is broken" rather than "your
        // range is too wide". The generic key stays as the fallback for a body-less failure.
        error: (error: unknown) => {
          this.errorMessage.set(
            error instanceof HttpErrorResponse
              ? apiErrorTranslationKey(error)
              : 'usageStats.errors.loadFailed',
          );
          this.endLoadingFor(loadAtRequest);
        },
      });
  }

  /**
   * Takes the skeleton down for the answer that won `latestTotals`, whichever caller asked. Before,
   * only an answer to a loud request lowered it, so a silent reload (`usage.flushed`) that overtook
   * a loud one left it up for good, the refresh button disabled with it (`viewLoading`). An answer to a request older than the current load() leaves it standing:
   * that load() is still to answer, or still waiting to ask (`rangeResolved`, `awaitingEmoteSetId`).
   */
  private endLoadingFor(loadAtRequest: number): void {
    if (loadAtRequest === this.loadStarts) {
      this.isLoading.set(false);
    }
  }
}
