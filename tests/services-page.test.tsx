// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COUNT_REFRESH_MS,
  FORCE_STOP_AFTER_MS,
  SERVICES_REFRESH_MS,
  useServicesPolling,
} from "../components/services-page";
import { DRAWER_HEIGHT_STORAGE_KEY } from "../hooks/useDrawerHeight";
import { WRAP_STORAGE_KEY } from "../hooks/useWrapPreference";
import { ServicesStore } from "../lib/services-store";
import { VIEW_STORAGE_KEY } from "../lib/view-store";
import type { World } from "./fixtures/fake-bb";
import { FakeCommands } from "./fixtures/fake-commands";
import { type Machine, STARTED_AT } from "./fixtures/fake-host";
import { loadApp, mountPage, openMenu } from "./fixtures/page";
import {
  disposeServers,
  labelledMachine,
  recordJson,
  remoteMachine,
  type ServerOptions,
  servicesMachine,
  servicesWorld,
  startServer,
  WORKTREE,
} from "./fixtures/services-world";

const METHODS = [
  "services.list",
  "services.plan",
  "services.stop",
  "services.log",
  "services.connect",
  "services.open",
] as const;

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  // CMD-1: these tests are about the Services view, the view last shown.
  localStorage.setItem(VIEW_STORAGE_KEY, "services");
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await disposeServers();
});

/** The title bar (SVC-1). */
const titleBar = () => screen.getByTestId("title-bar");

/** servicesWorld without its environment on lima-strata: one host has environments. */
function localWorld(overrides: Partial<World> = {}): World {
  const w = servicesWorld(overrides);
  w.environments = w.environments.filter((env) => env.hostId === "host_1");
  return w;
}

/** The plugin's page and its title bar over a server running on `m`, its RPC wired through. */
async function mountServices(
  w: World = localWorld(),
  m: Machine = servicesMachine(),
  options: ServerOptions = {},
) {
  const server = await startServer(w, m, options);
  const rpc = Object.fromEntries(
    METHODS.map((method) => [method, vi.fn((input: unknown) => server.call(method, input))]),
  );
  const page = await mountPage(w, rpc);
  return { slot: page.slot, page, server, rpc };
}

const table = () => screen.getByRole("table", { name: "Services" });
const row = (pid: number) => {
  const found = table().querySelector<HTMLElement>(`[data-service-pid="${pid}"]`);
  if (!found) throw new Error(`no row for ${pid}`);
  return found;
};
/** The PIDs of the rows shown, top to bottom. */
const shownPids = () =>
  Array.from(table().querySelectorAll<HTMLElement>("[data-service-pid]")).map((r) =>
    Number(r.dataset.servicePid),
  );
const drawer = () => screen.getByRole("region", { name: "Log" });
/** SVC-7: a row's ⋯ menu. */
const rowMenu = (pid: number) =>
  openMenu(within(row(pid)).getByRole("button", { name: /^More actions for / }));
/** SVC-8: Stop… from a row's ⋯ menu. */
async function stopFromRow(pid: number) {
  const menu = await rowMenu(pid);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Stop…" }));
}
const listCalls = (rpc: Record<string, { mock: { calls: unknown[] } }>) =>
  rpc["services.list"]!.mock.calls.length;

/** Lets fake timers run `ms` ahead, settling the RPC promises they start. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("services page", () => {
  it("SVC-1: the plugin's page shows Services as one of its two views", async () => {
    const app = await loadApp();
    expect(app.navPanels.map((p) => p.id)).toEqual(["services"]);
    await mountServices();
    expect(await screen.findByRole("table", { name: "Services" })).toBeInTheDocument();
    const views = within(titleBar()).getByRole("group", { name: "View" });
    expect(
      within(views)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Commands", expect.stringMatching(/^Services/)]);
  });

  it("SVC-1: the number of listed services shows on the Services switch in the title bar", async () => {
    await mountServices();
    const services = within(titleBar()).getByRole("button", { name: /^Services/ });
    await waitFor(() => expect(services).toHaveTextContent(/^Services 4 running$/));
  });

  it("SVC-1: with no listed service, the Services switch shows no count", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51000, 51002].includes(p.pid));
    const { rpc } = await mountServices(localWorld(), m);
    await waitFor(() => expect(listCalls(rpc)).toBe(1));
    await act(async () => {});
    expect(within(titleBar()).getByRole("button", { name: /^Services/ })).toHaveTextContent(
      /^Services$/,
    );
    expect(titleBar().querySelector("[data-services-count]")).toBeNull();
  });

  it("CMD-1, SVC-1: on Commands, the count sits on the Services switch and opens Services", async () => {
    localStorage.setItem(VIEW_STORAGE_KEY, "commands");
    const w = localWorld();
    const server = await startServer(w, servicesMachine());
    const fake = new FakeCommands();
    await mountPage(w, {
      "services.list": (input: unknown) => server.call("services.list", input),
      ...fake.rpc,
    });
    expect(await screen.findByRole("region", { name: "Commands" })).toBeInTheDocument();
    const services = within(titleBar()).getByRole("button", { name: /^Services/ });
    await waitFor(() => expect(services).toHaveTextContent("4 running"));
    fireEvent.click(services);
    expect(await screen.findByRole("table", { name: "Services" })).toBeInTheDocument();
    expect(services).toHaveAttribute("aria-pressed", "true");
  });

  it("SVC-4, SVC-24: one full-width table with Port, Program, Thread, Project, Output, Up, and a ⋯ menu; a row per process, no PID column, no header rows", async () => {
    vi.setSystemTime(STARTED_AT + 2 * 3_600_000);
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const headers = within(table())
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    expect(headers).toEqual(["Port", "Program", "Thread", "Project", "Output", "Up", "Actions"]);
    expect(table()).toHaveClass("w-full");
    expect(table().querySelectorAll("tbody")).toHaveLength(1);
    const vite = within(row(51002)).getAllByRole("cell");
    expect(vite).toHaveLength(7);
    expect(vite[0]).toHaveTextContent(":5173 :24678");
    expect(vite[1]).toHaveTextContent(/^node$/);
    expect(vite[3]).toHaveTextContent(/^undershell$/);
    expect(row(51002)).not.toHaveTextContent("51002");
    const up = within(row(33438)).getAllByRole("cell")[5]!;
    expect(up).toHaveTextContent("2h");
    expect(up).toHaveClass("text-right");
    expect(within(row(33438)).getAllByRole("cell")[3]).toHaveTextContent(/^kai-platform$/);
    expect(
      within(row(33438)).getByRole("button", { name: /^More actions for / }),
    ).toBeInTheDocument();
  });

  it("SVC-38: the Output column says live, log with its path on hover, or unreadable with the reason on hover", async () => {
    const m = servicesMachine();
    m.processes.push({
      pid: 62000,
      command: "node quiet.js",
      cwd: "/Users/me/hub",
      stdout: { type: "CHR", path: "/dev/null" },
      env: {},
      ports: [6200],
    });
    await mountServices(localWorld({ terminals: [{ id: "term_1", title: "hub vite :5174" }] }), m);
    await screen.findByRole("table", { name: "Services" });
    const output = (pid: number) => row(pid).querySelector<HTMLElement>("[data-output-kind]")!;
    expect(output(51000)).toHaveAttribute("data-output-kind", "live");
    expect(output(51000).querySelector("[data-live-pill]")).toHaveTextContent(/^live$/);
    expect(output(33438)).toHaveTextContent("▤ log");
    expect(output(33438)).toHaveAttribute("title", "/Users/me/.agents/pg.log");
    expect(output(51002)).toHaveTextContent(/^unreadable$/);
    expect(output(51002)).toHaveAttribute(
      "title",
      "Output goes to a terminal outside bb (such as iTerm), which Undershell can't read.",
    );
    expect(output(62000)).toHaveAttribute(
      "title",
      "Standard output isn't a file, so there's no log to read.",
    );
  });

  it("SVC-39: a narrow table leaves out Machine, then Project, then Output's words; the Thread cell's hover says what's left out", async () => {
    let width = 900;
    const observers: { callback: ResizeObserverCallback; target: Element }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          observers.push({ callback: this.callback, target });
          this.callback([{ target, contentRect: { width } } as never], this as never);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const resize = (to: number) =>
      act(() => {
        width = to;
        for (const { callback, target } of observers)
          callback([{ target, contentRect: { width } } as never], {} as never);
      });
    await mountServices(servicesWorld(), servicesMachine(), { hosts: { host_2: remoteMachine() } });
    await screen.findByRole("table", { name: "Services" });
    const headers = () => screen.getAllByRole("columnheader").map((th) => th.textContent);
    const thread = () => row(33438).querySelectorAll("td")[2] as HTMLElement;
    expect(headers()).toEqual([
      "Port",
      "Program",
      "Thread",
      "Project",
      "Machine",
      "Output",
      "Up",
      "Actions",
    ]);
    const place = thread().getAttribute("title") ?? "";
    expect(place).toMatch(/^kai-platform › \S+$/);
    await resize(700);
    expect(headers()).toEqual(["Port", "Program", "Thread", "Project", "Output", "Up", "Actions"]);
    expect(thread().getAttribute("title")).toMatch(new RegExp(`^${place} · on \\S+`));
    await resize(600);
    expect(headers()).toEqual(["Port", "Program", "Thread", "Output", "Up", "Actions"]);
    await resize(500);
    const log = row(33438).querySelector<HTMLElement>("[data-output-kind]")!;
    expect(log).toHaveTextContent(/^▤$/);
    expect(log).toHaveAttribute("title", "log: /home/me/repo/.agents/api.log");
    for (const th of screen.getAllByRole("columnheader")) expect(th).toHaveClass("truncate");
  });

  it("SVC-39, LIVE-21: with one host, the Thread hover names the host once Project is left out, and a live server's mark alone still pulses", async () => {
    let width = 900;
    const observers: { callback: ResizeObserverCallback; target: Element }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          observers.push({ callback: this.callback, target });
          this.callback([{ target, contentRect: { width } } as never], this as never);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const resize = (to: number) =>
      act(() => {
        width = to;
        for (const { callback, target } of observers)
          callback([{ target, contentRect: { width } } as never], {} as never);
      });
    await mountServices(localWorld({ terminals: [{ id: "term_1", title: "hub vite :5174" }] }));
    await screen.findByRole("table", { name: "Services" });
    const thread = () => row(51000).querySelectorAll("td")[2] as HTMLElement;
    const place = thread().getAttribute("title") ?? "";
    expect(place).not.toContain(" · on ");
    await resize(600);
    expect(thread().getAttribute("title")).toMatch(new RegExp(`^${place} · on \\S+`));
    await resize(500);
    const live = row(51000).querySelector<HTMLElement>("[data-output-kind]")!;
    expect(live).toHaveTextContent(/^●$/);
    expect(live.querySelector("[data-live-dot]")).toHaveClass("us-pulse");
  });

  it("SVC-3: a server in a bb terminal has a row like any other", async () => {
    vi.setSystemTime(STARTED_AT + 2 * 3_600_000);
    await mountServices(localWorld({ terminals: [{ id: "term_1", title: "hub vite :5174" }] }));
    await screen.findByRole("table", { name: "Services" });
    const cells = (pid: number) =>
      within(row(pid))
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    // vite in a bb terminal, and Postgres started detached: the same columns, filled the same way.
    expect(cells(51000)).toEqual([":5174", "node", "main", "undershell", "live", "2h", ""]);
    expect(cells(33438)).toEqual([
      ":55400",
      "postgres",
      "Map all page URLs",
      "kai-platform",
      "▤ log",
      "2h",
      "",
    ]);
    expect(row(51000).getAttributeNames().sort()).toEqual(row(33438).getAttributeNames().sort());
    expect(row(51000)).not.toHaveTextContent(/terminal/i);
  });

  it("SVC-4: rows are ordered newest first by start time, then by lowest port, across environments", async () => {
    const m = servicesMachine();
    // Started with postgres (33438), on a lower port, in another environment.
    m.processes.push({
      pid: 61000,
      command: "node api.js",
      cwd: "/Users/me/repo",
      env: {},
      ports: [3000],
    });
    await mountServices(localWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    // vite 23:40:00, api 20:19:50, then 20:16:31 by port: :3000, :5174, :55400.
    expect(shownPids()).toEqual([51002, 48345, 61000, 51000, 33438]);
  });

  it("SVC-24: the program is the file name of the command's first word; hovering shows the full command line", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const program = within(row(33438)).getByText("postgres");
    expect(within(row(48345)).getAllByRole("cell")[1]).toHaveTextContent(/^node$/);
    fireEvent.focus(program);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "/opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400",
    );
  });

  it("SVC-31: a host that didn't answer gets one muted line under the title; the other hosts' rows stay", async () => {
    await mountServices(servicesWorld(), servicesMachine(), { hosts: { host_2: "offline" } });
    await screen.findByRole("table", { name: "Services" });
    const note = screen.getByText("lima-strata didn't answer; its servers aren't shown.");
    expect(note.closest("[data-host-notes]")).toHaveClass("text-[var(--subtle-foreground)]");
    expect(shownPids()).toEqual([51002, 48345, 51000, 33438]);
    expect(screen.getAllByText(/didn't answer/)).toHaveLength(1);
  });

  it("SVC-31: a host that answers with no servers shows nothing", async () => {
    await mountServices(servicesWorld());
    await screen.findByRole("table", { name: "Services" });
    const view = screen.getByRole("region", { name: "Services" });
    expect(view).not.toHaveTextContent("lima-strata");
    expect(view).not.toHaveTextContent("remote-box");
    expect(view.querySelector("[data-host-notes]")).toBeNull();
  });

  it("SVC-32: with one host with environments, the title reads Services on it, muted, and there is no Machine column", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const title = screen.getByRole("heading", { level: 2 });
    expect(title).toHaveTextContent(/^Services on desk-mac$/);
    const host = title.querySelector("[data-title-host]");
    expect(host).toHaveTextContent(/^desk-mac$/);
    expect(host).toHaveClass("text-[var(--subtle-foreground)]");
    expect(screen.queryByRole("columnheader", { name: "Machine" })).toBeNull();
  });

  it("SVC-32: when bb gives that host no name, the title says this machine", async () => {
    await mountServices(localWorld({ hosts: [] }));
    await screen.findByRole("table", { name: "Services" });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      /^Services on this machine$/,
    );
  });

  it("SVC-32, SVC-11: with several hosts with environments, the title is Services and a Machine column between Project and Up names each row's host", async () => {
    await mountServices(servicesWorld(), servicesMachine(), { hosts: { host_2: remoteMachine() } });
    await screen.findByRole("table", { name: "Services" });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Services$/);
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Port",
      "Program",
      "Thread",
      "Project",
      "Machine",
      "Output",
      "Up",
      "Actions",
    ]);
    // One table, newest first, across hosts; the same PID on two hosts is two rows.
    const rows = Array.from(table().querySelectorAll<HTMLElement>("[data-service-pid]"));
    expect(
      rows.map((r) => [r.dataset.servicePid, r.querySelector("[data-machine]")?.textContent]),
    ).toEqual([
      ["51002", "desk-mac"],
      ["48345", "desk-mac"],
      ["51000", "desk-mac"],
      ["33438", "lima-strata"],
      ["33438", "desk-mac"],
    ]);
  });

  it("SVC-15: the header shows the title and a find field; finding narrows rows by every word, the PID, thread and project included", async () => {
    const w = localWorld();
    // A word only the thread's title has.
    w.threads[0]!.title = "Map all page URLs for payments";
    await mountServices(w);
    await screen.findByRole("table", { name: "Services" });
    const view = screen.getByRole("region", { name: "Services" });
    expect(within(view).getByRole("heading", { name: /^Services/ })).toBeInTheDocument();
    expect(view).not.toHaveTextContent("running");
    const find = screen.getByRole("textbox", { name: "Find service" });
    fireEvent.change(find, { target: { value: "5540" } });
    expect(shownPids()).toEqual([48345, 33438]);
    fireEvent.change(find, { target: { value: "KAI postgres" } });
    expect(shownPids()).toEqual([33438]);
    // The environment's name, the PID, and the full command line.
    fireEvent.change(find, { target: { value: "main 51002" } });
    expect(shownPids()).toEqual([51002]);
    fireEvent.change(find, { target: { value: "apps/api" } });
    expect(shownPids()).toEqual([48345]);
    // The thread's title and the project's name.
    fireEvent.change(find, { target: { value: "PAYMENTS" } });
    expect(shownPids()).toEqual([48345, 33438]);
    fireEvent.change(find, { target: { value: "UNDERSHELL" } });
    expect(shownPids()).toEqual([51002, 51000]);
    fireEvent.change(find, { target: { value: "nginx" } });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("No service matches “nginx”.")).toBeInTheDocument();
  });

  it("SVC-15: with no process listed at all, a find says no service matches", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51000, 51002].includes(p.pid));
    await mountServices(localWorld(), m);
    await screen.findByText("No servers running on desk-mac.");
    fireEvent.change(screen.getByRole("textbox", { name: "Find service" }), {
      target: { value: "vite" },
    });
    expect(screen.getByText("No service matches “vite”.")).toBeVisible();
    expect(screen.queryByText(/No servers running/)).toBeNull();
  });

  it("SVC-17: with nothing listed, the page says no servers run on the one host and what it lists", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51000, 51002].includes(p.pid));
    await mountServices(localWorld(), m);
    expect(await screen.findByText("No servers running on desk-mac.")).toBeVisible();
    expect(screen.getByText(/listening on a port inside an environment's folder/)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("SVC-17: when bb gives this host no name, it is this machine", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51000, 51002].includes(p.pid));
    await mountServices(localWorld({ hosts: [{ id: "host_2", name: "lima-strata" }] }), m);
    expect(await screen.findByText("No servers running on this machine.")).toBeVisible();
  });

  it("SVC-17: with several hosts and nothing listed, the page says no servers are running", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51000, 51002].includes(p.pid));
    await mountServices(servicesWorld(), m);
    expect(await screen.findByText("No servers running.")).toBeVisible();
  });

  it("SVC-12: without lsof on a host, the page says detection is unavailable on it, by name, instead of an empty list", async () => {
    const m = servicesMachine();
    m.lsof = false;
    await mountServices(localWorld(), m);
    expect(
      await screen.findByText("Service detection is unavailable on desk-mac: lsof was not found."),
    ).toBeVisible();
    expect(screen.queryByText(/No servers running/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("SVC-12: a host without lsof is said by name while the other hosts' rows stay", async () => {
    const m = servicesMachine();
    m.lsof = false;
    await mountServices(servicesWorld(), m, { hosts: { host_2: remoteMachine() } });
    expect(
      await screen.findByText("Service detection is unavailable on desk-mac: lsof was not found."),
    ).toBeVisible();
    expect(shownPids()).toEqual([33438]);
  });

  it("SVC-34: Tab reaches the table, ↑ ↓ move focus, Enter or Space opens the drawer, which follows focus; Esc closes it and returns focus; / focuses find", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const rows = shownPids().map(row);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    const [r0, r1, r2] = rows as [HTMLElement, HTMLElement, HTMLElement];
    r0.focus();
    fireEvent.keyDown(r0, { key: "ArrowDown" });
    expect(document.activeElement).toBe(r1);
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
    fireEvent.keyDown(r1, { key: "Enter" });
    expect(r1).toHaveAttribute("data-selected");
    expect(drawer()).toBeInTheDocument();
    fireEvent.keyDown(r1, { key: "ArrowDown" });
    expect(document.activeElement).toBe(r2);
    expect(r2).toHaveAttribute("data-selected");
    within(drawer()).getByRole("button", { name: "Close log" }).focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
    expect(document.activeElement).toBe(r2);
    fireEvent.keyDown(r2, { key: " " });
    expect(drawer()).toBeInTheDocument();
    fireEvent.keyDown(r2, { key: "/" });
    const find = screen.getByRole("textbox", { name: "Find service" });
    expect(document.activeElement).toBe(find);
    expect(fireEvent.keyDown(find, { key: "/" })).toBe(true);
  });

  it("SVC-5, SVC-14: selecting a row opens a drawer with its ports, program, PID, uptime, project › environment, log file to copy, Open, Stop, the exact command line to copy, and the log tail; another row switches it; × closes it", async () => {
    vi.setSystemTime(STARTED_AT + 2 * 3_600_000);
    const { slot } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
    fireEvent.click(row(33438));
    expect(row(33438)).toHaveAttribute("data-selected");
    await waitFor(() =>
      expect(drawer().querySelector("[data-log]")).toHaveTextContent(
        "database system is ready to accept connections",
      ),
    );
    const header = drawer().querySelector<HTMLElement>("[data-drawer-header]")!;
    expect(header).toHaveTextContent(":55400");
    expect(header).toHaveTextContent("postgres");
    expect(header).toHaveTextContent("PID 33438");
    expect(header).toHaveTextContent("Up 2h");
    expect(header.querySelector("[data-place]")).toHaveTextContent(
      /^kai-platform › bb\/map-all-page-urls$/,
    );
    expect(header.querySelector("[data-service-set]")).toBeNull();
    // The exact command line, whole, wrapped, in monospace, selectable.
    const command = drawer().querySelector<HTMLElement>("[data-command]")!;
    expect(command.textContent).toBe("/opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400");
    expect(command).toHaveClass("whitespace-pre-wrap", "break-all", "font-mono", "select-text");
    expect(command).not.toHaveClass("truncate");
    const file = drawer().querySelector("[data-log-path]")!;
    expect(file).toHaveTextContent(/^pg\.log$/);
    expect(file).toHaveAttribute("title", "/Users/me/.agents/pg.log");
    expect(
      within(drawer()).getByRole("link", { name: "Open :55400 in a new tab" }),
    ).toHaveAttribute("href", "http://127.0.0.1:55400");
    expect(within(drawer()).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Copy log path" }));
    fireEvent.click(within(drawer()).getByRole("button", { name: "Copy command line" }));
    await waitFor(() =>
      expect(slot.inspection.experimental_clipboardWrites).toEqual([
        { text: "/Users/me/.agents/pg.log" },
        { text: "/opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400" },
      ]),
    );
    expect(drawer().querySelector("[data-log]")?.tagName).toBe("PRE");

    fireEvent.click(within(row(48345)).getAllByRole("cell")[4]!);
    await waitFor(() => expect(drawer()).toHaveTextContent("listening on :55401"));
    expect(screen.getAllByRole("region", { name: "Log" })).toHaveLength(1);
    expect(row(33438)).not.toHaveAttribute("data-selected");

    fireEvent.click(row(51002));
    expect(await within(drawer()).findByText("Output goes to its terminal.")).toBeVisible();

    fireEvent.click(within(drawer()).getByRole("button", { name: "Close log" }));
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
  });

  it("SVC-5, SVC-35: a process whose output goes to a terminal bb knows shows that terminal (LIVE-9); another terminal says its output goes there; other output that is not a file has no log file", async () => {
    const m = servicesMachine();
    m.processes.push({
      pid: 62000,
      command: "node quiet.js",
      cwd: "/Users/me/hub",
      stdout: { type: "CHR", path: "/dev/null" },
      env: {},
      ports: [6200],
    });
    await mountServices(localWorld({ terminals: [{ id: "term_1", title: "hub vite :5174" }] }), m);
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(51000));
    expect(await within(drawer()).findByRole("log", { name: "Live output" })).toBeVisible();
    expect(drawer().querySelector("[data-log]")).toBeNull();
    // A terminal bb doesn't know, or none: the plain line.
    fireEvent.click(row(51002));
    expect(await within(drawer()).findByText("Output goes to its terminal.")).toBeVisible();
    fireEvent.click(row(62000));
    expect(
      await within(drawer()).findByText(
        "This process has no log file: its standard output is not a file.",
      ),
    ).toBeVisible();
  });

  it("SVC-37: the Services drawer has the resize handle, and the height Commands set", async () => {
    localStorage.setItem(DRAWER_HEIGHT_STORAGE_KEY, "320");
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(33438));
    const grip = within(drawer()).getByRole("separator", { name: "Resize the output" });
    expect(drawer().style.getPropertyValue("--drawer-height")).toBe("320px");
    Object.defineProperty(drawer().parentElement, "clientHeight", {
      configurable: true,
      value: 900,
    });
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(drawer().style.getPropertyValue("--drawer-height")).toBe("344px");
    expect(localStorage.getItem(DRAWER_HEIGHT_STORAGE_KEY)).toBe("344");
  });

  it("SVC-36: the log tail wraps by default, with the Wrap toggle and choice Commands shares", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(33438));
    await waitFor(() => expect(drawer().querySelector("[data-log]")).not.toBeNull());
    expect(drawer().querySelector("[data-log]")).toHaveClass("whitespace-pre-wrap", "break-all");
    const toggle = within(drawer()).getByRole("button", { name: "Wrap lines" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(drawer().querySelector("[data-log]")).not.toHaveClass("whitespace-pre-wrap");
    expect(localStorage.getItem(WRAP_STORAGE_KEY)).toBe("false");
  });

  it("SVC-36: a choice made in Commands applies to the Services drawer", async () => {
    localStorage.setItem(WRAP_STORAGE_KEY, "false");
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(33438));
    await waitFor(() => expect(drawer().querySelector("[data-log]")).not.toBeNull());
    expect(drawer().querySelector("[data-log]")).toHaveClass("whitespace-pre");
    expect(drawer().querySelector("[data-log]")).not.toHaveClass("whitespace-pre-wrap");
  });

  it("SVC-5: the log is refreshed while shown and scrolled to the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { server } = await mountServices();
    await advance(0);
    fireEvent.click(row(33438));
    await advance(0);
    const pre = drawer().querySelector<HTMLElement>("[data-log]")!;
    Object.defineProperty(pre, "scrollHeight", { configurable: true, get: () => 900 });
    server.machine.files["/Users/me/.agents/pg.log"] += "LOG:  checkpoint starting\n";
    await advance(2_000);
    expect(pre).toHaveTextContent("checkpoint starting");
    expect(pre.scrollTop).toBe(900);
  });

  it("SVC-16: when the selected process is no longer listed, the drawer says it ended and keeps its log", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { server } = await mountServices();
    await advance(0);
    fireEvent.click(row(33438));
    await advance(0);
    expect(drawer()).toHaveTextContent("database system is ready");
    server.machine.processes = server.machine.processes.filter((p) => p.pid !== 33438);
    await advance(SERVICES_REFRESH_MS);
    expect(within(drawer()).getByRole("status")).toHaveTextContent("This process ended.");
    expect(drawer()).toHaveTextContent("database system is ready");
    expect(table().querySelector('[data-service-pid="33438"]')).toBeNull();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Close log" }));
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
  });

  it("SVC-6: each port is a link to http://127.0.0.1:<port> in a new tab; the drawer's Open does the same, with a menu for several ports", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const open = within(row(33438)).getByRole("link", { name: "Open :55400 in a new tab" });
    expect(open).toHaveAttribute("href", "http://127.0.0.1:55400");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", "noopener noreferrer");
    expect(
      within(row(51002))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["http://127.0.0.1:5173", "http://127.0.0.1:24678"]);
    // Opening a port does not select the row.
    fireEvent.click(open);
    expect(row(33438)).not.toHaveAttribute("data-selected");

    fireEvent.click(row(51002));
    const menu = await openMenu(within(drawer()).getByRole("button", { name: "Open" }));
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => [item.textContent, item.getAttribute("href")])).toEqual([
      ["Open :5173", "http://127.0.0.1:5173"],
      ["Open :24678", "http://127.0.0.1:24678"],
    ]);
    expect(items[0]).toHaveAttribute("target", "_blank");
  });

  it("SVC-6: another host's port opens through bb's shared-port tunnel: clicking routes it, then opens it in a new tab", async () => {
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    const { rpc, server } = await mountServices(servicesWorld(), servicesMachine(), {
      hosts: { host_2: remoteMachine() },
    });
    await screen.findByRole("table", { name: "Services" });
    const remote = Array.from(table().querySelectorAll<HTMLElement>("[data-service-pid]")).find(
      (r) => r.querySelector("[data-machine]")?.textContent === "lima-strata",
    )!;
    const link = within(remote).getByRole("link", { name: "Open :8080 in a new tab" });
    expect(link).toHaveAttribute("href", "https://lima-strata-gate--8080.getbb.app");
    expect(server.harness.sharedPortDeclarations).toEqual([]);
    fireEvent.click(link);
    await waitFor(() =>
      expect(opened).toHaveBeenCalledWith(
        "https://lima-strata-gate--8080.getbb.app",
        "_blank",
        "noopener,noreferrer",
      ),
    );
    expect(rpc["services.open"]).toHaveBeenCalledWith({
      hostId: "host_2",
      pid: 33438,
      startedAt: STARTED_AT,
      port: 8080,
    });
    expect(server.harness.sharedPortDeclarations).toEqual([{ hostId: "host_2", ports: [8080] }]);
    expect(remote).not.toHaveAttribute("data-selected");
  });

  it("SVC-6: when bb cannot tunnel to a host, its port is not a link and hovering says why; Copy port still works", async () => {
    const { slot } = await mountServices(servicesWorld(), servicesMachine(), {
      hosts: { host_2: remoteMachine() },
      tunnels: {},
    });
    await screen.findByRole("table", { name: "Services" });
    const remote = Array.from(table().querySelectorAll<HTMLElement>("[data-service-pid]")).find(
      (r) => r.querySelector("[data-machine]")?.textContent === "lima-strata",
    )!;
    expect(within(remote).queryByRole("link")).toBeNull();
    const port = within(remote).getByText(":8080");
    expect(port.getAttribute("title")).toMatch(/^bb can't open this host's ports here: /);
    const menu = await openMenu(within(remote).getByRole("button", { name: /^More actions for / }));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy port :8080" }));
    await waitFor(() =>
      expect(slot.inspection.experimental_clipboardWrites.at(-1)).toMatchObject({ text: "8080" }),
    );
  });

  it("SVC-7: a row's ⋯ menu copies the PID, the command line, or a port, and offers Stop…", async () => {
    const { slot } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const copyFrom = async (name: string) => {
      const menu = await rowMenu(51002);
      fireEvent.click(within(menu).getByRole("menuitem", { name }));
    };
    const menu = await rowMenu(51002);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Copy PID", "Copy command line", "Copy port :5173", "Copy port :24678", "Stop…"]);
    fireEvent.keyDown(menu, { key: "Escape" });
    await copyFrom("Copy PID");
    await copyFrom("Copy command line");
    await copyFrom("Copy port :24678");
    await waitFor(() =>
      expect(slot.inspection.experimental_clipboardWrites).toEqual([
        { text: "51002" },
        { text: "node node_modules/.bin/vite" },
        { text: "24678" },
      ]),
    );
    // Copying does not select the row.
    expect(row(51002)).not.toHaveAttribute("data-selected");
  });

  it("SVC-8, SVC-19: Stop asks first, saying how many processes it signals, then sends SIGTERM", async () => {
    const { server } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    await stopFromRow(48345);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Sends SIGTERM to 3 processes");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "npm run dev",
      "npm exec tsx watch apps/api/src/main.ts",
      "/usr/local/bin/node apps/api/src/main.ts",
    ]);
    expect(server.kills).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(server.kills).toEqual([]);

    // From the drawer.
    fireEvent.click(row(33438));
    fireEvent.click(within(drawer()).getByRole("button", { name: "Stop" }));
    const again = await screen.findByRole("dialog");
    expect(again).toHaveTextContent("Sends SIGTERM to 1 process: PID 33438");
    fireEvent.click(within(again).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(server.kills).toEqual([{ target: -33438, signal: "SIGTERM" }]));
    await waitFor(() => expect(table().querySelector('[data-service-pid="33438"]')).toBeNull());
  });

  it("SVC-19: when the group changed after the confirmation, Stop signals nothing and refreshes", async () => {
    const { server, rpc } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    await stopFromRow(48345);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Sends SIGTERM to 3 processes");
    server.machine.processes.push({ pid: 48373, pgid: 48263, command: "esbuild --service" });
    const before = listCalls(rpc);
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(listCalls(rpc)).toBeGreaterThan(before));
    expect(server.kills).toEqual([]);
  });

  it("SVC-8: a process that changed since the scan is not signalled; the page says so and refreshes", async () => {
    const { server, rpc } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const before = listCalls(rpc);
    server.machine.processes.find((p) => p.pid === 33438)!.start = "Sun Oct 18 09:00:00 2026";
    await stopFromRow(33438);
    await waitFor(() => expect(listCalls(rpc)).toBeGreaterThan(before));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.kills).toEqual([]);
  });

  it("SVC-9: after Stop the row says Stopping…; still alive 5 seconds later, the row and drawer offer Force stop, which sends SIGKILL, even once its port is closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const m = servicesMachine();
    m.processes.find((p) => p.pid === 33438)!.ignoresTerm = true;
    const { server } = await mountServices(localWorld(), m);
    await advance(0);
    fireEvent.click(row(33438));
    await advance(0);
    fireEvent.click(within(drawer()).getByRole("button", { name: "Stop" }));
    await advance(0);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await advance(0);
    expect(server.kills).toEqual([{ target: -33438, signal: "SIGTERM" }]);
    // Shutting down, it closed its port but still runs.
    server.machine.processes.find((p) => p.pid === 33438)!.ports = [];
    expect(within(row(33438)).getAllByRole("cell")[5]).toHaveTextContent("Stopping…");
    expect(within(row(33438)).queryByRole("button", { name: "Force stop" })).toBeNull();
    await advance(FORCE_STOP_AFTER_MS);
    expect(within(drawer()).getByRole("button", { name: "Force stop" })).toBeInTheDocument();
    expect(within(drawer()).queryByRole("button", { name: "Stop" })).toBeNull();
    fireEvent.click(within(row(33438)).getByRole("button", { name: "Force stop" }));
    await advance(0);
    expect(server.kills.at(-1)).toEqual({ target: -33438, signal: "SIGKILL" });
    await advance(0);
    expect(table().querySelector('[data-service-pid="33438"]')).toBeNull();
  });

  it("SVC-10: 5 seconds while the Services view shows, nothing while hidden or once the page is left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { rpc, slot } = await mountServices();
    await advance(0);
    expect(listCalls(rpc)).toBe(1);
    await advance(SERVICES_REFRESH_MS - 1);
    expect(listCalls(rpc)).toBe(1);
    await advance(1);
    expect(listCalls(rpc)).toBe(2);
    visibility = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(SERVICES_REFRESH_MS * 4);
    expect(listCalls(rpc)).toBe(2);
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(0);
    expect(listCalls(rpc)).toBe(3);
    // Leaving the page stops it.
    slot.lifecycle.unmount();
    await advance(SERVICES_REFRESH_MS * 4);
    expect(listCalls(rpc)).toBe(3);
  });

  it("SVC-10: while the Services view is not shown, the title bar's count every 30 seconds, nothing while hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const rpc = { call: vi.fn(async () => ({ available: true, groups: [] }) as any) };
    const store = new ServicesStore();
    const { rerender, unmount } = renderHook(
      ({ visible }) => useServicesPolling(rpc as any, store, visible, false),
      { initialProps: { visible: true } },
    );
    await advance(0);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    await advance(SERVICES_REFRESH_MS * 2);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    await advance(COUNT_REFRESH_MS - SERVICES_REFRESH_MS * 2);
    expect(rpc.call).toHaveBeenCalledTimes(2);
    rerender({ visible: false });
    await advance(COUNT_REFRESH_MS * 2);
    expect(rpc.call).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("SVC-21: the URL carries no view nor row; the view opens with nothing selected, and selecting adds no history entry", async () => {
    const { slot } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    expect(table().querySelector("[data-selected]")).toBeNull();
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
    fireEvent.click(row(33438));
    fireEvent.click(row(51002));
    expect(table().querySelector("[data-selected]")).not.toBeNull();
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("SVC-21: a reload opens the view with nothing selected and the drawer closed", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(33438));
    cleanup();
    // A reload starts a new app, with a new SDK.
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    expect(table().querySelector("[data-selected]")).toBeNull();
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
  });
});

describe("services page: agent service records", () => {
  const connect = () => screen.getByRole("region", { name: "Connect" });
  const header = () => drawer().querySelector<HTMLElement>("[data-drawer-header]")!;

  it("SVC-25: a set has no row of its own and keeps the rows' order; its title shows on hovering the program and in the drawer header, its case beside it", async () => {
    const m = labelledMachine();
    m.processes.push({
      pid: 60001,
      command: "node other.js",
      cwd: WORKTREE,
      env: {},
      ports: [3000],
    });
    await mountServices(localWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    // Newest first; the unlabelled :3000 and :5174 sit between the set's rows.
    expect(shownPids()).toEqual([51002, 48345, 60001, 51000, 33438]);
    expect(within(table()).getAllByRole("row")).toHaveLength(6);
    expect(table()).not.toHaveTextContent("multi-org");
    fireEvent.focus(within(row(33438)).getAllByRole("cell")[1]!.querySelector("button")!);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("kai-platform — multi-org access case");
    expect(tooltip).toHaveTextContent(
      "(adi@strata.co.jp is platform admin, writer at Demo AM Co, read-only at Contoso)",
    );
    expect(tooltip).toHaveTextContent(
      "/opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400",
    );
    fireEvent.click(row(33438));
    const set = header().querySelector("[data-service-set]");
    expect(set).toHaveTextContent(
      "kai-platform — multi-org access case(adi@strata.co.jp is platform admin, writer at Demo AM Co, read-only at Contoso)",
    );
    // A row in no set has none.
    fireEvent.click(row(60001));
    expect(header().querySelector("[data-service-set]")).toBeNull();
  });

  it("SVC-25, SVC-27: when the record cannot be read, the set's title is the name of the folder holding it", async () => {
    await mountServices(localWorld(), labelledMachine(null));
    await screen.findByRole("table", { name: "Services" });
    expect(within(table()).getAllByRole("row")).toHaveLength(5);
    fireEvent.click(row(48345));
    expect(header().querySelector("[data-service-set]")).toHaveTextContent(
      /^20261017-201623-d32d$/,
    );
  });

  it("SVC-26: a labelled row shows its name in the Program column with the program after it, muted; hovering still shows the command line", async () => {
    await mountServices(localWorld(), labelledMachine());
    await screen.findByRole("table", { name: "Services" });
    const program = within(row(48345)).getAllByRole("cell")[1]!;
    expect(program).toHaveTextContent(/^api node$/);
    expect(program.querySelector("[data-service-name]")).toHaveTextContent(/^api$/);
    expect(within(program).getByText("node")).toHaveClass("text-[var(--subtle-foreground)]");
    fireEvent.focus(within(program).getByRole("button"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "/usr/local/bin/node apps/api/src/main.ts",
    );
    // Unlabelled rows are as before.
    expect(within(row(51002)).getAllByRole("cell")[1]).toHaveTextContent(/^node$/);
    fireEvent.click(row(48345));
    expect(drawer().querySelector("[data-drawer-header]")).toHaveTextContent(":55401api node");
  });

  it("SVC-15: find also matches a service's name and its set's title and case", async () => {
    const m = labelledMachine();
    const api = m.processes.find((p) => p.pid === 48345)!;
    api.env = { ...api.env, AGENT_SERVICE_NAME: "backend" };
    await mountServices(localWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    const find = screen.getByRole("textbox", { name: "Find service" });
    fireEvent.change(find, { target: { value: "BACKEND" } });
    expect(shownPids()).toEqual([48345]);
    fireEvent.change(find, { target: { value: "multi-org" } });
    expect(shownPids()).toEqual([48345, 33438]);
    fireEvent.change(find, { target: { value: "contoso backend" } });
    expect(shownPids()).toEqual([48345]);
  });

  it("SVC-15, SVC-27: find matches the folder name shown as an unreadable record's set title", async () => {
    await mountServices(localWorld(), labelledMachine(null));
    await screen.findByRole("table", { name: "Services" });
    const find = screen.getByRole("textbox", { name: "Find service" });
    fireEvent.change(find, { target: { value: "20261017-201623-d32d" } });
    expect(shownPids()).toEqual([48345, 33438]);
  });

  it("SVC-28: selecting a labelled row shows Connect: its entry's URLs with their labels and the set's credentials with label and username; copy gives full values", async () => {
    const { slot } = await mountServices(localWorld(), labelledMachine());
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(33438));
    await waitFor(() => expect(connect()).toBeInTheDocument());
    const urls = Array.from(connect().querySelectorAll("[data-connect-url]"));
    expect(urls.map((entry) => entry.textContent)).toEqual([
      expect.stringContaining("Superuserpostgres://postgres@127.0.0.1:55400/kai_platform"),
      expect.stringContaining("App rolepostgres://kai_app:••••@127.0.0.1:55400/kai_platform"),
    ]);
    const login = connect().querySelector("[data-connect-credential]")!;
    expect(login).toHaveTextContent("Case login");
    expect(login).toHaveTextContent("adi@strata.co.jp");
    fireEvent.click(within(connect()).getByRole("button", { name: "Copy App role URL" }));
    fireEvent.click(within(connect()).getByRole("button", { name: "Copy Case login username" }));
    fireEvent.click(within(connect()).getByRole("button", { name: "Copy Case login secret" }));
    await waitFor(() =>
      expect(slot.inspection.experimental_clipboardWrites).toEqual([
        { text: "postgres://kai_app:kai_app_dev@127.0.0.1:55400/kai_platform" },
        { text: "adi@strata.co.jp" },
        { text: "abcd1234" },
      ]),
    );
    // Another row: its own entry, the same set's credentials.
    fireEvent.click(row(48345));
    await waitFor(() => expect(connect().querySelectorAll("[data-connect-url]")).toHaveLength(1));
    expect(connect()).toHaveTextContent("Apphttp://127.0.0.1:55401");
    expect(connect()).toHaveTextContent("Case login");
  });

  it("SVC-28: no Connect section for an unlabelled row, an unreadable record, or a name with no entry", async () => {
    const m = labelledMachine(
      JSON.stringify(recordJson({ services: [{ name: "api", urls: [] }] })),
    );
    const { rpc } = await mountServices(localWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(51002));
    await within(drawer()).findByText("Output goes to its terminal.");
    expect(rpc["services.connect"]).not.toHaveBeenCalled();
    // postgres has no entry.
    fireEvent.click(row(33438));
    await waitFor(() => expect(rpc["services.connect"]).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Connect" })).toBeNull();
    // api has an entry, and the set's credentials.
    fireEvent.click(row(48345));
    await waitFor(() => expect(connect()).toHaveTextContent("Case login"));
  });

  it("SVC-29: secrets and URL passwords show as •••• until Show, in the drawer only; copying gives the full value", async () => {
    const { slot, page } = await mountServices(localWorld(), labelledMachine());
    await screen.findByRole("table", { name: "Services" });
    expect(document.body).not.toHaveTextContent("abcd1234");
    fireEvent.click(row(33438));
    await waitFor(() => expect(connect()).toBeInTheDocument());
    expect(page.slot.container).not.toHaveTextContent("kai_app_dev");
    expect(page.slot.container).not.toHaveTextContent("abcd1234");
    const secret = connect().querySelector("[data-secret]")!;
    expect(secret).toHaveTextContent(/^••••$/);
    fireEvent.click(within(connect()).getByRole("button", { name: "Show Case login" }));
    expect(secret).toHaveTextContent(/^abcd1234$/);
    expect(connect()).not.toHaveTextContent("kai_app_dev");
    fireEvent.click(within(connect()).getByRole("button", { name: "Show App role" }));
    expect(connect()).toHaveTextContent(
      "postgres://kai_app:kai_app_dev@127.0.0.1:55400/kai_platform",
    );
    fireEvent.click(within(connect()).getByRole("button", { name: "Hide Case login" }));
    expect(secret).toHaveTextContent(/^••••$/);
    fireEvent.click(within(connect()).getByRole("button", { name: "Copy Case login secret" }));
    await waitFor(() =>
      expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: "abcd1234" }]),
    );
    // Another row starts masked again.
    fireEvent.click(row(48345));
    await waitFor(() => expect(connect().querySelector("[data-secret]")).toHaveTextContent("••••"));
  });

  it("SVC-29: only http(s) URLs on 127.0.0.1, localhost or ::1 are links, opening in a new tab; others are copy-only", async () => {
    const urls = [
      { label: "App", url: "http://127.0.0.1:55401" },
      { label: "Secure", url: "https://localhost:8443/admin" },
      { label: "Six", url: "http://[::1]:8080/" },
      { label: "Basic", url: "http://admin:pw@localhost:9000/" },
      { label: "Remote", url: "http://example.com/" },
      { label: "Lookalike", url: "http://127.0.0.1.example.com/" },
      { label: "FTP", url: "ftp://127.0.0.1/" },
      { label: "Script", url: "javascript:alert(1)" },
      { label: "Database", url: "postgres://127.0.0.1:55400/kai" },
    ];
    const record = recordJson({ services: [{ name: "api", urls }] });
    await mountServices(localWorld(), labelledMachine(JSON.stringify(record)));
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(48345));
    await waitFor(() => expect(connect()).toBeInTheDocument());
    const links = within(connect()).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "http://127.0.0.1:55401/",
      "https://localhost:8443/admin",
      "http://[::1]:8080/",
      // Masked, the link carries no password either.
      "http://admin@localhost:9000/",
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    fireEvent.click(within(connect()).getByRole("button", { name: "Show Basic" }));
    expect(
      within(connect()).getByRole("link", { name: "http://admin:pw@localhost:9000/" }),
    ).toHaveAttribute("href", "http://admin:pw@localhost:9000/");
    // Copy-only: shown, with a copy action, not a link.
    for (const label of ["Remote", "Lookalike", "FTP", "Script", "Database"]) {
      expect(within(connect()).getByRole("button", { name: `Copy ${label} URL` })).toBeVisible();
    }
    expect(connect()).toHaveTextContent("javascript:alert(1)");
  });

  it("SVC-29: record strings are shown as plain text", async () => {
    const markup = '<img src=x onerror="window.hacked=1">';
    const record = recordJson({
      title: `<b>bold</b> ${markup}`,
      case: markup,
      credentials: [{ label: `<i>${markup}</i>`, username: markup, secret: markup }],
      services: [{ name: "api", urls: [{ label: markup, url: `http://127.0.0.1:1/${markup}` }] }],
    });
    await mountServices(localWorld(), labelledMachine(JSON.stringify(record)));
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(48345));
    await waitFor(() => expect(connect()).toBeInTheDocument());
    expect(header()).toHaveTextContent(`<b>bold</b> ${markup}`);
    expect(header()).toHaveTextContent(`(${markup})`);
    expect(connect()).toHaveTextContent(`<i>${markup}</i>`);
    for (const shown of [table(), header(), connect()]) {
      expect(shown.querySelector("img, b:not(.font-normal), i")).toBeNull();
    }
    expect(document.querySelector("img")).toBeNull();
    expect((window as { hacked?: number }).hacked).toBeUndefined();
  });
});

describe("services page: live output", () => {
  it("LIVE-9, SVC-35: a server in a bb terminal streams that terminal's output in the drawer, with Open terminal", async () => {
    const w = localWorld({
      terminals: [{ id: "term_1", title: "hub vite :5174" }],
      terminalOutput: { term_1: ["\x1b[32mVITE\x1b[0m ready in 412 ms\r\n"] },
    });
    const { slot } = await mountServices(w);
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(51000));
    const output = await within(drawer()).findByRole("log", { name: "Live output" });
    await waitFor(() => expect(output).toHaveTextContent("VITE ready in 412 ms"));
    w.terminalOutput?.term_1?.push("[vite] hmr update /src/App.tsx\r\n");
    await waitFor(() => expect(output).toHaveTextContent("hmr update /src/App.tsx"));
    // Its header says the output is live, in the pill, where a log file's name would be.
    const header = drawer().querySelector<HTMLElement>("[data-drawer-header]")!;
    expect(header.querySelector("[data-live-pill]")).toHaveTextContent(
      "live · terminal “hub vite :5174”",
    );
    fireEvent.click(within(drawer()).getByRole("button", { name: "Open terminal" }));
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "experimental_openTerminal",
      options: { terminalId: "term_1" },
    });
    // A detached server keeps its log file's tail.
    fireEvent.click(row(33438));
    await waitFor(() => expect(drawer().querySelector("[data-log]")).not.toBeNull());
    expect(within(drawer()).queryByRole("log", { name: "Live output" })).toBeNull();
    expect(within(drawer()).queryByRole("button", { name: "Open terminal" })).toBeNull();
  });
});
