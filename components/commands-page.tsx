// Commands: a read-only audit log of the shell commands agents ran, across
// every thread of every project, as one flat table newest first, with the
// thread and the project as columns, and the selected command's output in a
// drawer below it, like Services (ADR 202612110819, 202612111134). The server
// entry keeps the index; the page syncs it over plugin RPC while the view
// shows. Nothing here runs, re-runs or stops a command (CMD-14), masks
// anything (CMD-21), or lives in the URL.
import { UrlLink, useRpc } from "@get-bb/plugin-sdk/app";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { CommandLine } from "@/components/command-line";
import { copy } from "@/components/copy";
import { DrawerGrip, useDrawerSize } from "@/components/drawer-grip";
import { LiveOutput, RunningTime } from "@/components/live-output";
import { LivePill } from "@/components/live-pill";
import { NotStarted } from "@/components/not-started";
import { OpenTerminalButton } from "@/components/open-terminal";
import { WrapToggle, wrapClass } from "@/components/output-text";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useLiveTerminals } from "@/hooks/useLiveTerminals";
import { type EndTint, TINT_CLASS, useArrivals, useEndTint } from "@/hooks/useMotion";
import { useNow } from "@/hooks/useNow";
import { useTableKeyboard } from "@/hooks/useTableKeyboard";
import { ROW_HEIGHT, useVirtualRows, type WindowPart } from "@/hooks/useVirtualRows";
import { useWidth } from "@/hooks/useWidth";
import { useWrapPreference } from "@/hooks/useWrapPreference";
import {
  COMMANDS_WINDOW_MS,
  type CommandOutput,
  type CommandRow,
  type CommandsContract,
  type CommandsProgress,
  type CommandThread,
} from "@/lib/commands-contract";
import type { CommandsStore } from "@/lib/commands-store";
import {
  commandColumns,
  commandPlace,
  commandsBody,
  EVERYWHERE,
  exitLabel,
  findWords,
  formatDuration,
  formatTime,
  fullTime,
  messageHref,
  type Narrowing,
  NOT_STARTED_REASONS,
  outputParts,
  PROJECT_COLUMN_MIN_PX,
  rowKey,
  threadTitle,
  timeSamples,
  type Where,
  type WhereProject,
  whereLabel,
  whereProjects,
} from "@/lib/commands-view";
import { message } from "@/lib/errors";
import { formatRunning, type LiveTerminal } from "@/lib/live-output";
import { cn, formatHomePathForDisplay } from "@/lib/utils";

/** CMD-17: the idle and busy sync intervals while the Commands view shows. */
export const COMMANDS_SYNC_MS = 1_000;
const COMMANDS_BUSY_SYNC_MS = 100;

type Rpc = ReturnType<typeof useRpc<CommandsContract>>;

const BAND_CLASS = "h-11 shrink-0 border-b border-foreground/8";
const SUBTLE = "text-[var(--subtle-foreground)]";
const DESTRUCTIVE_TEXT = "text-[var(--destructive-text)]";
const ICON_BUTTON_CLASS = cn(
  "size-7 shrink-0 rounded-md pointer-coarse:size-9 [&_[data-icon-root]]:size-3.5",
  SUBTLE,
);
const DRAWER_BUTTON_CLASS =
  "h-7 gap-1.5 border-foreground/12 px-2.5 text-[12.5px] font-normal pointer-coarse:h-9 [&_[data-icon-root]]:size-3.5";
const TOOLBAR_BUTTON_CLASS =
  "h-7 gap-1.5 px-2.5 text-[12.5px] font-normal pointer-coarse:h-9 [&_[data-icon-root]]:size-3.5";

/**
 * CMD-15, CMD-17: syncs while `active` (the view shows and the page is
 * visible), with a shorter interval while the server has work pending.
 */
export function useCommandsSync(rpc: Pick<Rpc, "call">, store: CommandsStore, active: boolean) {
  const { since } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new window (Load older) syncs at once.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = async () => {
      let delay = COMMANDS_SYNC_MS;
      try {
        const answer = await rpcRef.current.call("commands.sync", {
          since: store.since(Date.now() - COMMANDS_WINDOW_MS),
          cursor: store.getSnapshot().cursor,
        });
        if (cancelled) return;
        store.synced(answer);
        if (answer.more) delay = 0;
        else if (answer.busy) delay = COMMANDS_BUSY_SYNC_MS;
      } catch (cause) {
        if (cancelled) return;
        store.failed(message(cause));
      }
      timer = setTimeout(sync, delay);
    };
    timer = setTimeout(sync, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [store, active, since]);
}

type OutputState = CommandOutput | { outcome: "loading" };

/** CMD-13: the drawer's output, read once per command, and again once it completes. */
function useCommandOutput(rpc: Rpc, row: CommandRow | null): OutputState {
  const [state, setState] = useState<{ key: string; output: CommandOutput } | null>(null);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const threadId = row?.threadId;
  const itemId = row?.itemId;
  const key = row ? `${rowKey(row)}:${row.outcome.kind}` : null;
  useEffect(() => {
    if (key === null || threadId === undefined || itemId === undefined) return;
    let cancelled = false;
    rpcRef.current.call("commands.output", { threadId, itemId }).then(
      (output) => {
        if (!cancelled) setState({ key, output });
      },
      (cause) => {
        if (!cancelled) setState({ key, output: { outcome: "error", message: message(cause) } });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, threadId, itemId]);
  return state && state.key === key ? state.output : { outcome: "loading" };
}

/** CMD-4: the Time cell's padding and left border, in px, with room for tabular digits. */
const TIME_CELL_EXTRA = 34;
/** Until measured: "Dec 28, 10:28 PM", and with a year. */
const TIME_WIDTH = { thisYear: 148, withYear: 188 } as const;

/**
 * CMD-4: the Time column's width, from its widest label measured in the
 * cell's font, so a date and time is never cut, in any locale.
 */
function useTimeColumn(today: number, withYear: boolean) {
  const measure = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  const samples = useMemo(() => timeSamples(today, withYear), [today, withYear]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again when the labels change.
  useLayoutEffect(() => {
    const width = measure.current?.offsetWidth ?? 0;
    setMeasured(width > 0 ? Math.ceil(width) : null);
  }, [samples]);
  const width =
    measured === null ? TIME_WIDTH[withYear ? "withYear" : "thisYear"] : measured + TIME_CELL_EXTRA;
  const measurer = (
    <div
      ref={measure}
      aria-hidden="true"
      data-time-measure=""
      className="pointer-events-none invisible fixed left-0 top-0 flex h-0 w-max flex-col overflow-hidden whitespace-nowrap text-[13px] tabular-nums"
    >
      {samples.map((label, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat; the list is fixed.
        <span key={i}>{label}</span>
      ))}
    </div>
  );
  return { width, measurer };
}

/** The Commands view (CMD-1). Its selection and filters live here only. */
export function CommandsView({ store, visible }: { store: CommandsStore; visible: boolean }) {
  const rpc = useRpc<CommandsContract>();
  useCommandsSync(rpc, store, visible);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { rows, threads, progress } = snapshot;
  const now = useNow(30_000);
  // A row's time reads only the day (CMD-4), so rows re-render once a day, not every tick.
  const today = new Date(now).setHours(0, 0, 0, 0);
  const findRef = useRef<HTMLInputElement>(null);
  const [find, setFind] = useState("");
  const [where, setWhere] = useState<Where>(EVERYWHERE);
  const [failed, setFailed] = useState(false);
  const [running, setRunning] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    row: CommandRow;
    removal: string | undefined;
  } | null>(null);
  const { removals } = snapshot;
  // Stable while no thread is removed, so the memoised rows keep it.
  const setSelected = useCallback(
    (row: CommandRow | null) =>
      setSelection(row ? { row, removal: removals.get(row.threadId) } : null),
    [removals],
  );
  const removed = selection && selection.removal !== removals.get(selection.row.threadId);
  if (removed) setSelection(null);
  const selected = removed ? null : (selection?.row ?? null);

  // Rows keep their identity until the snapshot or a narrowing changes.
  const body = useMemo(() => {
    const narrowing: Narrowing = { where, failed, running, threadId, words: findWords(find) };
    return commandsBody(snapshot, narrowing, find);
  }, [snapshot, where, failed, running, threadId, find]);
  const shownRows = body.rows;
  // CMD-27: a narrowing the user changed that leaves the selected row out closes its drawer.
  const narrowingKey = JSON.stringify([where, failed, running, threadId, find]);
  const [narrowedBy, setNarrowedBy] = useState(narrowingKey);
  if (narrowedBy !== narrowingKey) {
    setNarrowedBy(narrowingKey);
    const key = selected ? rowKey(selected) : null;
    if (key !== null && !shownRows.some((row) => rowKey(row) === key)) setSelection(null);
  }
  // Newest first: the last row is the oldest.
  const oldest = shownRows.at(-1)?.createdAt ?? now;
  const timeColumn = useTimeColumn(
    today,
    oldest < new Date(new Date(now).getFullYear(), 0, 1).getTime(),
  );
  const keys = useMemo(() => shownRows.map(rowKey), [shownRows]);
  const projects = whereProjects(threads.values());
  const selectedKey = selected ? rowKey(selected) : null;
  // A row changes in place (CMD-7, CMD-9) and remains selected while a reset loads.
  const current = rows.find((row) => rowKey(row) === selectedKey) ?? selected;
  const output = useCommandOutput(rpc, current);
  const liveTerminals = useLiveTerminals(rows, visible);
  const virtual = useVirtualRows({ keys, selectedKey });
  const keyboard = useTableKeyboard({
    keys,
    openKey: selectedKey,
    onOpen: (key) => setSelected(shownRows[keys.indexOf(key)] ?? null),
    onClose: () => setSelected(null),
    findRef,
    active: visible,
    reveal: virtual.reveal,
  });
  // CMD-20: the tab stop stays in the DOM, so Tab and Esc reach it however far it scrolled.
  const parts = virtual.parts(keyboard.tabStop === undefined ? -1 : keys.indexOf(keyboard.tabStop));

  const retry = () => {
    rpc.call("commands.retry", null).catch((cause) => {
      toast.error(`Could not retry: ${message(cause)}`);
    });
  };
  // CMD-15: the 7 days before the window's start, so an empty week never stalls it.
  const { since, earliest } = snapshot;
  const loadOlder =
    since !== null && earliest !== null && since > earliest
      ? () => store.loadOlder(since - COMMANDS_WINDOW_MS)
      : null;

  return (
    <TooltipProvider delayDuration={300}>
      <section
        aria-label="Commands"
        {...keyboard.rootProps}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <header className={cn(BAND_CLASS, "flex items-center gap-1.5 pl-4 pr-3")}>
          <WhereMenu where={where} projects={projects} onChange={setWhere} />
          <FilterToggle label="Failed" on={failed} onToggle={() => setFailed((on) => !on)} />
          <FilterToggle label="Running" on={running} onToggle={() => setRunning((on) => !on)} />
          {threadId !== null ? (
            <ThreadChip thread={threads.get(threadId)} onRemove={() => setThreadId(null)} />
          ) : null}
          <StatusLine
            progress={progress}
            hasRows={rows.length > 0}
            pending={body.checking}
            onRetry={retry}
          />
          <label
            className={cn(
              "ml-3 flex h-7 w-[240px] min-w-0 shrink items-center gap-2 rounded-md bg-foreground/[0.04] px-2 focus-within:ring-1 focus-within:ring-ring",
              SUBTLE,
            )}
          >
            <Icon name="Search" className="size-3.5 shrink-0" aria-hidden="true" />
            <input
              ref={findRef}
              type="text"
              value={find}
              onChange={(event) => setFind(event.target.value)}
              placeholder="Find"
              aria-label="Find command"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-[var(--subtle-foreground)]"
            />
          </label>
        </header>
        {snapshot.failure || snapshot.error ? (
          <p
            role="alert"
            className="shrink-0 border-b border-foreground/8 px-4 py-1.5 text-[12px] text-destructive"
          >
            {snapshot.failure
              ? `Could not read commands: ${snapshot.failure}`
              : `Could not list threads: ${snapshot.error}. The commands are as last read.`}
          </p>
        ) : null}
        <div
          ref={virtual.ref}
          onScroll={virtual.onScroll}
          className="flex min-h-0 flex-1 flex-col overflow-auto [overflow-anchor:none]"
        >
          {shownRows.length > 0 ? (
            <CommandsTable
              rows={shownRows}
              liveTerminals={liveTerminals}
              parts={parts}
              timeWidth={timeColumn.width}
              threads={threads}
              selectedKey={current ? selectedKey : null}
              today={today}
              rowProps={keyboard.rowProps}
              onSelect={setSelected}
              onShowThread={setThreadId}
              loadOlder={loadOlder}
              loading={body.loading}
            />
          ) : (
            <EmptyBody message={body.message} loadOlder={body.offerOlder ? loadOlder : null} />
          )}
        </div>
        {current ? (
          <CommandDrawer
            row={current}
            live={liveTerminals.get(rowKey(current)) ?? null}
            visible={visible}
            thread={threads.get(current.threadId)}
            output={output}
            now={now}
            onClose={() => setSelected(null)}
          />
        ) : null}
        {timeColumn.measurer}
      </section>
    </TooltipProvider>
  );
}

function EmptyBody({
  message,
  loadOlder,
}: {
  message: string | null;
  loadOlder: (() => void) | null;
}) {
  if (message === null && !loadOlder) return null;
  return (
    <div className="flex flex-col items-start gap-2 px-5 pt-4">
      {message === null ? null : <p className="text-[12.5px] text-muted-foreground">{message}</p>}
      {loadOlder ? (
        <Button variant="ghost" size="sm" className={TOOLBAR_BUTTON_CLASS} onClick={loadOlder}>
          Load older
        </Button>
      ) : null}
    </div>
  );
}

/** The Where menu's item for a choice. */
function whereValue(where: Where): string {
  if (where.kind === "project") return `p:${where.projectId}`;
  if (where.kind === "environment") return `e:${where.environmentId}`;
  return "everywhere";
}

/** CMD-10: one menu: everywhere, or a project, then its environments. */
function WhereMenu({
  where,
  projects,
  onChange,
}: {
  where: Where;
  projects: readonly WhereProject[];
  onChange: (where: Where) => void;
}) {
  const value = whereValue(where);
  const choose = (next: string) => {
    if (next === "everywhere") return onChange(EVERYWHERE);
    const [kind, id = ""] = [next.slice(0, 1), next.slice(2)];
    const project =
      kind === "p"
        ? projects.find((p) => p.id === id)
        : projects.find((p) => p.environments.some((env) => env.id === id));
    if (!project) return;
    onChange(
      kind === "p"
        ? { kind: "project", projectId: project.id }
        : { kind: "environment", projectId: project.id, environmentId: id },
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={cn(TOOLBAR_BUTTON_CLASS, "max-w-[280px]")}>
          <span className={SUBTLE}>Where:</span>{" "}
          <span className="truncate">{whereLabel(where, projects)}</span>
          <Icon name="ChevronDown" className={SUBTLE} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[60vh] overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={choose}>
          <DropdownMenuRadioItem value="everywhere">Everywhere</DropdownMenuRadioItem>
          {projects.map((project) => (
            <div key={project.id}>
              <DropdownMenuSeparator />
              <DropdownMenuRadioItem value={`p:${project.id}`}>
                {project.name}
              </DropdownMenuRadioItem>
              {project.environments.map((env) => (
                <DropdownMenuRadioItem
                  key={env.id}
                  value={`e:${env.id}`}
                  className={cn("pl-12", SUBTLE)}
                >
                  {env.name}
                </DropdownMenuRadioItem>
              ))}
            </div>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** CMD-10: a filter chip, outlined while off, filled and checked while on. */
function FilterToggle({
  label,
  on,
  onToggle,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={on}
      data-filter-toggle=""
      className={cn(
        TOOLBAR_BUTTON_CLASS,
        "gap-1 rounded-full border",
        on
          ? "border-foreground/25 bg-state-active text-foreground"
          : "border-foreground/12 text-muted-foreground",
      )}
      onClick={onToggle}
    >
      {on ? <Icon name="Check" aria-hidden="true" /> : null}
      {label}
    </Button>
  );
}

/** CMD-11: the thread the rows are narrowed to, with × to remove it. */
function ThreadChip({
  thread,
  onRemove,
}: {
  thread: CommandThread | undefined;
  onRemove: () => void;
}) {
  const title = thread?.title ?? "This thread";
  return (
    <span
      data-thread-chip=""
      className="ml-1 inline-flex h-6 min-w-0 max-w-[240px] items-center gap-1 rounded-full bg-foreground/[0.06] pl-2.5 pr-0.5 text-[12px]"
    >
      <Icon name="MessageSquare" className={cn("size-3 shrink-0", SUBTLE)} aria-hidden="true" />
      <span className="truncate">{title}</span>
      <Button
        variant="ghost"
        size="icon"
        className={cn(ICON_BUTTON_CLASS, "size-5 rounded-full [&_[data-icon-root]]:size-3")}
        aria-label={`Show every thread, not only ${title}`}
        onClick={onRemove}
      >
        <Icon name="X" aria-hidden="true" />
      </Button>
    </span>
  );
}

/** CMD-19: how far reading has got, announced politely; Retry for threads that failed. */
function StatusLine({
  progress,
  hasRows,
  pending,
  onRetry,
}: {
  progress: CommandsProgress | null;
  hasRows: boolean;
  pending: boolean;
  onRetry: () => void;
}) {
  const reading = progress === null || progress.reading;
  const missed = progress?.failed.length ?? 0;
  const checking =
    (reading || pending) &&
    (reading && hasRows && progress !== null
      ? `Checking more threads… (${progress.read.toLocaleString()}/${progress.total.toLocaleString()})`
      : "Checking commands…");
  return (
    <p
      role="status"
      data-status-line=""
      className={cn("ml-auto flex min-w-0 items-center gap-2 text-[12px]", SUBTLE)}
    >
      {checking ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-current"
            aria-hidden="true"
          />
          <span className="truncate">{checking}</span>
        </span>
      ) : null}
      {missed > 0 ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="text-foreground/80">
            Couldn't check every thread ({missed.toLocaleString()} missed)
          </span>
          <Button variant="ghost" size="sm" className={TOOLBAR_BUTTON_CLASS} onClick={onRetry}>
            Retry
          </Button>
        </span>
      ) : null}
    </p>
  );
}

type RowProps = ReturnType<ReturnType<typeof useTableKeyboard>["rowProps"]>;

/** CMD-7: the Exit column, in px: wide for a pill, short for an exit code. */
const EXIT_PX = { wide: 132, short: 56 } as const;

/** CMD-4: the `⋯` column, in px. */
const MENU_COLUMN_PX = 44;

/** CMD-4: Time, Command, Thread, Project, Exit and `⋯`, newest first, no group headers. */
function CommandsTable({
  rows,
  liveTerminals,
  parts,
  timeWidth,
  threads,
  selectedKey,
  today,
  rowProps,
  onSelect,
  onShowThread,
  loadOlder,
  loading,
}: {
  rows: readonly CommandRow[];
  /** LIVE-12: the running routed rows' terminals, by row key. */
  liveTerminals: ReadonlyMap<string, LiveTerminal>;
  /** The rows in the DOM, with gaps for the rest (CMD-4: thousands of rows). */
  parts: readonly WindowPart[];
  /** CMD-4: wide enough for its widest date and time, in px. */
  timeWidth: number;
  threads: ReadonlyMap<string, CommandThread>;
  selectedKey: string | null;
  /** The start of today: a row's time reads only the day. */
  today: number;
  rowProps: (key: string) => RowProps;
  onSelect: (row: CommandRow) => void;
  onShowThread: (threadId: string) => void;
  loadOlder: (() => void) | null;
  loading: boolean;
}) {
  const head = cn("truncate px-[10px] pb-1.5 pt-3.5 text-left text-[12px] font-normal", SUBTLE);
  const arriving = useArrivals();
  // CMD-29: Project gives way when the table narrows.
  const tableRef = useRef<HTMLTableElement>(null);
  const width = useWidth(tableRef);
  const project = width === 0 || width >= PROJECT_COLUMN_MIN_PX;
  const columnCount = project ? 6 : 5;
  // CMD-7: only an exit code is short; LIVE-8's live pill and CMD-28's not started aren't.
  const wideExit = rows.some(
    (row) => row.outcome.kind !== "exit" || row.notStarted || liveTerminals.has(rowKey(row)),
  );
  const exitWidth = EXIT_PX[wideExit ? "wide" : "short"];
  // CMD-29: once the table is measured, every column but Command in px, so Command keeps its least.
  const sizes = width > 0 ? commandColumns(width, { time: timeWidth, exit: exitWidth }) : null;
  return (
    <table
      ref={tableRef}
      aria-label="Commands"
      aria-rowcount={rows.length + 1}
      className="w-full table-fixed border-collapse text-[13px]"
    >
      <colgroup>
        <col data-time-col="" style={{ width: sizes?.time ?? timeWidth }} />
        <col />
        <col className="w-[28%]" style={sizes ? { width: sizes.thread } : undefined} />
        {project ? (
          <col className="w-[16%]" style={sizes ? { width: sizes.project } : undefined} />
        ) : null}
        <col style={{ width: sizes?.exit ?? exitWidth }} />
        <col style={{ width: MENU_COLUMN_PX }} />
      </colgroup>
      <thead className="sticky top-0 z-[1] bg-background">
        <tr aria-rowindex={1}>
          <th scope="col" className={cn(head, "pl-5")}>
            Time
          </th>
          <th scope="col" className={head}>
            Command
          </th>
          <th scope="col" className={head}>
            Thread
          </th>
          {project ? (
            <th scope="col" className={head}>
              Project
            </th>
          ) : null}
          <th scope="col" className={head}>
            Exit
          </th>
          <th scope="col" className={head}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {parts.map((part) => {
          if (part.kind === "gap") {
            return (
              <tr key={part.key} data-gap="">
                <td
                  aria-hidden="true"
                  colSpan={columnCount}
                  className="p-0"
                  style={{ height: part.rows * ROW_HEIGHT }}
                />
              </tr>
            );
          }
          const row = rows[part.index] as CommandRow;
          const key = rowKey(row);
          return (
            <CommandTableRow
              key={key}
              row={row}
              settle={arriving(key, row.createdAt)}
              index={part.index}
              thread={threads.get(row.threadId)}
              selected={key === selectedKey}
              live={liveTerminals.has(key)}
              project={project}
              today={today}
              rowProps={rowProps(key)}
              onSelect={onSelect}
              onShowThread={onShowThread}
            />
          );
        })}
        {loadOlder ? (
          <tr data-load-older="">
            <td colSpan={columnCount} className="px-4 py-2">
              <Button
                variant="ghost"
                size="sm"
                className={TOOLBAR_BUTTON_CLASS}
                disabled={loading}
                onClick={loadOlder}
              >
                Load older
              </Button>
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}

/**
 * CMD-6: the thread's title, from the index, as bb's link to the request that
 * started the command's turn; bb routes it in the app. A click opens the thread there
 * and does not select the row.
 */
function ThreadLink({ row, thread }: { row: CommandRow; thread: CommandThread | undefined }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span data-thread-link="" className="block min-w-0 max-w-full truncate">
          <UrlLink
            href={messageHref(row, thread)}
            className="text-inherit no-underline hover:underline"
          >
            {threadTitle(thread, row.threadId)}
          </UrlLink>
        </span>
      </TooltipTrigger>
      {/* CMD-8: where it ran, whole. */}
      <TooltipContent align="start" className="max-w-[440px] break-all text-[12px]">
        {commandPlace(thread)}
      </TooltipContent>
    </Tooltip>
  );
}

/** Memoised: a sync re-renders only the rows it changed. */
const CommandTableRow = memo(function CommandTableRow({
  row,
  settle,
  index,
  thread,
  selected,
  live,
  project,
  today,
  rowProps,
  onSelect,
  onShowThread,
}: {
  row: CommandRow;
  /** LIVE-21: it arrived while the view shows. */
  settle: boolean;
  /** Its place among the rows shown, from 0. */
  index: number;
  thread: CommandThread | undefined;
  selected: boolean;
  /** LIVE-8, LIVE-12: it runs in a terminal bb knows. */
  live: boolean;
  /** CMD-29: the table is wide enough for the Project column. */
  project: boolean;
  /** The start of today: a row's time reads only the day. */
  today: number;
  rowProps: RowProps;
  onSelect: (row: CommandRow) => void;
  onShowThread: (threadId: string) => void;
}) {
  const cell = "h-[38px] overflow-hidden text-ellipsis whitespace-nowrap px-[10px] align-middle";
  return (
    <tr
      {...rowProps}
      aria-rowindex={index + 2}
      data-row-key={rowKey(row)}
      data-selected={selected ? "" : undefined}
      onClick={(event) => {
        // CMD-6: following the thread link does not select the row.
        if (event.target instanceof Element && event.target.closest("a")) return;
        onSelect(row);
      }}
      className={cn(
        "group/row cursor-default outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]",
        selected ? "bg-foreground/[0.07]" : "hover:bg-foreground/[0.035]",
        settle && "us-settle",
      )}
    >
      <td
        className={cn(
          cell,
          "border-l-2 pl-[18px] tabular-nums",
          SUBTLE,
          selected ? "border-l-foreground/60" : "border-l-transparent",
        )}
      >
        {/* CMD-4 */}
        <time dateTime={new Date(row.createdAt).toISOString()} title={fullTime(row.createdAt)}>
          {formatTime(row.createdAt, today)}
        </time>
      </td>
      <td className={cn(cell, "font-mono text-[12.5px]")}>
        {/* CMD-5: one line, whole on hover. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <span data-command="" className="block truncate">
              {row.command}
            </span>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            className="max-w-[560px] whitespace-pre-wrap break-all font-mono text-[11.5px] leading-[1.5]"
          >
            {row.command}
          </TooltipContent>
        </Tooltip>
      </td>
      <td className={cn(cell, "text-foreground/80")}>
        <ThreadLink row={row} thread={thread} />
      </td>
      {project ? (
        <td className={cn(cell, "text-foreground/80")}>{thread?.projectName ?? ""}</td>
      ) : null}
      {/* CMD-7; LIVE-8: live, with its running time; CMD-28: not started. */}
      <ExitCell row={row} live={live} className={cell} />
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks on the menu from selecting the row. */}
      <td className={cn(cell, "pr-3")} onClick={(event) => event.stopPropagation()}>
        <span className="flex items-center justify-end">
          <RowMenu row={row} onShowThread={onShowThread} />
        </span>
      </td>
    </tr>
  );
});

/** CMD-7, CMD-28, LIVE-8: the Exit cell: live, not started, or the recorded outcome. */
function ExitCell({ row, live, className }: { row: CommandRow; live: boolean; className: string }) {
  // LIVE-21: a live run that ended while shown swaps to its exit code, tinted.
  const tint = useEndTint(rowKey(row), live, endedBadly(row));
  if (live) return <LiveExitCell className={className} since={row.createdAt} />;
  if (row.notStarted) {
    return (
      <td aria-label={`Not started: ${NOT_STARTED_REASONS[row.notStarted]}`} className={className}>
        <NotStarted />
      </td>
    );
  }
  const exit = exitLabel(row.outcome);
  return (
    <td
      aria-label={exit.label}
      className={cn(
        className,
        exit.code ? "font-mono tabular-nums" : cn("text-[12px]", SUBTLE),
        exit.failed && DESTRUCTIVE_TEXT,
        tint && TINT_CLASS[tint],
      )}
    >
      {tint ? <span className="us-swap-in">{exit.text}</span> : exit.text}
    </td>
  );
}

/** LIVE-21: the end tint is red unless it exited 0. */
const endedBadly = (row: CommandRow) => !(row.outcome.kind === "exit" && row.outcome.code === 0);

/** LIVE-8: the Exit cell of a command running live: "live" and its running time, every second. */
function LiveExitCell({ className, since }: { className: string; since: number }) {
  const now = useNow(1000);
  const running = formatRunning(now - since);
  return (
    <td aria-label={`Live, running for ${running}`} className={className}>
      <LivePill>
        live <span className="font-mono text-[11px] tabular-nums">{running}</span>
      </LivePill>
    </td>
  );
}

/** CMD-14: copy the command or its folder, or Show only this thread (CMD-11). */
function RowMenu({
  row,
  onShowThread,
}: {
  row: CommandRow;
  onShowThread: (threadId: string) => void;
}) {
  const { folder } = row;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          tabIndex={-1}
          className={cn(ICON_BUTTON_CLASS, "[&_[data-icon-root]]:size-4")}
          aria-label={`More actions for ${row.command}`}
        >
          <Icon name="MoreHorizontal" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void copy(row.command, "the command")}>
          Copy command
        </DropdownMenuItem>
        {/* CMD-9: no Copy folder when the folder is unknown. */}
        {folder !== null ? (
          <DropdownMenuItem onSelect={() => void copy(folder, "the folder")}>
            Copy folder
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onShowThread(row.threadId)}>
          Show only this thread
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** CMD-13: the drawer's exit, as "exit 1", or the outcome's words. */
function drawerExit(row: CommandRow, tint: EndTint | null): ReactNode {
  if (row.notStarted) {
    return (
      <span data-exit="" className="shrink-0">
        <NotStarted className="font-semibold text-foreground" />
      </span>
    );
  }
  const exit = exitLabel(row.outcome);
  return (
    <span
      data-exit=""
      className={cn(
        "shrink-0 font-mono text-[14px] font-semibold tabular-nums",
        exit.failed && DESTRUCTIVE_TEXT,
        tint && ["us-swap-in", TINT_CLASS[tint]],
      )}
    >
      {exit.code ? `exit ${exit.text}` : exit.text}
    </span>
  );
}

/**
 * CMD-6, CMD-13: Open in thread follows the thread cell's link, rendered out
 * of sight, so bb routes it; nothing else opens the thread.
 */
function OpenInThread({ row, thread }: { row: CommandRow; thread: CommandThread | undefined }) {
  const link = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={link} hidden data-open-link="">
        <UrlLink href={messageHref(row, thread)} tabIndex={-1} />
      </span>
      <Button
        variant="outline"
        size="sm"
        className={DRAWER_BUTTON_CLASS}
        onClick={() => link.current?.querySelector("a")?.click()}
      >
        <Icon name="MessageSquare" aria-hidden="true" />
        Open in thread
      </Button>
    </>
  );
}

/**
 * CMD-13: the drawer along the bottom: exit, time and duration, `project ›
 * environment`, folder, Copy output, Open in thread and ×; the exact command
 * to read and copy; and the recorded output, with where bb cut it.
 */
function CommandDrawer({
  row,
  live,
  visible,
  thread,
  output,
  now,
  onClose,
}: {
  row: CommandRow;
  /** LIVE-8: the terminal it runs in, while it runs live. */
  live: LiveTerminal | null;
  visible: boolean;
  thread: CommandThread | undefined;
  output: OutputState;
  now: number;
  onClose: () => void;
}) {
  const recorded = output.outcome === "output" ? output : null;
  const [wrap, setWrap] = useWrapPreference();
  const size = useDrawerSize();
  const tint = useEndTint(rowKey(row), live !== null, endedBadly(row));
  const when = [
    formatTime(row.createdAt, now),
    ...(row.durationMs === null ? [] : [formatDuration(row.durationMs)]),
  ].join(", ");
  return (
    <section
      aria-label="Output"
      style={size.style}
      className={cn(
        "us-drawer-in flex shrink-0 flex-col border-t border-foreground/8 bg-background",
        size.className,
      )}
    >
      <DrawerGrip />
      <div
        data-drawer-header=""
        className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1 py-2 pl-5 pr-2.5"
      >
        {live ? (
          <LivePill className="shrink-0 text-[12.5px]">
            <span data-exit="">
              running · <RunningTime since={row.createdAt} />
            </span>
          </LivePill>
        ) : (
          drawerExit(row, tint)
        )}
        <span
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px]",
            SUBTLE,
          )}
        >
          <span data-when="" className="shrink-0 tabular-nums" title={fullTime(row.createdAt)}>
            {when}
          </span>
          {/* CMD-8: whole, wrapping rather than cut. */}
          <span data-place="" className="min-w-0 break-all">
            {commandPlace(thread)}
          </span>
          {/* CMD-9: left out when unknown. */}
          {row.folder !== null ? (
            <span data-folder="" title={row.folder} className="min-w-0 break-all font-mono">
              {formatHomePathForDisplay(row.folder)}
            </span>
          ) : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-3.5">
          <WrapToggle wrap={wrap} onChange={setWrap} className={ICON_BUTTON_CLASS} />
          {live ? (
            <>
              <OpenTerminalButton terminalId={live.id} className={DRAWER_BUTTON_CLASS} />
              <OpenInThread row={row} thread={thread} />
            </>
          ) : (
            <span className={cn("flex items-center gap-3.5", tint && "us-swap-in")}>
              <Button
                variant="outline"
                size="sm"
                className={DRAWER_BUTTON_CLASS}
                disabled={recorded === null}
                onClick={() => recorded && void copy(recorded.text, "the output")}
              >
                <Icon name="Copy" aria-hidden="true" />
                {row.truncated ? "Copy recorded output" : "Copy output"}
              </Button>
              <OpenInThread row={row} thread={thread} />
            </span>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={cn(ICON_BUTTON_CLASS, "[&_[data-icon-root]]:size-4")}
            aria-label="Close output"
            onClick={onClose}
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        </span>
      </div>
      {/* CMD-28: why Undershell didn't start it. */}
      {row.notStarted ? (
        <p className={cn("shrink-0 px-5 pb-2 text-[12.5px]", SUBTLE)}>
          Undershell didn't start it: {NOT_STARTED_REASONS[row.notStarted]}.
        </p>
      ) : null}
      {/* CMD-13: the exact command, on one line, to expand, read and copy. */}
      <CommandLine key={rowKey(row)} command={row.command} />
      {live ? (
        <LiveOutput terminalId={live.id} active={visible} wrap={wrap} />
      ) : (
        <OutputPanel output={output} wrap={wrap} />
      )}
    </section>
  );
}

/** What the output panel says when there is no text to show. */
function outputNote(output: OutputState): string | null {
  const notes: Record<string, string> = {
    loading: "Reading the output…",
    none: "No output recorded yet.",
    gone: "This command is no longer in the log.",
  };
  if (output.outcome === "error") return `Could not read the output: ${output.message}`;
  if (output.outcome === "output") return output.text === "" ? "No output recorded." : null;
  return notes[output.outcome] ?? null;
}

/** CMD-13: the recorded output, read-only; where bb cut it, the cut says so. */
function OutputPanel({ output, wrap }: { output: OutputState; wrap: boolean }) {
  const note = outputNote(output);
  if (note !== null || output.outcome !== "output") {
    return (
      <p
        role={output.outcome === "error" ? "alert" : undefined}
        className={cn(
          "px-5 py-3 text-[12.5px]",
          output.outcome === "error" ? "text-destructive" : SUBTLE,
        )}
      >
        {note}
      </p>
    );
  }
  const parts = outputParts(output);
  return (
    <pre
      data-output=""
      className={cn(
        "mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-lg bg-[var(--surface-recessed)] px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-foreground/[0.88] outline-none",
        wrapClass(wrap),
      )}
    >
      {parts === null ? (
        output.text
      ) : (
        <>
          {parts.head}
          <span
            role="note"
            data-cut=""
            className={cn(
              "my-1 block border-y border-dashed border-foreground/15 py-1 font-sans text-[12px]",
              SUBTLE,
            )}
          >
            bb cut the output here: {parts.left.toLocaleString()} characters not recorded.
          </span>
          {parts.tail}
        </>
      )}
    </pre>
  );
}
