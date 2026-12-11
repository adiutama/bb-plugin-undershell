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
import { ServicesStore } from "../lib/services-store";
import type { World } from "./fixtures/fake-bb";
import { type Machine, STARTED_AT } from "./fixtures/fake-host";
import { loadApp, mountPage, openMenu } from "./fixtures/page";
import {
  disposeServers,
  labelledMachine,
  recordJson,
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
] as const;

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await disposeServers();
});

/** The title bar (SVC-1). */
const titleBar = () => screen.getByTestId("title-bar");

/** The plugin's page and its title bar over a server running on `m`, its RPC wired through. */
async function mountServices(w: World = servicesWorld(), m: Machine = servicesMachine()) {
  const server = await startServer(w, m);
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
  it("SVC-1: the plugin's page shows the Services view, its only view", async () => {
    const app = await loadApp();
    expect(app.navPanels.map((p) => p.id)).toEqual(["services"]);
    await mountServices();
    expect(await screen.findByRole("table", { name: "Services" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Environments" })).toBeNull();
  });

  it("SVC-1: the title bar shows the number of listed services", async () => {
    await mountServices();
    await waitFor(() => expect(titleBar()).toHaveTextContent("3 running"));
  });

  it("SVC-1: with no listed service, the title bar shows no count", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51002].includes(p.pid));
    const { rpc } = await mountServices(servicesWorld(), m);
    await waitFor(() => expect(listCalls(rpc)).toBe(1));
    await act(async () => {});
    expect(titleBar()).toBeEmptyDOMElement();
  });

  it("SVC-4, SVC-24: one full-width table with Port, Program, Thread, Project, Up, and a ⋯ menu; a row per process, no PID column, no header rows", async () => {
    vi.setSystemTime(STARTED_AT + 2 * 3_600_000);
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const headers = within(table())
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    expect(headers).toEqual(["Port", "Program", "Thread", "Project", "Up", "Actions"]);
    expect(table()).toHaveClass("w-full");
    expect(table().querySelectorAll("tbody")).toHaveLength(1);
    const vite = within(row(51002)).getAllByRole("cell");
    expect(vite).toHaveLength(6);
    expect(vite[0]).toHaveTextContent(":5173 :24678");
    expect(vite[1]).toHaveTextContent(/^node$/);
    expect(vite[3]).toHaveTextContent(/^undershell$/);
    expect(row(51002)).not.toHaveTextContent("51002");
    const up = within(row(33438)).getAllByRole("cell")[4]!;
    expect(up).toHaveTextContent("2h");
    expect(up).toHaveClass("text-right");
    expect(within(row(33438)).getAllByRole("cell")[3]).toHaveTextContent(/^kai-platform$/);
    expect(
      within(row(33438)).getByRole("button", { name: /^More actions for / }),
    ).toBeInTheDocument();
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
    await mountServices(servicesWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    // vite 23:40:00, api 20:19:50, then 20:16:31 by port: :3000 before :55400.
    expect(shownPids()).toEqual([51002, 48345, 61000, 33438]);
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

  it("SVC-31: environments on another host are never shown: no row, line, list or count, a find included", async () => {
    const w = servicesWorld();
    w.environments.push({
      id: "env_remote_2",
      projectId: "proj_2",
      name: null,
      branchName: "feat/remote-two",
      path: "/home/me/hub",
      hostId: "host_2",
      status: "ready",
    });
    await mountServices(w);
    await screen.findByRole("table", { name: "Services" });
    const view = screen.getByRole("region", { name: "Services" });
    expect(shownPids()).toEqual([51002, 48345, 33438]);
    for (const text of ["remote-box", "feat/remote-two", "lima-strata", "Not checked"]) {
      expect(view).not.toHaveTextContent(text);
    }
    // No disclosure: only the ⋯ menus expand.
    expect(view.querySelector("[aria-expanded]:not([aria-haspopup])")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Find service" }), {
      target: { value: "remote" },
    });
    expect(screen.getByText("No service on desk-mac matches “remote”.")).toBeVisible();
    expect(view).not.toHaveTextContent("lima-strata");
    expect(view).not.toHaveTextContent("remote-box");
  });

  it("SVC-31, SVC-17: with nothing listed here, only the message shows, nothing about other hosts", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51002].includes(p.pid));
    await mountServices(servicesWorld(), m);
    await screen.findByText("No servers running on desk-mac.");
    const view = screen.getByRole("region", { name: "Services" });
    expect(view).not.toHaveTextContent("lima-strata");
    expect(view).not.toHaveTextContent("Not checked");
  });

  it("SVC-32: once a scan ran, the title reads Services on this host, the host muted", async () => {
    await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const title = screen.getByRole("heading", { level: 2 });
    expect(title).toHaveTextContent(/^Services on desk-mac$/);
    const host = title.querySelector("[data-title-host]");
    expect(host).toHaveTextContent(/^desk-mac$/);
    expect(host).toHaveClass("text-[var(--subtle-foreground)]");
    expect(screen.queryByText(/is checked/)).toBeNull();
  });

  it("SVC-32: when bb gives this host no name, the title says this machine", async () => {
    await mountServices(servicesWorld({ hosts: [] }));
    await screen.findByRole("table", { name: "Services" });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      /^Services on this machine$/,
    );
  });

  it("SVC-32: the title is just Services when bb's host is unknown or detection is unavailable", async () => {
    await mountServices(servicesWorld({ localHostId: null }));
    await screen.findByText(
      "Could not tell which machine bb runs on, so no environment was checked.",
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Services$/);
    cleanup();
    const m = servicesMachine();
    m.lsof = false;
    await mountServices(servicesWorld(), m);
    await screen.findByText(
      "Service detection is unavailable on this machine: lsof was not found.",
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Services$/);
  });

  it("SVC-18, SVC-14: a known starting thread is a link that opens the thread without selecting the row; otherwise the environment's name, muted, no link; hovering shows project › environment", async () => {
    const { slot } = await mountServices();
    await screen.findByRole("table", { name: "Services" });
    const byThread = within(row(48345)).getAllByRole("cell")[2]!;
    expect(byThread).toHaveAttribute("title", "kai-platform › bb/map-all-page-urls");
    fireEvent.click(within(byThread).getByRole("button", { name: "Map all page URLs" }));
    expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
      method: "toThread",
      threadId: "thr_map",
    });
    expect(row(48345)).not.toHaveAttribute("data-selected");
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
    // No thread: the environment's name, muted, and nothing to click.
    const byHand = within(row(51002)).getAllByRole("cell")[2]!;
    expect(byHand).toHaveTextContent(/^main$/);
    expect(within(byHand).getByText("main")).toHaveClass("text-[var(--subtle-foreground)]");
    expect(within(byHand).queryByRole("button")).toBeNull();
    expect(within(byHand).queryByRole("link")).toBeNull();
    expect(byHand).toHaveAttribute("title", "undershell › main");
  });

  it("SVC-15: the header shows the title and a find field; finding narrows rows by every word, the PID, thread and project included", async () => {
    const w = servicesWorld();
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
    expect(shownPids()).toEqual([51002]);
    fireEvent.change(find, { target: { value: "nginx" } });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("No service on desk-mac matches “nginx”.")).toBeInTheDocument();
  });

  it("SVC-15: with no process listed at all, a find says no service on this host matches", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51002].includes(p.pid));
    await mountServices(servicesWorld(), m);
    await screen.findByText("No servers running on desk-mac.");
    fireEvent.change(screen.getByRole("textbox", { name: "Find service" }), {
      target: { value: "vite" },
    });
    expect(screen.getByText("No service on desk-mac matches “vite”.")).toBeVisible();
    expect(screen.queryByText(/No servers running/)).toBeNull();
  });

  it("SVC-15, SVC-11: when bb does not say which host it runs on, a find shows SVC-11's message", async () => {
    await mountServices(servicesWorld({ localHostId: null }));
    await screen.findByText(
      "Could not tell which machine bb runs on, so no environment was checked.",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Find service" }), {
      target: { value: "remote" },
    });
    expect(
      screen.getByText("Could not tell which machine bb runs on, so no environment was checked."),
    ).toBeVisible();
    expect(screen.queryByText(/matches/)).toBeNull();
  });

  it("SVC-17: with nothing listed, the page says no servers run on this host and what it lists", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51002].includes(p.pid));
    const w = servicesWorld();
    w.environments = w.environments.filter((env) => env.id !== "env_remote");
    await mountServices(w, m);
    expect(await screen.findByText("No servers running on desk-mac.")).toBeVisible();
    expect(screen.getByText(/listening on a port inside an environment's folder/)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("SVC-17: when bb gives this host no name, it is this machine", async () => {
    const m = servicesMachine();
    m.processes = m.processes.filter((p) => ![48345, 33438, 51002].includes(p.pid));
    await mountServices(servicesWorld({ hosts: [{ id: "host_2", name: "lima-strata" }] }), m);
    expect(await screen.findByText("No servers running on this machine.")).toBeVisible();
  });

  it("SVC-11, SVC-31: when bb's own machine cannot be told, the page says no environment was checked, and nothing else", async () => {
    await mountServices(servicesWorld({ localHostId: null }));
    expect(
      await screen.findByText(
        "Could not tell which machine bb runs on, so no environment was checked.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/No servers running/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/remote-box|lima-strata/)).toBeNull();
  });

  it("SVC-12: without lsof the page says detection is unavailable instead of an empty list", async () => {
    const m = servicesMachine();
    m.lsof = false;
    await mountServices(servicesWorld(), m);
    expect(
      await screen.findByText(
        "Service detection is unavailable on this machine: lsof was not found.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/No servers running/)).toBeNull();
  });

  it("SVC-12, SVC-11: without lsof and without bb's host, the page says both, with no table", async () => {
    const m = servicesMachine();
    m.lsof = false;
    await mountServices(servicesWorld({ localHostId: null }), m);
    expect(
      await screen.findByText(
        "Service detection is unavailable on this machine: lsof was not found.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText("Could not tell which machine bb runs on, so no environment was checked."),
    ).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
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
    expect(
      await within(drawer()).findByText(
        "This process has no log file: its standard output is not a file.",
      ),
    ).toBeVisible();

    fireEvent.click(within(drawer()).getByRole("button", { name: "Close log" }));
    expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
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
    const { server } = await mountServices(servicesWorld(), m);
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
    expect(within(row(33438)).getAllByRole("cell")[4]).toHaveTextContent("Stopping…");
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
    await mountServices(servicesWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    // Newest first; the unlabelled :3000 sits between the set's rows.
    expect(shownPids()).toEqual([51002, 48345, 60001, 33438]);
    expect(within(table()).getAllByRole("row")).toHaveLength(5);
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
    await mountServices(servicesWorld(), labelledMachine(null));
    await screen.findByRole("table", { name: "Services" });
    expect(within(table()).getAllByRole("row")).toHaveLength(4);
    fireEvent.click(row(48345));
    expect(header().querySelector("[data-service-set]")).toHaveTextContent(
      /^20261017-201623-d32d$/,
    );
  });

  it("SVC-26: a labelled row shows its name in the Program column with the program after it, muted; hovering still shows the command line", async () => {
    await mountServices(servicesWorld(), labelledMachine());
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
    await mountServices(servicesWorld(), m);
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
    await mountServices(servicesWorld(), labelledMachine(null));
    await screen.findByRole("table", { name: "Services" });
    const find = screen.getByRole("textbox", { name: "Find service" });
    fireEvent.change(find, { target: { value: "20261017-201623-d32d" } });
    expect(shownPids()).toEqual([48345, 33438]);
  });

  it("SVC-28: selecting a labelled row shows Connect: its entry's URLs with their labels and the set's credentials with label and username; copy gives full values", async () => {
    const { slot } = await mountServices(servicesWorld(), labelledMachine());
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
    const { rpc } = await mountServices(servicesWorld(), m);
    await screen.findByRole("table", { name: "Services" });
    fireEvent.click(row(51002));
    await within(drawer()).findByText(/has no log file/);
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
    const { slot, page } = await mountServices(servicesWorld(), labelledMachine());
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
    await mountServices(servicesWorld(), labelledMachine(JSON.stringify(record)));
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
    await mountServices(servicesWorld(), labelledMachine(JSON.stringify(record)));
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
