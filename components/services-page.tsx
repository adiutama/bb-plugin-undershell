// Services: the servers running in bb environments, in a terminal or not, as
// one flat full-width table read like a log, newest first, with the thread
// and the project as columns, and the selected process's log in a drawer
// below it (ADR 202612111134), across every host with environments, with a
// Machine column when there are several (ADR 202612111332). Rows an agent
// service record labels are named, and the drawer adds their set and how to
// connect. One of the plugin page's two views, its count on the title bar's switch
// (CMD-1, ADR 202612110819). The server entry has each host scan and signal its
// processes; the page asks it over plugin RPC. Nothing here lives in the URL
// (SVC-21).
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { CopyButton, copy } from "@/components/copy";
import { ConfirmDialog } from "@/components/dialogs";
import { DrawerGrip, useDrawerSize } from "@/components/drawer-grip";
import { EmptyPane } from "@/components/empty-pane";
import { LiveOutput } from "@/components/live-output";
import { LivePill } from "@/components/live-pill";
import { OpenTerminalButton } from "@/components/open-terminal";
import { WrapToggle, wrapClass } from "@/components/output-text";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { usePulsePhase } from "@/hooks/useMotion";
import { useNow } from "@/hooks/useNow";
import { type TableKeyboard, useTableKeyboard } from "@/hooks/useTableKeyboard";
import { useWidth } from "@/hooks/useWidth";
import { useWrapPreference } from "@/hooks/useWrapPreference";
import { message } from "@/lib/errors";
import type {
  Connect,
  PortLink,
  Service,
  ServiceHost,
  ServiceSet,
  ServicesContract,
  StopExpectation,
} from "@/lib/services-contract";
import type { ServicesStore } from "@/lib/services-store";
import {
  filterRows,
  findWords,
  hasPassword,
  hostName,
  localLink,
  MASK,
  maskUrl,
  type OutputKind,
  outputKind,
  placeName,
  portUrl,
  programName,
  type ServiceRow,
  serviceColumns,
  serviceKey,
  serviceRows,
  setLabel,
  titleHost,
} from "@/lib/services-view";
import { formatAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

/** SVC-10: how often the list is scanned while the Services view is shown. */
export const SERVICES_REFRESH_MS = 5_000;
/** SVC-10: how often the title bar's count is refreshed otherwise. */
export const COUNT_REFRESH_MS = 30_000;
/** SVC-5: how often the drawer's log is read while shown. */
export const LOG_REFRESH_MS = 2_000;
/** SVC-9: how long after Stop a process still listed offers Force stop. */
export const FORCE_STOP_AFTER_MS = 5_000;

export type Rpc = ReturnType<typeof useRpc<ServicesContract>>;

/** A 44px band along the top of the view. */
const BAND_CLASS = "h-11 shrink-0 border-b border-foreground/8";
/** bb's secondary text colour (ADR 202610180433), not `--muted-foreground`. */
const SUBTLE = "text-[var(--subtle-foreground)]";
const DESTRUCTIVE_TEXT = "text-[var(--destructive-text)]";
/** Icon buttons: 28px, 36px on a coarse pointer. */
const ICON_BUTTON_CLASS = cn(
  "size-7 shrink-0 rounded-md pointer-coarse:size-9 [&_[data-icon-root]]:size-3.5",
  SUBTLE,
);
/** The drawer's labelled buttons. */
const DRAWER_BUTTON_CLASS =
  "h-7 gap-1.5 border-foreground/12 px-2.5 text-[12.5px] font-normal pointer-coarse:h-9 [&_[data-icon-root]]:size-3.5";
const STOP_BUTTON_CLASS = cn("border-destructive/35", DESTRUCTIVE_TEXT);

/** A process's identity in the server's RPC: its host, PID and start time. */
function identity(service: Service) {
  return { hostId: service.hostId, pid: service.pid, startedAt: service.startedAt };
}

/** SVC-6: opens a port of a listed process, as its host's link says. */
type OpenPort = (service: Service, port: number) => void;

/**
 * SVC-10: the list, scanned every 5 s while the Services view is `shown`, and
 * every 30 s for the title bar's count while it is not; one scan at a time,
 * none while the page is hidden. The page runs it, as it is always mounted
 * while the title bar is.
 */
export function useServicesPolling(
  rpc: Pick<Rpc, "call">,
  store: ServicesStore,
  visible: boolean,
  shown: boolean,
) {
  const { nonce } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  useEffect(() => {
    if (!visible) return;
    const interval = shown ? SERVICES_REFRESH_MS : COUNT_REFRESH_MS;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scan = async () => {
      try {
        const next = await rpcRef.current.call("services.list", null);
        if (!cancelled) store.scanned(next, Date.now());
      } catch (cause) {
        if (!cancelled) store.failed(message(cause), Date.now());
      }
      if (!cancelled) timer = setTimeout(scan, interval);
    };
    // Due when the last scan is as old as the interval; at once when asked.
    const last = store.getSnapshot().scannedAt;
    const asked = nonce !== askedNonce.get(store);
    askedNonce.set(store, nonce);
    const due = asked ? 0 : Math.max(0, last + interval - Date.now());
    timer = setTimeout(scan, due);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [store, shown, visible, nonce]);
}

/** The refresh request each store last answered. */
const askedNonce = new WeakMap<ServicesStore, number>();

type LogState =
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "log"; path: string; text: string; error: string | null };

/** SVC-5, SVC-16: the selected process's log, read while shown; kept once it ended. */
function useServiceLog(rpc: Rpc, service: Service | null, listed: boolean, visible: boolean) {
  const [state, setState] = useState<{ key: string; log: LogState } | null>(null);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const key = service ? serviceKey(service) : null;
  const hostId = service?.hostId;
  const pid = service?.pid;
  const startedAt = service?.startedAt;
  useEffect(() => {
    if (key === null || hostId === undefined || pid === undefined || startedAt === undefined) {
      return;
    }
    if (!listed || !visible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await rpcRef.current.call("services.log", { hostId, pid, startedAt });
        if (cancelled) return;
        // Ended: the list says so on its next scan; keep what was shown.
        if (result.outcome === "none") setState({ key, log: { kind: "none" } });
        else if (result.outcome === "log") setState({ key, log: { kind: "log", ...result } });
      } catch {
        // Kept as last read; tried again below.
      }
      if (!cancelled) timer = setTimeout(read, LOG_REFRESH_MS);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, hostId, pid, startedAt, listed, visible]);
  return state && state.key === key ? state.log : ({ kind: "loading" } as const);
}

type ConnectState = Exclude<Connect, { outcome: "ended" }>;

/**
 * SVC-28: the selected process's URLs and its set's credentials, asked for
 * once per selection, and only for a labelled process; kept once it ended.
 */
function useServiceConnect(rpc: Rpc, service: Service | null, listed: boolean) {
  const [state, setState] = useState<{ key: string; connect: ConnectState } | null>(null);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const key = service ? serviceKey(service) : null;
  const hostId = service?.hostId;
  const pid = service?.pid;
  const startedAt = service?.startedAt;
  const labelled = Boolean(service?.name && service.set);
  useEffect(() => {
    if (key === null || hostId === undefined || pid === undefined || startedAt === undefined) {
      return;
    }
    if (!listed || !labelled) return;
    let cancelled = false;
    void rpcRef.current.call("services.connect", { hostId, pid, startedAt }).then(
      (result) => {
        if (!cancelled && result.outcome !== "ended") setState({ key, connect: result });
      },
      () => {
        // Shown without a Connect section.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, hostId, pid, startedAt, listed, labelled]);
  return state && state.key === key ? state.connect : null;
}

/**
 * The Services view (SVC-1). Its row selection lives here only, so it opens
 * with nothing selected (SVC-21).
 */
export function ServicesView({ store, visible }: { store: ServicesStore; visible: boolean }) {
  const rpc = useRpc<ServicesContract>();
  const navigate = useBbNavigate();
  const { list, error } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const refresh = () => store.refresh();
  const now = useNow(30_000);
  const [find, setFind] = useState("");
  const findRef = useRef<HTMLInputElement>(null);

  // SVC-5, SVC-16, SVC-21: the selected row, kept here only; once the process
  // is no longer listed, the drawer shows it as it was.
  const [selected, setSelected] = useState<ServiceRow | null>(null);
  const rows = serviceRows(list?.groups ?? [], list?.hosts ?? []);
  const selectedKey = selected ? serviceKey(selected.service) : null;
  const current = rows.find((row) => serviceKey(row.service) === selectedKey) ?? null;
  const ended = selected !== null && list !== null && current === null;
  const shownRow = current ?? selected;
  const shown = shownRow?.service ?? null;
  const log = useServiceLog(rpc, shown, !ended, visible);
  const connect = useServiceConnect(rpc, shown, !ended);

  // SVC-8, SVC-9: when each process was sent SIGTERM from here.
  const [stopped, setStopped] = useState<ReadonlyMap<string, number>>(new Map());
  const [, setTick] = useState(0);
  useEffect(() => {
    const waits = [...stopped.values()]
      .map((at) => at + FORCE_STOP_AFTER_MS - Date.now())
      .filter((wait) => wait > 0);
    if (waits.length === 0) return;
    const due = Math.min(...waits);
    const timer = setTimeout(() => {
      setTick((n) => n + 1);
      refresh();
    }, due);
    return () => clearTimeout(timer);
  });
  const stopState = (service: Service): "none" | "stopping" | "force" => {
    const at = stopped.get(serviceKey(service));
    if (at === undefined) return "none";
    return Date.now() - at >= FORCE_STOP_AFTER_MS ? "force" : "stopping";
  };

  const [confirming, setConfirming] = useState<{
    service: Service;
    commands: string[];
    expected: StopExpectation;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const changed = () => {
    toast.error("That process changed since the list was read; the list is refreshed.");
    refresh();
  };

  /** SVC-19: what Stop would signal now; null when the process changed. */
  const planStop = async (service: Service) => {
    const plan = await rpc.call("services.plan", identity(service));
    if (plan.outcome === "changed") return null;
    const expected: StopExpectation = {
      scope: plan.scope,
      target: plan.target,
      count: plan.commands.length,
    };
    return { commands: plan.commands, expected };
  };

  // SVC-8, SVC-19: ask the server what Stop reaches, then confirm.
  const askStop = async (service: Service) => {
    try {
      const plan = await planStop(service);
      if (plan === null) changed();
      else setConfirming({ service, ...plan });
    } catch (cause) {
      toast.error(`Could not stop the process: ${message(cause)}`);
    }
  };

  // SVC-8, SVC-9, SVC-19: SIGTERM to what the confirmation named; SIGKILL
  // from Force stop, to what the same check names now. Anything else that
  // changed meanwhile is reported, not signalled.
  const stop = async (service: Service, force: boolean, confirmed?: StopExpectation) => {
    setBusy(true);
    try {
      const expected = confirmed ?? (await planStop(service))?.expected;
      if (!expected) {
        changed();
        return;
      }
      const result = await rpc.call("services.stop", { ...identity(service), force, expected });
      if (result.outcome === "changed") changed();
      else {
        if (!force) setStopped((map) => new Map(map).set(serviceKey(service), Date.now()));
        refresh();
      }
    } catch (cause) {
      toast.error(`Could not stop the process: ${message(cause)}`);
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  // SVC-6: on another host, bb routes the port through its tunnel first.
  const openPort: OpenPort = (service, port) => {
    void (async () => {
      try {
        const opened = await rpc.call("services.open", { ...identity(service), port });
        if (opened.outcome === "url") window.open(opened.url, "_blank", "noopener,noreferrer");
        else if (opened.outcome === "none") toast.error(opened.reason);
        else changed();
      } catch (cause) {
        toast.error(`Could not open :${port}: ${message(cause)}`);
      }
    })();
  };

  const words = findWords(find);
  const shownRows = filterRows(rows, words);
  // SVC-34: the same keyboard as Commands (CMD-20).
  const byKey = new Map(shownRows.map((row) => [serviceKey(row.service), row]));
  const keyboard = useTableKeyboard({
    keys: [...byKey.keys()],
    openKey: selectedKey,
    onOpen: (key) => setSelected(byKey.get(key) ?? null),
    onClose: () => setSelected(null),
    findRef,
    active: visible,
  });
  const hosts = list?.hosts ?? [];
  // SVC-32: the one host with environments, named in the title.
  const onlyHost = titleHost(hosts);
  // SVC-12, SVC-31: a host that could not be scanned is said once, under the title.
  const notes = hosts.flatMap((host) => (host.scan === "listed" ? [] : [hostNote(host)]));
  const anyListed = hosts.length === 0 || hosts.some((host) => host.scan === "listed");

  let body: ReactNode;
  if (list === null) {
    body = error ? (
      <EmptyPane icon="Zap" message={`Could not list services: ${error}`} />
    ) : (
      <EmptyPane icon="Zap" message="Looking for services…" />
    );
  } else if (shownRows.length > 0) {
    body = (
      <ServicesTable
        rows={shownRows}
        machines={hosts.length > 1}
        openPort={openPort}
        selectedKey={current ? selectedKey : null}
        now={now}
        stopState={stopState}
        onSelect={setSelected}
        rowProps={keyboard.rowProps}
        onOpenThread={(threadId) => navigate.toThread(threadId)}
        onStop={(service) => void askStop(service)}
        onForceStop={(service) => void stop(service, true)}
      />
    );
  } else if (words.length > 0) {
    // SVC-15
    body = (
      <p className="px-4 pt-4 text-[12.5px] text-muted-foreground">
        No service matches “{find.trim()}”.
      </p>
    );
  } else if (anyListed) {
    // SVC-17
    body = (
      <EmptyPane
        icon="Zap"
        message={onlyHost ? `No servers running on ${onlyHost}.` : "No servers running."}
      >
        <p>{EMPTY_EXPLANATION}</p>
      </EmptyPane>
    );
  } else {
    // SVC-12, SVC-31: no host could say; the lines under the title say why.
    body = null;
  }
  const shownStop = shown && !ended ? stopState(shown) : "none";

  return (
    <TooltipProvider delayDuration={300}>
      <section
        aria-label="Services"
        {...keyboard.rootProps}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <header className={cn(BAND_CLASS, "flex items-center gap-3 pl-5 pr-3")}>
          <h2 className="min-w-0 truncate text-[13px] font-semibold">
            Services
            {onlyHost !== null ? (
              <>
                {" on "}
                <span data-title-host="" className={cn("font-normal", SUBTLE)}>
                  {onlyHost}
                </span>
              </>
            ) : null}
          </h2>
          <label
            className={cn(
              "ml-auto flex h-7 w-[240px] min-w-0 items-center gap-2 rounded-md bg-foreground/[0.04] px-2 focus-within:ring-1 focus-within:ring-ring",
              SUBTLE,
            )}
          >
            <Icon name="Search" className="size-3.5 shrink-0" aria-hidden="true" />
            <input
              type="text"
              value={find}
              ref={findRef}
              onChange={(event) => setFind(event.target.value)}
              placeholder="Find"
              aria-label="Find service"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-[var(--subtle-foreground)]"
            />
          </label>
        </header>
        {list?.error || (list && error) ? (
          <p
            role="alert"
            className="shrink-0 border-b border-foreground/8 px-4 py-1.5 text-[12px] text-destructive"
          >
            {error
              ? `Could not list services: ${error}`
              : `Could not list every environment: ${list?.error}`}
          </p>
        ) : null}
        {notes.length > 0 ? (
          <div
            data-host-notes=""
            className={cn("shrink-0 border-b border-foreground/8 px-5 py-1.5 text-[12px]", SUBTLE)}
          >
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">{body}</div>
        {shownRow ? (
          <LogDrawer
            row={shownRow}
            openPort={openPort}
            ended={ended}
            visible={visible}
            log={log}
            connect={connect}
            now={now}
            stop={shownStop}
            onStop={() => void askStop(shownRow.service)}
            onForceStop={() => void stop(shownRow.service, true)}
            onClose={() => setSelected(null)}
          />
        ) : null}
        <ConfirmDialog
          open={confirming !== null}
          title="Stop this process?"
          description={confirming ? stopDescription(confirming.service, confirming.commands) : null}
          confirmLabel="Stop"
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => confirming && void stop(confirming.service, false, confirming.expected)}
        >
          {confirming && confirming.commands.length > 1 ? (
            <ul
              data-stop-commands=""
              className="max-h-40 overflow-y-auto rounded-md bg-foreground/[0.04] px-3 py-2 font-mono text-[11.5px] text-muted-foreground"
            >
              {confirming.commands.map((command, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: commands repeat; the list never reorders.
                <li key={index} className="truncate" title={command}>
                  {command}
                </li>
              ))}
            </ul>
          ) : null}
        </ConfirmDialog>
      </section>
    </TooltipProvider>
  );
}

const EMPTY_EXPLANATION =
  "Services lists processes listening on a port inside an environment's folder, or started by one of its threads.";

/** SVC-12, SVC-31: why a host's servers are not shown. */
function hostNote(host: ServiceHost): string {
  const name = hostName(host);
  return host.scan === "unavailable"
    ? `Service detection is unavailable on ${name}: lsof was not found.`
    : `${name} didn't answer; its servers aren't shown.`;
}

/** SVC-19: how many processes Stop signals. */
function stopDescription(service: Service, commands: readonly string[]): string {
  if (commands.length <= 1) {
    return `Sends SIGTERM to 1 process: PID ${service.pid}, “${service.command}”.`;
  }
  return `Sends SIGTERM to ${commands.length} processes: PID ${service.pid} and the processes started with it.`;
}

type StopState = "none" | "stopping" | "force";

/** SVC-4: one flat table, no header rows: a row per process, in the order given. */
function ServicesTable({
  rows,
  machines,
  openPort,
  selectedKey,
  now,
  stopState,
  onSelect,
  rowProps,
  onOpenThread,
  onStop,
  onForceStop,
}: {
  rows: readonly ServiceRow[];
  /** SVC-32: more than one host has environments. */
  machines: boolean;
  openPort: OpenPort;
  selectedKey: string | null;
  now: number;
  stopState: (service: Service) => StopState;
  onSelect: (row: ServiceRow) => void;
  rowProps: TableKeyboard["rowProps"];
  onOpenThread: (threadId: string) => void;
  onStop: (service: Service) => void;
  onForceStop: (service: Service) => void;
}) {
  const states = rows.map((row) => stopState(row.service));
  const tableRef = useRef<HTMLTableElement>(null);
  const columns = serviceColumns(useWidth(tableRef), machines);
  const head = cn("truncate px-[10px] pb-1.5 pt-3.5 text-left text-[12px] font-normal", SUBTLE);
  return (
    <table
      ref={tableRef}
      aria-label="Services"
      className="w-full table-fixed border-collapse text-[13px]"
    >
      <colgroup>
        <col className="w-[116px]" />
        <col className="w-[150px]" />
        <col />
        {columns.project ? <col className="w-[22%]" /> : null}
        {columns.machine ? <col className="w-[130px]" /> : null}
        <col className={columns.outputWords ? "w-[108px]" : "w-[40px]"} />
        <col className={states.includes("stopping") ? "w-[88px]" : "w-[56px]"} />
        <col className={states.includes("force") ? "w-[136px]" : "w-[52px]"} />
      </colgroup>
      <thead className="sticky top-0 z-[1] bg-background">
        <tr>
          <th scope="col" className={cn(head, "pl-5")}>
            Port
          </th>
          <th scope="col" className={head}>
            Program
          </th>
          <th scope="col" className={head}>
            Thread
          </th>
          {columns.project ? (
            <th scope="col" className={head}>
              Project
            </th>
          ) : null}
          {columns.machine ? (
            <th scope="col" className={head}>
              Machine
            </th>
          ) : null}
          <th scope="col" className={cn(head, !columns.outputWords && "text-center")}>
            Output
          </th>
          <th scope="col" className={cn(head, "text-right")}>
            Up
          </th>
          <th scope="col" className={head}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <ServiceTableRow
            key={serviceKey(row.service)}
            row={row}
            columns={columns}
            machines={machines}
            openPort={openPort}
            selected={serviceKey(row.service) === selectedKey}
            now={now}
            stop={stopState(row.service)}
            onSelect={onSelect}
            rowProps={rowProps(serviceKey(row.service))}
            onOpenThread={onOpenThread}
            onStop={onStop}
            onForceStop={onForceStop}
          />
        ))}
      </tbody>
    </table>
  );
}

/**
 * SVC-6: each port opens in a new tab, without selecting the row: at
 * `127.0.0.1` on this host, through bb's tunnel on another. A port bb cannot
 * open is plain text, and hovering it says why.
 */
function PortLinks({
  service,
  link,
  openPort,
  selected,
}: {
  service: Service;
  link: PortLink;
  openPort: OpenPort;
  selected: boolean;
}) {
  const portClass =
    "inline-flex items-center gap-1.5 rounded-sm font-mono text-[13px] font-semibold tabular-nums text-foreground";
  return (
    <span>
      {service.ports.map((port, index) => {
        const url = portUrl(link, port);
        return (
          <span key={port}>
            {index > 0 ? " " : null}
            {url === null ? (
              <span
                data-port-closed=""
                title={link.kind === "none" ? link.reason : undefined}
                className={portClass}
              >
                :{port}
              </span>
            ) : (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open :${port} in a new tab`}
                title={url}
                onClick={(event) => {
                  event.stopPropagation();
                  if (link.kind !== "tunnel") return;
                  event.preventDefault();
                  openPort(service, port);
                }}
                className={cn(
                  portClass,
                  "underline-offset-2 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring",
                )}
              >
                :{port}
                <Icon
                  name="ExternalLink"
                  className={cn(
                    "size-3",
                    SUBTLE,
                    selected ? "opacity-100" : "opacity-0 group-hover/row:opacity-100",
                  )}
                  aria-hidden="true"
                />
              </a>
            )}
          </span>
        );
      })}
    </span>
  );
}

/**
 * SVC-25: a set's title, with its case beside it, muted. Plain text: both
 * come from the record.
 */
function SetTitle({ set, className }: { set: ServiceSet; className?: string }) {
  return (
    <span
      data-service-set=""
      className={cn("inline-flex min-w-0 items-baseline gap-1.5", className)}
    >
      <Icon
        name="Layers"
        className={cn("size-3 shrink-0 self-center", SUBTLE)}
        aria-hidden="true"
      />
      <span className="font-medium">{setLabel(set)}</span>
      {set.case ? <span className={SUBTLE}>({set.case})</span> : null}
    </span>
  );
}

/**
 * SVC-24: the program's name, underlined with dots; the full command line on
 * hover. SVC-26: a labelled process's name leads, the program after it, muted.
 * SVC-25: hovering also shows its set's title and case.
 */
function Program({
  command,
  name,
  set,
  className,
}: {
  command: string;
  name: string | null;
  set: ServiceSet | null;
  className?: string;
}) {
  const dotted = "underline decoration-foreground/35 decoration-dotted underline-offset-4";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            "max-w-full cursor-default truncate rounded-sm text-left font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring",
            className,
          )}
        >
          {name ? (
            <>
              <span data-service-name="" className={dotted}>
                {name}
              </span>{" "}
              <span className={cn("ml-1 font-normal", SUBTLE)}>{programName(command)}</span>
            </>
          ) : (
            <span className={dotted}>{programName(command)}</span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent align="start" className="max-w-[440px] text-[12px] leading-[1.5]">
        {set ? <SetTitle set={set} className="mb-1 flex whitespace-normal break-words" /> : null}
        <span className="block whitespace-normal break-all font-mono text-[11.5px]">{command}</span>
      </TooltipContent>
    </Tooltip>
  );
}

function ServiceTableRow({
  row,
  columns,
  machines,
  openPort,
  selected,
  now,
  stop,
  onSelect,
  rowProps,
  onOpenThread,
  onStop,
  onForceStop,
}: {
  row: ServiceRow;
  /** SVC-32, SVC-39: the columns the table's width leaves in. */
  columns: ReturnType<typeof serviceColumns>;
  /** SVC-32: more than one host has environments. */
  machines: boolean;
  openPort: OpenPort;
  selected: boolean;
  now: number;
  stop: StopState;
  onSelect: (row: ServiceRow) => void;
  rowProps: ReturnType<TableKeyboard["rowProps"]>;
  onOpenThread: (threadId: string) => void;
  onStop: (service: Service) => void;
  onForceStop: (service: Service) => void;
}) {
  const { service } = row;
  const cell = "h-[38px] overflow-hidden text-ellipsis whitespace-nowrap px-[10px] align-middle";
  return (
    <tr
      {...rowProps}
      data-service-pid={service.pid}
      data-selected={selected ? "" : undefined}
      onClick={() => onSelect(row)}
      className={cn(
        "group/row cursor-default outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]",
        selected ? "bg-foreground/[0.07]" : "hover:bg-foreground/[0.035]",
      )}
    >
      <td
        className={cn(
          cell,
          "border-l-2 pl-[18px]",
          selected ? "border-l-foreground/60" : "border-l-transparent",
        )}
      >
        <PortLinks service={service} link={row.link} openPort={openPort} selected={selected} />
      </td>
      <td className={cell}>
        <Program command={service.command} name={service.name} set={service.set} />
      </td>
      {/* SVC-18, SVC-14: the starting thread, else the environment; where it runs on hover. */}
      <td
        className={cell}
        title={threadHover(row, !columns.project || (machines && !columns.machine))}
      >
        {service.threadId && service.threadTitle !== null ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              if (service.threadId) onOpenThread(service.threadId);
            }}
            className="group/by inline-flex max-w-full items-center gap-1.5 rounded-sm text-left text-foreground/80 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon
              name="MessageSquare"
              className={cn("size-3 shrink-0 group-hover/by:text-foreground", SUBTLE)}
              aria-hidden="true"
            />
            <span className="truncate underline-offset-[3px] group-hover/by:underline">
              {service.threadTitle}
            </span>
          </button>
        ) : (
          <span data-environment-name="" className={cn("font-mono text-[12px]", SUBTLE)}>
            {row.environmentName}
          </span>
        )}
      </td>
      {columns.project ? (
        <td className={cn(cell, "text-foreground/80")}>{row.projectName}</td>
      ) : null}
      {columns.machine ? (
        <td data-machine="" className={cn(cell, "text-foreground/80")}>
          {row.hostName}
        </td>
      ) : null}
      <OutputCell service={service} words={columns.outputWords} className={cell} />
      <td className={cn(cell, "text-right tabular-nums", SUBTLE)}>
        {stop === "none" ? formatAgo(service.startedAt, now) : "Stopping…"}
      </td>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks on the actions from selecting the row. */}
      <td className={cn(cell, "pr-3")} onClick={(event) => event.stopPropagation()}>
        <span className="flex items-center justify-end gap-1">
          {stop === "force" ? (
            <Button
              variant="ghost"
              size="sm"
              className={cn("h-7 px-2 text-[12.5px] pointer-coarse:h-9", DESTRUCTIVE_TEXT)}
              onClick={() => onForceStop(service)}
            >
              Force stop
            </Button>
          ) : null}
          <RowMenu service={service} stop={stop} onStop={onStop} />
        </span>
      </td>
    </tr>
  );
}

/** SVC-14, SVC-39: the Thread cell's hover: where it runs, and its machine while that column is left out. */
function threadHover(row: ServiceRow, withHost: boolean): string {
  return withHost ? `${placeName(row)} · on ${row.hostName}` : placeName(row);
}

/** SVC-38: the mark and words of each kind of output. */
const OUTPUT_MARKS = { live: "●", log: "▤", unreadable: "–" } as const;

/** SVC-38, SVC-39: where the row's output can be read; only its mark when the table is narrow. */
function OutputCell({
  service,
  words,
  className,
}: {
  service: Service;
  words: boolean;
  className: string;
}) {
  const output = outputKind(service);
  const detail = outputDetail(output);
  if (!words) {
    return (
      <td className={cn(className, "px-0 text-center")}>
        <span
          data-output-kind={output.kind}
          title={detail ? `${output.kind}: ${detail}` : output.kind}
          className={output.kind === "live" ? "text-[var(--success)]" : SUBTLE}
        >
          {output.kind === "live" ? <LiveMark /> : OUTPUT_MARKS[output.kind]}
        </span>
      </td>
    );
  }
  return (
    <td className={className}>
      <span data-output-kind={output.kind} title={detail ?? undefined}>
        <OutputWords output={output} />
      </span>
    </td>
  );
}

/** SVC-39, LIVE-21: a live server's mark alone, pulsing in the shared phase as the pill's dot does. */
function LiveMark() {
  const dot = useRef<HTMLSpanElement>(null);
  usePulsePhase(dot);
  return (
    <span ref={dot} data-live-dot="" className="us-pulse inline-block">
      {OUTPUT_MARKS.live}
    </span>
  );
}

/** SVC-38: what hovering the Output cell says: the log's path, or why it is unreadable. */
function outputDetail(output: OutputKind): string | null {
  if (output.kind === "log") return output.path;
  if (output.kind === "unreadable") return output.reason;
  return null;
}

/** SVC-38: the Output cell's words: the live pill, a muted log, or a subtle unreadable. */
function OutputWords({ output }: { output: OutputKind }) {
  if (output.kind === "live") return <LivePill>live</LivePill>;
  if (output.kind === "log") {
    return <span className="text-[12px] text-muted-foreground">{OUTPUT_MARKS.log} log</span>;
  }
  return <span className={cn("text-[12px]", SUBTLE)}>unreadable</span>;
}

/** SVC-7: copy the PID, the command line, or a port, and Stop…. */
function RowMenu({
  service,
  stop,
  onStop,
}: {
  service: Service;
  stop: StopState;
  onStop: (service: Service) => void;
}) {
  const program = service.name ?? programName(service.command);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(ICON_BUTTON_CLASS, "[&_[data-icon-root]]:size-4")}
          aria-label={`More actions for ${program} :${service.ports.join(" :")}`}
        >
          <Icon name="MoreHorizontal" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void copy(String(service.pid), "the PID")}>
          Copy PID
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy(service.command, "the command line")}>
          Copy command line
        </DropdownMenuItem>
        {service.ports.map((port) => (
          <DropdownMenuItem key={port} onSelect={() => void copy(String(port), `port ${port}`)}>
            Copy port :{port}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={stop !== "none"}
          onSelect={() => onStop(service)}
        >
          Stop…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * SVC-6: the drawer's Open: the port, or a menu with one item per port, each
 * opening as the row's port does.
 */
function OpenButton({
  service,
  link,
  openPort,
}: {
  service: Service;
  link: PortLink;
  openPort: OpenPort;
}) {
  const [only] = service.ports;
  const label = (
    <>
      <Icon name="ExternalLink" aria-hidden="true" />
      Open
    </>
  );
  if (link.kind === "none") {
    // A disabled button shows no tooltip of its own; its wrapper says why.
    return (
      <span title={link.reason} className="inline-flex">
        <Button variant="outline" size="sm" className={DRAWER_BUTTON_CLASS} disabled>
          {label}
        </Button>
      </span>
    );
  }
  const onClick = (port: number) => (event: { preventDefault(): void }) => {
    if (link.kind !== "tunnel") return;
    event.preventDefault();
    openPort(service, port);
  };
  if (service.ports.length === 1 && only !== undefined) {
    return (
      <Button asChild variant="outline" size="sm" className={DRAWER_BUTTON_CLASS}>
        <a
          href={portUrl(link, only) ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open :${only} in a new tab`}
          onClick={onClick(only)}
        >
          {label}
        </a>
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={DRAWER_BUTTON_CLASS}>
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {service.ports.map((port) => (
          <DropdownMenuItem key={port} asChild>
            <a
              href={portUrl(link, port) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClick(port)}
            >
              Open :{port}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The last segment of a path. */
function fileName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/**
 * SVC-5, SVC-9, SVC-16: the drawer along the bottom: the process's ports,
 * program, PID, uptime, `project › environment`, set and log file, Open and
 * Stop (Force stop when due), its exact command line to read and copy, and
 * its log's last 64 KB in a recessed panel, kept scrolled to the end unless
 * scrolled up.
 */
function LogDrawer({
  row,
  openPort,
  ended,
  visible,
  log,
  connect,
  now,
  stop,
  onStop,
  onForceStop,
  onClose,
}: {
  row: ServiceRow;
  openPort: OpenPort;
  ended: boolean;
  visible: boolean;
  log: LogState;
  connect: ConnectState | null;
  now: number;
  stop: StopState;
  onStop: () => void;
  onForceStop: () => void;
  onClose: () => void;
}) {
  const { service } = row;
  const scroller = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const [wrap, setWrap] = useWrapPreference();
  const size = useDrawerSize();
  const text = log.kind === "log" ? log.text : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new text.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [text]);
  const key = serviceKey(service);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new process starts at the end.
  useLayoutEffect(() => {
    atEnd.current = true;
  }, [key]);
  const path = log.kind === "log" ? log.path : service.logPath;
  const terminalId = liveTerminalOf(service, ended);
  return (
    <section
      aria-label="Log"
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
        <span className="shrink-0 font-mono text-[14px] font-semibold tabular-nums">
          {service.ports.map((port) => `:${port}`).join(" ")}
        </span>
        <Program
          command={service.command}
          name={service.name}
          set={service.set}
          className="text-[14px] [&>span]:no-underline"
        />
        <span
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px]",
            SUBTLE,
          )}
        >
          <span className="shrink-0">
            PID <b className="font-normal tabular-nums text-foreground/80">{service.pid}</b>
          </span>
          <span className="shrink-0">
            Up{" "}
            <b className="font-normal tabular-nums text-foreground/80">
              {formatAgo(service.startedAt, now)}
            </b>
          </span>
          {/* SVC-14: whole, wrapping rather than cut. */}
          <span data-place="" className="min-w-0 break-all">
            {placeName(row)}
          </span>
          {service.set ? <SetTitle set={service.set} className="text-foreground/80" /> : null}
          {/* SVC-35: live, in the pill, where a log file's name would be. */}
          {terminalId && service.terminalTitle !== null ? (
            <LivePill className="min-w-0">
              <span className="truncate">live · terminal “{service.terminalTitle}”</span>
            </LivePill>
          ) : null}
          {path ? (
            <span className="flex min-w-0 items-center gap-1">
              <span
                data-log-path=""
                title={path}
                className="inline-flex min-w-0 items-center gap-[5px] font-mono text-[12px]"
              >
                <Icon name="File" className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{fileName(path)}</span>
              </span>
              <Button
                variant="ghost"
                size="icon"
                className={cn(ICON_BUTTON_CLASS, "size-6 [&_[data-icon-root]]:size-3")}
                aria-label="Copy log path"
                onClick={() => void copy(path, "the log path")}
              >
                <Icon name="Copy" aria-hidden="true" />
              </Button>
            </span>
          ) : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-3.5">
          <WrapToggle wrap={wrap} onChange={setWrap} className={ICON_BUTTON_CLASS} />
          {terminalId ? (
            <OpenTerminalButton terminalId={terminalId} className={DRAWER_BUTTON_CLASS} />
          ) : null}
          {ended ? null : (
            <>
              <OpenButton service={service} link={row.link} openPort={openPort} />
              {stop === "force" ? (
                <Button
                  variant="outline"
                  size="sm"
                  className={cn(DRAWER_BUTTON_CLASS, STOP_BUTTON_CLASS)}
                  onClick={onForceStop}
                >
                  Force stop
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className={cn(DRAWER_BUTTON_CLASS, STOP_BUTTON_CLASS)}
                  disabled={stop === "stopping"}
                  onClick={onStop}
                >
                  Stop
                </Button>
              )}
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={cn(ICON_BUTTON_CLASS, "[&_[data-icon-root]]:size-4")}
            aria-label="Close log"
            onClick={onClose}
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        </span>
      </div>
      {/* SVC-5: the exact command line, whole, wrapped, selectable, to copy. */}
      <div className="flex shrink-0 items-start gap-2 pb-2 pl-5 pr-2.5">
        <code
          data-command=""
          className="min-w-0 flex-1 cursor-text select-text whitespace-pre-wrap break-all font-mono text-[12px] leading-[1.55] text-foreground/[0.88]"
        >
          {service.command}
        </code>
        <CopyButton
          label="Copy command line"
          onCopy={() => copy(service.command, "the command line")}
        />
      </div>
      {ended ? (
        <p role="status" className={cn("shrink-0 px-5 pb-2 text-[12px]", SUBTLE)}>
          This process ended.
        </p>
      ) : null}
      {connect?.outcome === "connect" &&
      (connect.urls.length > 0 || connect.credentials.length > 0) ? (
        <ConnectSection key={key} connect={connect} />
      ) : null}
      {log.kind === "log" && log.error ? (
        <p role="alert" className="shrink-0 px-5 pb-2 text-[12px] text-destructive">
          Could not read the log: {log.error}
        </p>
      ) : null}
      {terminalId ? (
        <LiveOutput key={terminalId} terminalId={terminalId} active={visible} wrap={wrap} />
      ) : log.kind === "none" ? (
        <p className={cn("px-5 py-3 text-[12.5px]", SUBTLE)}>{noLog(service)}</p>
      ) : log.kind === "loading" ? (
        <p className={cn("px-5 py-3 text-[12.5px]", SUBTLE)}>{ended ? "" : "Reading the log…"}</p>
      ) : (
        <pre
          ref={scroller}
          data-log=""
          onScroll={(event) => {
            const element = event.currentTarget;
            atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
          }}
          className={cn(
            "mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-lg bg-[var(--surface-recessed)] px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-foreground/[0.88] outline-none",
            wrapClass(wrap),
          )}
        >
          {text}
        </pre>
      )}
    </section>
  );
}

/**
 * LIVE-9, SVC-35: the bb terminal a running process's output goes to, when
 * the Output column says live (SVC-38); null otherwise.
 */
function liveTerminalOf(service: Service, ended: boolean): string | null {
  const output = outputKind(service);
  return !ended && output.kind === "live" ? output.terminalId : null;
}

/** SVC-5: where the output goes of a process without a log file. */
function noLog(service: Service): string {
  if (!service.terminal) return "This process has no log file: its standard output is not a file.";
  return service.terminalTitle === null
    ? "Output goes to its terminal."
    : `Output goes to its terminal “${service.terminalTitle}”.`;
}

/**
 * SVC-28, SVC-29: how to reach the selected service, from its record: its
 * URLs, each with its label, and its set's credentials, each with its label
 * and username. Passwords and secrets show as `••••` until Show; copying
 * gives the full value. Only local http(s) URLs are links. All plain text.
 */
function ConnectSection({ connect }: { connect: Extract<ConnectState, { outcome: "connect" }> }) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setShown((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const labelClass = cn("truncate pr-3 text-[12px]", SUBTLE);
  const valueClass = "min-w-0 truncate font-mono text-[12px] text-foreground/[0.88]";
  return (
    <section
      aria-label="Connect"
      className="max-h-[45%] shrink-0 overflow-y-auto px-5 pb-2.5 [&_[data-icon-root]]:size-3"
    >
      <div className="grid grid-cols-[minmax(80px,max-content)_minmax(0,1fr)_auto] items-center gap-y-0.5">
        {connect.urls.map((entry, index) => {
          const id = `url:${index}`;
          const secret = hasPassword(entry.url);
          const revealed = !secret || shown.has(id);
          const text = revealed ? entry.url : maskUrl(entry.url);
          const href = localLink(entry.url, revealed);
          return (
            <div key={id} data-connect-url="" className="contents">
              <span className={labelClass} title={entry.label}>
                {entry.label}
              </span>
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(
                    valueClass,
                    "w-fit max-w-full rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring",
                  )}
                >
                  {text}
                </a>
              ) : (
                <span className={valueClass}>{text}</span>
              )}
              <span className="flex items-center justify-end gap-0.5 pl-2">
                {secret ? (
                  <RevealButton
                    label={entry.label}
                    shown={shown.has(id)}
                    onToggle={() => toggle(id)}
                  />
                ) : null}
                <CopyButton
                  label={`Copy ${entry.label} URL`}
                  onCopy={() => copy(entry.url, `the ${entry.label} URL`)}
                />
              </span>
            </div>
          );
        })}
        {connect.credentials.map((credential, index) => {
          const id = `secret:${index}`;
          return (
            <div key={id} data-connect-credential="" className="contents">
              <span className={labelClass} title={credential.label}>
                {credential.label}
              </span>
              <span className={cn(valueClass, "flex gap-3")}>
                {credential.username !== null ? (
                  <span className="truncate">{credential.username}</span>
                ) : null}
                {credential.secret !== null ? (
                  <span data-secret="" className="truncate">
                    {shown.has(id) ? credential.secret : MASK}
                  </span>
                ) : null}
              </span>
              <span className="flex items-center justify-end gap-0.5 pl-2">
                {credential.secret !== null ? (
                  <RevealButton
                    label={credential.label}
                    shown={shown.has(id)}
                    onToggle={() => toggle(id)}
                  />
                ) : null}
                {credential.username !== null ? (
                  <CopyButton
                    label={`Copy ${credential.label} username`}
                    onCopy={() =>
                      copy(credential.username ?? "", `the ${credential.label} username`)
                    }
                  />
                ) : null}
                {credential.secret !== null ? (
                  <CopyButton
                    label={`Copy ${credential.label} secret`}
                    icon="Lock"
                    onCopy={() => copy(credential.secret ?? "", `the ${credential.label} secret`)}
                  />
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** SVC-29: Show and Hide for one masked value. */
function RevealButton({
  label,
  shown,
  onToggle,
}: {
  label: string;
  shown: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={shown}
      aria-label={`${shown ? "Hide" : "Show"} ${label}`}
      onClick={onToggle}
      className={cn("h-6 px-1.5 text-[11.5px] font-normal pointer-coarse:h-9", SUBTLE)}
    >
      {shown ? "Hide" : "Show"}
    </Button>
  );
}
