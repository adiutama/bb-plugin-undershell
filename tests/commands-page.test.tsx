// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS_SYNC_MS } from "../components/commands-page";
import { PULSE_MS } from "../hooks/useMotion";
import { COMMANDS_WINDOW_MS, type CommandsSyncInput } from "../lib/commands-contract";
import { runCommandOf, unwrapCommand } from "../lib/commands-item";
import { formatTime } from "../lib/commands-view";
import { SANDBOXED } from "../lib/live-commands";
import { LIVE_TERMINALS_MS } from "../lib/live-output";
import { VIEW_STORAGE_KEY } from "../lib/view-store";
import {
  commandsWorld,
  DAY,
  deferred,
  disposeCommands,
  NOW,
  ran,
  request,
  SINCE,
  startCommands,
} from "./fixtures/commands-world";
import { thread, world } from "./fixtures/fake-bb";
import { commandRow, commandThread, FakeCommands } from "./fixtures/fake-commands";
import { mountPage } from "./fixtures/page";

/** CMD-6: bb's UrlLink, recording each link it renders and each one followed. */
const links = vi.hoisted(() => ({ opened: [] as string[], rendered: [] as string[] }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  return {
    ...actual,
    UrlLink: ({ href, ...props }: { href: string } & Record<string, unknown>) => {
      links.rendered.push(href);
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault();
            links.opened.push(href);
          }}
        />
      );
    },
  };
});

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  localStorage.clear();
  links.opened = [];
  links.rendered = [];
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
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: false });
});

afterEach(async () => {
  cleanup();
  await disposeCommands();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lets fake timers run `ms` ahead, settling the RPC promises they start. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const MIN = 60 * 1000;

/** Two projects, three threads, a handful of commands over the last hour. */
function sample(): FakeCommands {
  return new FakeCommands(
    [
      commandThread({ id: "thr_1", title: "Fold other-machine rows" }),
      commandThread({
        id: "thr_2",
        title: "Map all page URLs",
        projectId: "proj_2",
        projectName: "undershell",
        environmentId: "env_b",
        environmentName: "bb/map-urls",
        environmentPath: "/Users/me/w/undershell",
      }),
      commandThread({
        id: "thr_3",
        title: "Side chat",
        environmentId: "env_c",
        environmentName: "review",
      }),
    ],
    [
      commandRow({ itemId: "c1", createdAt: NOW - 40 * MIN, command: "npm run check" }),
      commandRow({
        itemId: "c2",
        threadId: "thr_2",
        createdAt: NOW - 30 * MIN,
        command: "pnpm test apps/api",
        folder: "/Users/me/w/undershell",
        outcome: { kind: "exit", code: 1 },
      }),
      commandRow({
        itemId: "c3",
        createdAt: NOW - 20 * MIN,
        command: "bun dev",
        outcome: { kind: "running" },
        durationMs: null,
      }),
      commandRow({
        itemId: "c4",
        threadId: "thr_3",
        createdAt: NOW - 10 * MIN,
        command: "git diff docs/specs/services.md",
        folder: null,
      }),
    ],
  );
}

async function mountCommands(fake: FakeCommands = sample()) {
  const page = await mountPage(world(), fake.rpc);
  await advance(5);
  return { ...page, fake };
}

/** Opens a menu from its trigger with the keyboard, as Radix expects in jsdom. */
async function openMenu(trigger: HTMLElement) {
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  await advance(5);
  return screen.getByRole("menu");
}

const table = () => screen.getByRole("table", { name: "Commands" });
/** CMD-26: a drawer never resized: 42% of the view, between 150 px and the view less 150 px. */
const DEFAULT_HEIGHT = "h-[clamp(150px,42%,calc(100%-150px))]";
/** CMD-7: the Exit column, fifth of the six. */
const exitCol = () => table().querySelector("colgroup > col:nth-child(5)") as HTMLElement;

/** CMD-29: every observed element measures `width` px; returns a way to resize them. */
function measuredWidth(initial: number) {
  let width = initial;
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
  return (to: number) =>
    act(() => {
      width = to;
      for (const { callback, target } of observers)
        callback([{ target, contentRect: { width } } as never], {} as never);
    });
}
const row = (itemId: string, threadId = "thr_1") => {
  const found = table().querySelector<HTMLElement>(`[data-row-key="${threadId}/${itemId}"]`);
  if (!found) throw new Error(`no row for ${itemId}`);
  return found;
};
/** The rows' commands, top to bottom. */
const shownCommands = () =>
  Array.from(table().querySelectorAll<HTMLElement>("tbody [data-row-key] [data-command]")).map(
    (cell) => cell.textContent,
  );
const drawer = () => screen.getByRole("region", { name: "Output" });
const statusLine = () => screen.getByRole("status");
const find = () => screen.getByRole("textbox", { name: "Find command" });

describe("commands page", () => {
  it("CMD-1: the page opens on Commands the first time, and on the view last shown after that; never in the URL", async () => {
    const first = await mountCommands();
    expect(screen.getByRole("region", { name: "Commands" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Commands" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The view shown is the switch's raised segment.
    const switchButton = (name: RegExp) => screen.getByRole("button", { name });
    expect(switchButton(/^Commands$/)).toHaveClass("bg-background");
    expect(switchButton(/^Services/)).not.toHaveClass("bg-background");
    fireEvent.click(screen.getByRole("button", { name: /^Services/ }));
    expect(screen.queryByRole("region", { name: "Commands" })).toBeNull();
    expect(screen.getByRole("region", { name: "Services" })).toBeInTheDocument();
    expect(switchButton(/^Services/)).toHaveAttribute("aria-pressed", "true");
    expect(switchButton(/^Services/)).toHaveClass("bg-background");
    expect(switchButton(/^Commands$/)).not.toHaveClass("bg-background");
    expect(localStorage.getItem(VIEW_STORAGE_KEY)).toBe("services");
    expect(first.slot.inspection.navigateCalls ?? []).toEqual([]);
    cleanup();
    await mountCommands();
    expect(screen.getByRole("region", { name: "Services" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Commands" }));
    expect(screen.getByRole("region", { name: "Commands" })).toBeInTheDocument();
  });

  it("CMD-4: Time, Command, Thread, Project, Exit and a ⋯ menu, newest first; today shows the time of day, earlier days the date too, in a column wide enough for both", async () => {
    // The browser's width of the widest Time label, in the cell's font.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.hasAttribute("data-time-measure") ? 118 : 0;
    });
    const fake = sample().row(
      commandRow({ itemId: "c0", createdAt: NOW - 3 * DAY, command: "ls" }),
    );
    await mountCommands(fake);
    const headers = within(table())
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    expect(headers).toEqual(["Time", "Command", "Thread", "Project", "Exit", "Actions"]);
    expect(shownCommands()).toEqual([
      "git diff docs/specs/services.md",
      "bun dev",
      "pnpm test apps/api",
      "npm run check",
      "ls",
    ]);
    const today = row("c1").querySelector("time");
    const time = new Date(NOW - 40 * MIN).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(today).toHaveTextContent(new RegExp(`^${time}$`));
    expect(today?.getAttribute("title")).toContain(String(new Date(NOW - 40 * MIN).getFullYear()));
    const older = row("c0").querySelector("time");
    expect(older?.textContent).not.toBe(
      new Date(NOW - 3 * DAY).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
    );
    expect(older?.textContent).toContain(
      new Date(NOW - 3 * DAY).toLocaleDateString(undefined, { day: "numeric" }),
    );
    expect(
      within(row("c1")).getByRole("button", { name: /^More actions for / }),
    ).toBeInTheDocument();
    // The column fits the widest date and time it can show, measured: never cut.
    const measured = document.querySelector("[data-time-measure]");
    expect(measured?.textContent).toContain(formatTime(Date.parse("2026-12-28T22:28"), NOW));
    expect(measured?.textContent).not.toContain("2025");
    const column = () => table().querySelector<HTMLElement>("col[data-time-col]")?.style.width;
    expect(column()).toBe("152px");
  });

  it("CMD-5: a command is one line in its row, whole on hover; the drawer and Copy command give the same text", async () => {
    const long = `node scripts/build.mjs --target ${"x".repeat(200)}`;
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [commandRow({ itemId: "c1", createdAt: NOW - MIN, command: long })],
    );
    const { slot } = await mountCommands(fake);
    const cell = row("c1").querySelector<HTMLElement>("[data-command]");
    expect(cell).toHaveClass("truncate");
    if (!cell) throw new Error("no command cell");
    fireEvent.focus(cell);
    await advance(400);
    expect(screen.getByRole("tooltip")).toHaveTextContent(long);
    fireEvent.click(row("c1"));
    await advance(5);
    expect(drawer().querySelector("[data-command]")).toHaveTextContent(long);
    fireEvent.click(within(drawer()).getByRole("button", { name: "Copy command" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: long }]);
  });

  it("CMD-22: a run is shown, copied and found as its command; a run followed by quick parts as recorded", async () => {
    const piped = "bb undershell run -- 'npm test' 2>&1 | tail -1";
    // As the index builds them (LIVE-7).
    const ranThrough = (itemId: string, recorded: string, createdAt: number) =>
      commandRow({
        itemId,
        createdAt,
        command: unwrapCommand(recorded),
        runs: runCommandOf(recorded),
      });
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [
        ranThrough("bare", "bb undershell run -- 'npm run build'", NOW - MIN),
        ranThrough("piped", piped, NOW - 2 * MIN),
      ],
    );
    const { slot } = await mountCommands(fake);
    expect(shownCommands()).toEqual(["npm run build", piped]);
    for (const [itemId, command] of [
      ["bare", "npm run build"],
      ["piped", piped],
    ] as const) {
      fireEvent.click(row(itemId));
      await advance(5);
      expect(drawer().querySelector("[data-command]")).toHaveTextContent(command);
      fireEvent.click(within(drawer()).getByRole("button", { name: "Copy command" }));
      await advance(5);
      expect(slot.inspection.experimental_clipboardWrites.at(-1)).toEqual({ text: command });
    }
    // Find reads the text shown: the piped run's parts too, the bare run's wrapper not.
    fireEvent.change(find(), { target: { value: "tail" } });
    expect(shownCommands()).toEqual([piped]);
    fireEvent.change(find(), { target: { value: "undershell" } });
    expect(shownCommands()).toEqual([piped]);
    fireEvent.change(find(), { target: { value: "npm" } });
    expect(shownCommands()).toEqual(["npm run build", piped]);
  });

  it("CMD-13: the drawer shows the command on one line, cut with an ellipsis; the expander shows it whole, wrapped, while the drawer shows that row", async () => {
    const long = `node scripts/build.mjs --target ${"x".repeat(200)}`;
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [
        commandRow({ itemId: "c1", createdAt: NOW - MIN, command: long }),
        commandRow({ itemId: "c2", createdAt: NOW - 2 * MIN, command: "pwd" }),
      ],
    );
    const { slot } = await mountCommands(fake);
    fireEvent.click(row("c1"));
    await advance(5);
    const command = () => drawer().querySelector<HTMLElement>("[data-command]")!;
    const expander = () => within(drawer()).getByRole("button", { name: "Show the whole command" });
    expect(command()).toHaveTextContent(long);
    expect(command()).toHaveClass("truncate");
    expect(command()).toHaveClass("select-text");
    expect(command()).toHaveAttribute("title", long);
    expect(expander()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expander());
    expect(expander()).toHaveAttribute("aria-expanded", "true");
    expect(command()).not.toHaveClass("truncate");
    expect(command()).toHaveClass("whitespace-pre-wrap", "break-all");
    // Copy gives it whole either way.
    fireEvent.click(within(drawer()).getByRole("button", { name: "Copy command" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: long }]);
    // Another row starts on one line again.
    fireEvent.click(row("c2"));
    await advance(5);
    expect(expander()).toHaveAttribute("aria-expanded", "false");
    expect(command()).toHaveClass("truncate");
  });

  it("CMD-26: the drawer's top edge sets its height: ↑ and ↓ by 24 px, kept between 150 px and the view less 150 px; double-click resets to 42%; kept across reloads", async () => {
    const first = await mountCommands();
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    const grip = () => within(drawer()).getByRole("separator", { name: "Resize the output" });
    const view = drawer().parentElement as HTMLElement;
    Object.defineProperty(view, "clientHeight", { configurable: true, value: 1000 });
    const height = () => drawer().style.getPropertyValue("--drawer-height");
    expect(height()).toBe("");
    // 42% of the view, kept inside it as a resized height is.
    expect(drawer()).toHaveClass(DEFAULT_HEIGHT);
    expect(grip()).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(grip(), { key: "ArrowUp" });
    expect(height()).toBe("444px");
    expect(grip()).toHaveAttribute("aria-valuenow", "444");
    fireEvent.keyDown(grip(), { key: "ArrowDown" });
    fireEvent.keyDown(grip(), { key: "ArrowDown" });
    expect(height()).toBe("396px");
    for (let i = 0; i < 40; i++) fireEvent.keyDown(grip(), { key: "ArrowUp" });
    expect(height()).toBe("850px");
    // The view shrinks: the drawer shows 250 px, and ↓ steps from what it shows.
    Object.defineProperty(view, "clientHeight", { configurable: true, value: 400 });
    fireEvent.keyDown(grip(), { key: "ArrowDown" });
    expect(height()).toBe("226px");
    expect(grip()).toHaveAttribute("aria-valuenow", "226");
    Object.defineProperty(view, "clientHeight", { configurable: true, value: 1000 });
    for (let i = 0; i < 60; i++) fireEvent.keyDown(grip(), { key: "ArrowDown" });
    expect(height()).toBe("150px");
    // Dragged: follows the pointer.
    // jsdom has no PointerEvent; a MouseEvent carries the same clientY.
    const pointer = (type: string, clientY: number) =>
      new MouseEvent(type, { bubbles: true, button: 0, clientY });
    fireEvent(grip(), pointer("pointerdown", 600));
    fireEvent(window, pointer("pointermove", 500));
    fireEvent(window, pointer("pointerup", 500));
    fireEvent(window, pointer("pointermove", 300));
    expect(height()).toBe("250px");
    // A reload keeps it.
    first.slot.unmount();
    await mountCommands();
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    expect(height()).toBe("250px");
    fireEvent.doubleClick(grip());
    expect(height()).toBe("");
    expect(drawer()).toHaveClass(DEFAULT_HEIGHT);
  });

  it("CMD-29: a narrow table leaves out Project, and every header is cut with an ellipsis rather than drawn over another", async () => {
    const resize = measuredWidth(900);
    await mountCommands();
    const headers = () =>
      within(table())
        .getAllByRole("columnheader")
        .map((th) => th.textContent);
    expect(headers()).toEqual(["Time", "Command", "Thread", "Project", "Exit", "Actions"]);
    await resize(679);
    expect(headers()).toEqual(["Time", "Command", "Thread", "Exit", "Actions"]);
    expect(table().querySelectorAll("colgroup > col")).toHaveLength(5);
    expect(row("c2", "thr_2").querySelectorAll("td")).toHaveLength(5);
    expect(row("c2", "thr_2").querySelector("td:nth-last-child(2)")).toHaveTextContent(/^\d+$/);
    for (const th of within(table()).getAllByRole("columnheader"))
      expect(th).toHaveClass("truncate");
    await resize(680);
    expect(headers()).toEqual(["Time", "Command", "Thread", "Project", "Exit", "Actions"]);
    // With bb's terminal panel open: Command keeps a usable width, the others give way.
    await resize(469);
    const widths = [...table().querySelectorAll<HTMLElement>("colgroup > col")].map(
      (col) => Number.parseFloat(col.style.width) || 0,
    );
    expect(widths[1]).toBe(0);
    // Thread, Exit and ⋯ are sized in px from the table's width.
    for (const i of [2, 3, 4]) expect(widths[i], `col ${i + 1}`).toBeGreaterThan(0);
    const others = widths.reduce((total, px) => total + px, 0);
    expect(469 - others).toBeGreaterThanOrEqual(140);
  });

  it("CMD-6: the thread cell shows the thread's title, archived and hidden threads too, as a link to the request that started the command's turn; following it does not select the row", async () => {
    const fake = sample()
      .thread(commandThread({ id: "thr_arch", title: "Contract quick-add", archived: true }))
      .thread(commandThread({ id: "thr_9u44zus943", title: null, hidden: true }))
      .thread(commandThread({ id: "thr_mine", title: "  ", projectId: "proj_personal" }))
      .row(commandRow({ itemId: "c9", createdAt: NOW - 50 * MIN, command: "ls", messageSeq: null }))
      .row(commandRow({ itemId: "a1", threadId: "thr_arch", createdAt: NOW - 51 * MIN }))
      .row(commandRow({ itemId: "h1", threadId: "thr_9u44zus943", createdAt: NOW - 52 * MIN }))
      .row(commandRow({ itemId: "m1", threadId: "thr_mine", createdAt: NOW - 53 * MIN }));
    await mountCommands(fake);
    const cell = (itemId: string, threadId?: string) =>
      within(row(itemId, threadId)).getByRole("link");
    expect(cell("c2", "thr_2")).toHaveTextContent(/^Map all page URLs$/);
    expect(cell("c2", "thr_2")).toHaveAttribute("href", "/projects/proj_2/threads/thr_2#msg=9");
    // No message before it: the thread itself.
    expect(cell("c9")).toHaveAttribute("href", "/projects/proj_1/threads/thr_1");
    // An archived thread, and a hidden side chat with no title, as bb names it.
    expect(cell("a1", "thr_arch")).toHaveTextContent(/^Contract quick-add$/);
    expect(cell("h1", "thr_9u44zus943")).toHaveTextContent(/^Thread thr_9u44$/);
    // A thread outside any project.
    expect(cell("m1", "thr_mine")).toHaveTextContent(/^Thread thr_mine$/);
    expect(cell("m1", "thr_mine")).toHaveAttribute("href", "/threads/thr_mine#msg=9");
    // One line, cut with an ellipsis.
    expect(cell("c2", "thr_2").closest("[data-thread-link]")).toHaveClass("block", "truncate");
    fireEvent.click(cell("c2", "thr_2"));
    expect(links.opened).toEqual(["/projects/proj_2/threads/thr_2#msg=9"]);
    expect(row("c2", "thr_2")).not.toHaveAttribute("data-selected");
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
  });

  it("CMD-7: the Exit cell shows the exit code in monospace, destructive when not 0, named for screen readers; or running, no result recorded, denied, or the status", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [
        commandRow({ itemId: "ok", createdAt: NOW - 6 * MIN }),
        commandRow({ itemId: "bad", createdAt: NOW - 5 * MIN, outcome: { kind: "exit", code: 2 } }),
        commandRow({ itemId: "run", createdAt: NOW - 4 * MIN, outcome: { kind: "running" } }),
        commandRow({ itemId: "lost", createdAt: NOW - 3 * MIN, outcome: { kind: "no-result" } }),
        commandRow({ itemId: "no", createdAt: NOW - 2 * MIN, outcome: { kind: "denied" } }),
        commandRow({
          itemId: "int",
          createdAt: NOW - MIN,
          outcome: { kind: "status", status: "interrupted" },
        }),
      ],
    );
    await mountCommands(fake);
    const exit = (itemId: string) => within(row(itemId)).getAllByRole("cell")[4];
    expect(within(row("ok")).getByRole("cell", { name: "Exit code 0" })).toHaveTextContent(/^0$/);
    expect(exit("ok")).toHaveClass("font-mono", "tabular-nums");
    expect(exit("ok")?.className).not.toContain("destructive");
    const failed = within(row("bad")).getByRole("cell", { name: "Exit code 2, failed" });
    expect(failed).toHaveTextContent(/^2$/);
    expect(failed.className).toContain("--destructive-text");
    expect(exit("run")).toHaveTextContent(/^running$/);
    expect(exit("lost")).toHaveTextContent(/^no result recorded$/);
    expect(exit("no")).toHaveTextContent(/^denied$/);
    expect(exit("int")).toHaveTextContent(/^interrupted$/);
  });

  it("CMD-8: the Project column shows the project's name; hovering the thread cell and the drawer show project › environment whole", async () => {
    await mountCommands();
    const cells = within(row("c2", "thr_2")).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent(/^undershell$/);
    const link = row("c2", "thr_2").querySelector<HTMLElement>("[data-thread-link]");
    if (!link) throw new Error("no thread link");
    fireEvent.focus(link);
    await advance(400);
    expect(screen.getByRole("tooltip")).toHaveTextContent("undershell › bb/map-urls");
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    expect(drawer().querySelector("[data-place]")).toHaveTextContent(/^undershell › bb\/map-urls$/);
  });

  it("CMD-9: a command whose folder is unknown has no folder in the drawer and no Copy folder", async () => {
    const { slot } = await mountCommands();
    fireEvent.click(row("c4", "thr_3"));
    await advance(5);
    expect(drawer().querySelector("[data-folder]")).toBeNull();
    let menu = await openMenu(
      within(row("c4", "thr_3")).getByRole("button", { name: /^More actions for / }),
    );
    expect(within(menu).queryByRole("menuitem", { name: "Copy folder" })).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    await advance(5);
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    expect(drawer().querySelector("[data-folder]")).toHaveTextContent("~/w/undershell");
    menu = await openMenu(
      within(row("c2", "thr_2")).getByRole("button", { name: /^More actions for / }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy folder" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "/Users/me/w/undershell" },
    ]);
  });

  it("CMD-27: a filter change that leaves the selected row out closes the drawer; undoing it doesn't reopen it", async () => {
    await mountCommands();
    const find = screen.getByRole("textbox", { name: "Find command" });
    // A change that keeps the row listed keeps the drawer.
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    fireEvent.change(find, { target: { value: "pnpm" } });
    await advance(5);
    expect(drawer()).toBeInTheDocument();
    find.focus();
    fireEvent.change(find, { target: { value: "bun" } });
    await advance(5);
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    expect(document.activeElement).toBe(find);
    fireEvent.change(find, { target: { value: "" } });
    await advance(5);
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    expect(row("c2", "thr_2")).not.toHaveAttribute("data-selected");
    // The same for a toggle.
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    fireEvent.click(screen.getByRole("button", { name: "Running" }));
    await advance(5);
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
  });

  it("LIVE-21: a row that arrives while the view shows settles in; rows of the first load don't", async () => {
    const fake = sample();
    await mountCommands(fake);
    for (const key of ["c1", "c3"]) expect(row(key)).not.toHaveClass("us-settle");
    fake.row(commandRow({ itemId: "new", createdAt: NOW + 1_000, command: "npm run lint" }));
    await advance(COMMANDS_SYNC_MS + 5);
    expect(row("new")).toHaveClass("us-settle");
    expect(row("c1")).not.toHaveClass("us-settle");
  });

  it("CMD-28, CMD-7: a run Undershell didn't start shows not started, with why, in the Exit cell and the drawer; Failed leaves it out", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [
        commandRow({
          itemId: "ns",
          createdAt: NOW - MIN,
          outcome: { kind: "exit", code: 2 },
          runs: "npm test",
          notStarted: "sandboxed",
        }),
        commandRow({ itemId: "bad", createdAt: NOW - 2 * MIN, outcome: { kind: "exit", code: 2 } }),
      ],
    );
    fake.outputs.set("thr_1/ns", { outcome: "output", text: SANDBOXED.run, truncation: null });
    await mountCommands(fake);
    const cell = row("ns").querySelector("td:nth-last-child(2)") as HTMLElement;
    expect(cell).toHaveTextContent(/^not started$/);
    expect(cell).toHaveAccessibleName("Not started: the thread isn't in Full Access");
    expect(cell.querySelector("[data-not-started]")).toHaveClass("border-dashed");
    // Every row's outcome is an exit code, but the pill needs the wide column.
    expect(exitCol().style.width).toBe("132px");
    fireEvent.click(row("ns"));
    await advance(5);
    const header = drawer().querySelector<HTMLElement>("[data-drawer-header]")!;
    expect(header.querySelector("[data-exit]")).toHaveTextContent(/^not started$/);
    expect(
      within(drawer()).getByText("Undershell didn't start it: the thread isn't in Full Access."),
    ).toBeInTheDocument();
    expect(drawer().querySelector("[data-output]")).toHaveTextContent(
      "This thread's shell is sandboxed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Failed" }));
    await advance(5);
    expect(shownCommands()).toEqual(["npm test"]);
    expect(table().querySelector('[data-row-key="thr_1/ns"]')).toBeNull();
  });

  it("CMD-10: one Where menu narrows to a project or one of its environments; Failed and Running narrow further", async () => {
    await mountCommands();
    const where = () => screen.getByRole("button", { name: /^Where:/ });
    let menu = await openMenu(where());
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual(["Everywhere", "kai-platform", "main", "review", "undershell", "bb/map-urls"]);
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "undershell" }));
    await advance(5);
    expect(where()).toHaveTextContent("Where: undershell");
    expect(shownCommands()).toEqual(["pnpm test apps/api"]);
    menu = await openMenu(where());
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "review" }));
    await advance(5);
    expect(where()).toHaveTextContent("Where: kai-platform › review");
    expect(shownCommands()).toEqual(["git diff docs/specs/services.md"]);
    menu = await openMenu(where());
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Everywhere" }));
    await advance(5);
    // Failed and Running are toggles: off, outlined; on, pressed, filled and checked.
    const toggle = (name: string) => screen.getByRole("button", { name });
    for (const name of ["Failed", "Running"]) {
      expect(toggle(name)).toHaveAttribute("aria-pressed", "false");
      expect(toggle(name)).toHaveClass("border");
      expect(toggle(name).querySelector('[data-icon="Check"]')).toBeNull();
    }
    fireEvent.click(toggle("Failed"));
    expect(toggle("Failed")).toHaveAttribute("aria-pressed", "true");
    expect(toggle("Failed")).toHaveClass("bg-state-active");
    expect(toggle("Failed").querySelector('[data-icon="Check"]')).not.toBeNull();
    expect(shownCommands()).toEqual(["pnpm test apps/api"]);
    fireEvent.click(toggle("Failed"));
    expect(toggle("Failed")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle("Running"));
    expect(toggle("Running")).toHaveAttribute("aria-pressed", "true");
    expect(shownCommands()).toEqual(["bun dev"]);
  });

  it("CMD-11: Show only this thread narrows to it and shows a chip with its title; × removes it", async () => {
    await mountCommands();
    const menu = await openMenu(
      within(row("c3")).getByRole("button", { name: /^More actions for / }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show only this thread" }));
    await advance(5);
    expect(shownCommands()).toEqual(["bun dev", "npm run check"]);
    const chip = document.querySelector<HTMLElement>("[data-thread-chip]");
    expect(chip).toHaveTextContent("Fold other-machine rows");
    if (!chip) throw new Error("no chip");
    fireEvent.click(within(chip).getByRole("button", { name: /^Show every thread/ }));
    expect(document.querySelector("[data-thread-chip]")).toBeNull();
    expect(shownCommands()).toHaveLength(4);
  });

  it("CMD-12: find narrows to rows with every word in the command, folder, thread title, environment or project, with the filters; no match says so", async () => {
    await mountCommands();
    fireEvent.change(find(), { target: { value: "NPM check" } });
    expect(shownCommands()).toEqual(["npm run check"]);
    fireEvent.change(find(), { target: { value: "map-urls" } });
    expect(shownCommands()).toEqual(["pnpm test apps/api"]);
    fireEvent.change(find(), { target: { value: "other-machine" } });
    expect(shownCommands()).toEqual(["bun dev", "npm run check"]);
    fireEvent.change(find(), { target: { value: "review" } });
    expect(shownCommands()).toEqual(["git diff docs/specs/services.md"]);
    fireEvent.change(find(), { target: { value: "w/undershell" } });
    expect(shownCommands()).toEqual(["pnpm test apps/api"]);
    fireEvent.change(find(), { target: { value: "kai-platform" } });
    fireEvent.click(screen.getByRole("button", { name: "Running" }));
    expect(shownCommands()).toEqual(["bun dev"]);
    fireEvent.change(find(), { target: { value: " zzz " } });
    expect(screen.queryByRole("table", { name: "Commands" })).toBeNull();
    expect(screen.getByText("No command matches “zzz”.")).toBeInTheDocument();
  });

  it("CMD-13: selecting a row opens a drawer with exit, time and duration, place and folder, the command, and the output read for it", async () => {
    const fake = sample();
    fake.outputs.set("thr_2/c2", {
      outcome: "output",
      text: "FAIL apps/api/src/cost-sheet.test.ts",
      truncation: null,
    });
    const { slot } = await mountCommands(fake);
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    expect(row("c2", "thr_2")).toHaveAttribute("data-selected");
    const header = drawer().querySelector<HTMLElement>("[data-drawer-header]");
    if (!header) throw new Error("no header");
    expect(header.querySelector("[data-exit]")).toHaveTextContent(/^exit 1$/);
    const time = new Date(NOW - 30 * MIN).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(header.querySelector("[data-when]")).toHaveTextContent(`${time}, 4.2s`);
    for (const name of ["Copy output", "Open in thread", "Close output"]) {
      expect(within(header).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(drawer().querySelector("[data-output]")).toHaveTextContent(
      "FAIL apps/api/src/cost-sheet.test.ts",
    );
    expect(fake.rpc["commands.output"]).toHaveBeenCalledTimes(1);
    expect(fake.rpc["commands.output"]).toHaveBeenCalledWith({ threadId: "thr_2", itemId: "c2" });
    fireEvent.click(within(header).getByRole("button", { name: "Copy output" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "FAIL apps/api/src/cost-sheet.test.ts" },
    ]);
    // Open in thread follows the same link as the thread cell (CMD-6).
    fireEvent.click(within(header).getByRole("button", { name: "Open in thread" }));
    expect(links.opened).toEqual(["/projects/proj_2/threads/thr_2#msg=9"]);
    // One drawer: another row switches it; × closes it.
    fireEvent.click(row("c1"));
    await advance(5);
    expect(screen.getAllByRole("region", { name: "Output" })).toHaveLength(1);
    expect(drawer().querySelector("[data-exit]")).toHaveTextContent(/^exit 0$/);
    fireEvent.click(within(drawer()).getByRole("button", { name: "Close output" }));
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
  });

  it("CMD-25: the drawer's output wraps long lines by default; Wrap lines turns it off, kept across reloads", async () => {
    const fake = sample();
    fake.outputs.set("thr_2/c2", { outcome: "output", text: "x".repeat(400), truncation: null });
    const first = await mountCommands(fake);
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    const toggle = within(drawer()).getByRole("button", { name: "Wrap lines" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(drawer().querySelector("[data-output]")).toHaveClass("whitespace-pre-wrap", "break-all");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(drawer().querySelector("[data-output]")).toHaveClass("whitespace-pre");
    expect(drawer().querySelector("[data-output]")).not.toHaveClass("whitespace-pre-wrap");
    // A reload keeps the choice.
    first.slot.unmount();
    await mountCommands(fake);
    fireEvent.click(row("c2", "thr_2"));
    await advance(5);
    expect(within(drawer()).getByRole("button", { name: "Wrap lines" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(drawer().querySelector("[data-output]")).not.toHaveClass("whitespace-pre-wrap");
  });

  it("CMD-13: when bb cut the output, Copy says recorded output and the drawer says so where the cut is", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [commandRow({ itemId: "c1", createdAt: NOW - MIN, truncated: true, durationMs: null })],
    );
    // As bb records it: the head, bb's marker, the tail; `truncatedAt` is when bb drops the rest.
    const marker =
      "\n\n[... output truncated by retention policy; showing beginning and end ...]\n\n";
    fake.outputs.set("thr_1/c1", {
      outcome: "output",
      text: `HEAD-PART\n${marker}TAIL-PART`,
      truncation: {
        originalLength: 5020,
        retainedHeadLength: 10,
        retainedTailLength: 9,
        truncatedAt: NOW + 7 * DAY,
      },
    });
    await mountCommands(fake);
    fireEvent.click(row("c1"));
    await advance(5);
    expect(within(drawer()).getByRole("button", { name: "Copy recorded output" })).toBeEnabled();
    const output = drawer().querySelector<HTMLElement>("[data-output]");
    const cut = within(drawer()).getByRole("note");
    expect(cut).toHaveTextContent("bb cut the output here: 5,001 characters not recorded.");
    expect(output?.textContent).toBe(`HEAD-PART\n${cut.textContent}TAIL-PART`);
    // No duration recorded: the time alone.
    expect(drawer().querySelector("[data-when]")?.textContent).not.toContain(",");
  });

  it("CMD-14: ⋯ copies the command or folder and offers Show only this thread; nothing runs, re-runs or stops a command", async () => {
    const { slot } = await mountCommands();
    const menu = await openMenu(
      within(row("c1")).getByRole("button", { name: /^More actions for / }),
    );
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Copy command", "Copy folder", "Show only this thread"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy command" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: "npm run check" }]);
    fireEvent.click(row("c3"));
    await advance(5);
    const buttons = screen.getAllByRole("button").map((button) => button.textContent ?? "");
    expect(buttons.filter((text) => /^(run|re-?run|stop|kill)\b/i.test(text.trim()))).toEqual([]);
  });

  it("CMD-15: rows show as they arrive; each Load older reads the 7 days before the window's start, past empty weeks, and is gone once nothing is older", async () => {
    const fake = sample();
    // 20 days old: more than 7 days past the oldest row shown.
    fake.row(commandRow({ itemId: "c0", createdAt: NOW - 20 * DAY, command: "git init" }));
    fake.progress = { total: 3, read: 1, failed: [], reading: true };
    fake.earliest = NOW - 30 * DAY;
    await mountCommands(fake);
    expect(shownCommands()).toHaveLength(4);
    expect(fake.sinces[0]).toBe(NOW - COMMANDS_WINDOW_MS);
    const loadOlder = () => screen.queryByRole("button", { name: "Load older" });
    // Still reading this window: Load older waits.
    expect(loadOlder()).toBeDisabled();
    fake.progress = { total: 3, read: 3, failed: [], reading: false };
    await advance(COMMANDS_SYNC_MS);
    const clickLoadOlder = async () => {
      const older = loadOlder();
      if (!older) throw new Error("no Load older");
      fireEvent.click(older);
      await advance(5);
    };
    await clickLoadOlder();
    expect(fake.sinces.at(-1)).toBe(NOW - 2 * COMMANDS_WINDOW_MS);
    // An empty week: the next click still moves the window back.
    expect(shownCommands()).toHaveLength(4);
    await clickLoadOlder();
    expect(fake.sinces.at(-1)).toBe(NOW - 3 * COMMANDS_WINDOW_MS);
    expect(shownCommands()).toHaveLength(5);
    expect(shownCommands().at(-1)).toBe("git init");
    fake.earliest = NOW - 3 * COMMANDS_WINDOW_MS;
    await advance(COMMANDS_SYNC_MS);
    expect(loadOlder()).toBeNull();
  });

  it("CMD-17: syncs about every second while the Commands view shows and the page is visible; never while hidden or on Services", async () => {
    const { fake } = await mountCommands();
    const calls = () => fake.rpc["commands.sync"].mock.calls.length;
    const first = calls();
    await advance(3 * COMMANDS_SYNC_MS);
    expect(calls()).toBe(first + 3);
    visibility = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(5 * COMMANDS_SYNC_MS);
    expect(calls()).toBe(first + 3);
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(5);
    expect(calls()).toBe(first + 4);
    fireEvent.click(screen.getByRole("button", { name: /^Services/ }));
    await advance(5 * COMMANDS_SYNC_MS);
    expect(calls()).toBe(first + 4);
  });

  it("CMD-17: new rows appear without moving the selected row or the scroll position", async () => {
    const ROW = 38;
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const parent = this.parentElement;
      return this.dataset.rowKey && parent ? Array.from(parent.children).indexOf(this) * ROW : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => ROW);
    const { fake } = await mountCommands();
    const scroller = table().parentElement as HTMLElement;
    let top = 2 * ROW;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    fireEvent.scroll(scroller);
    const add = (itemId: string, minutes: number) => {
      fake.row(commandRow({ itemId, createdAt: NOW - minutes * MIN + 1, command: itemId }));
    };
    add("new1", 0);
    await advance(COMMANDS_SYNC_MS);
    expect(shownCommands()[0]).toBe("new1");
    expect(top).toBe(3 * ROW);
    // At the top with a row selected, the selected row keeps its place.
    top = 0;
    fireEvent.scroll(scroller);
    fireEvent.click(row("c1"));
    add("new2", -1);
    await advance(COMMANDS_SYNC_MS);
    expect(top).toBe(ROW);
    expect(row("c1")).toHaveAttribute("data-selected");
  });

  it("CMD-17: a sync that changes nothing re-renders no row, and one that adds a row re-renders only the rows it changed", async () => {
    const { fake } = await mountCommands();
    expect(shownCommands()).toHaveLength(4);
    // Each row renders its thread link once per render.
    links.rendered = [];
    await advance(5 * COMMANDS_SYNC_MS);
    expect(fake.rpc["commands.sync"].mock.calls.length).toBeGreaterThan(5);
    expect(links.rendered).toEqual([]);

    // Older than every row: it goes last, and no other row's place changes.
    fake.row(commandRow({ itemId: "c5", createdAt: NOW - 50 * MIN, command: "git status" }));
    await advance(COMMANDS_SYNC_MS);
    expect(shownCommands().at(-1)).toBe("git status");
    expect(links.rendered).toEqual(["/projects/proj_1/threads/thr_1#msg=9"]);
  });

  it("CMD-18: with nothing in range, no match, or only filters, the view says so, once every thread in scope is read", async () => {
    const fake = new FakeCommands([commandThread({ id: "thr_1", read: "unread" })], []);
    fake.progress = { total: 1, read: 0, failed: [], reading: true };
    await mountCommands(fake);
    expect(screen.queryByText(/^No /)).toBeNull();
    fake.thread(commandThread({ id: "thr_1", read: "read" }));
    // A failed thread the page has no metadata for may be in scope.
    fake.progress = { total: 2, read: 1, failed: ["thr_lost"], reading: false };
    await advance(COMMANDS_SYNC_MS);
    expect(screen.queryByText(/^No /)).toBeNull();
    fake.progress = { total: 1, read: 1, failed: [], reading: false };
    await advance(COMMANDS_SYNC_MS);
    expect(screen.getByText("No agent commands in the last 7 days.")).toBeInTheDocument();
    fake.row(commandRow({ itemId: "c1", createdAt: NOW - MIN }));
    await advance(COMMANDS_SYNC_MS);
    fireEvent.click(screen.getByRole("button", { name: "Failed" }));
    expect(screen.getByText("No commands in these filters.")).toBeInTheDocument();
    fireEvent.change(find(), { target: { value: "nothing" } });
    expect(screen.getByText("No command matches “nothing”.")).toBeInTheDocument();
    // An unread thread in scope: no empty message yet.
    fake.thread(commandThread({ id: "thr_1", read: "failed" }));
    await advance(COMMANDS_SYNC_MS);
    expect(screen.queryByText(/^No /)).toBeNull();
  });

  it("CMD-19: the status line says what is still being read, politely, and offers Retry for threads that couldn't be read, keeping the rows", async () => {
    const fake = new FakeCommands([commandThread({ id: "thr_1", read: "unread" })], []);
    fake.progress = { total: 1316, read: 0, failed: [], reading: true };
    await mountCommands(fake);
    expect(statusLine()).toHaveTextContent(/^Checking commands…$/);
    fake.row(commandRow({ itemId: "c1", createdAt: NOW - MIN }));
    fake.progress = { total: 1316, read: 412, failed: [], reading: true };
    await advance(COMMANDS_SYNC_MS);
    expect(statusLine()).toHaveTextContent(/^Checking more threads… \(412\/1,316\)$/);
    fake.progress = {
      total: 1316,
      read: 1313,
      failed: ["thr_8", "thr_9", "thr_7"],
      reading: false,
    };
    await advance(COMMANDS_SYNC_MS);
    expect(statusLine()).toHaveTextContent("Couldn't check every thread (3 missed)");
    expect(shownCommands()).toEqual(["npm test"]);
    fireEvent.click(within(statusLine()).getByRole("button", { name: "Retry" }));
    await advance(5);
    expect(fake.rpc["commands.retry"]).toHaveBeenCalledTimes(1);
  });

  it("CMD-20: Tab reaches the table, ↑ ↓ move focus, Enter or Space opens the drawer, which follows focus; Esc closes it and returns focus; / focuses find", async () => {
    await mountCommands();
    const rows = Array.from(table().querySelectorAll<HTMLElement>("tbody [data-row-key]"));
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    const [r0, r1, r2] = rows as [HTMLElement, HTMLElement, HTMLElement];
    r0.focus();
    fireEvent.keyDown(r0, { key: "ArrowDown" });
    expect(document.activeElement).toBe(r1);
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    fireEvent.keyDown(r1, { key: "Enter" });
    await advance(5);
    expect(drawer().querySelector("[data-command]")).toHaveTextContent("bun dev");
    fireEvent.keyDown(r1, { key: "ArrowDown" });
    await advance(5);
    expect(document.activeElement).toBe(r2);
    expect(drawer().querySelector("[data-command]")).toHaveTextContent("pnpm test apps/api");
    fireEvent.keyDown(r2, { key: "ArrowUp" });
    fireEvent.keyDown(r1, { key: "ArrowUp" });
    expect(document.activeElement).toBe(r0);
    within(drawer()).getByRole("button", { name: "Close output" }).focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    expect(document.activeElement).toBe(r0);
    fireEvent.keyDown(r0, { key: " " });
    expect(drawer()).toBeInTheDocument();
    fireEvent.keyDown(r0, { key: "/" });
    expect(document.activeElement).toBe(find());
    // In a text field, `/` is typed.
    const typed = fireEvent.keyDown(find(), { key: "/" });
    expect(typed).toBe(true);
  });

  it("CMD-20: Esc while Find hides the drawer's row closes the drawer and leaves focus in Find, even once the row shows again", async () => {
    await mountCommands();
    const dev = row("c3");
    dev.focus();
    fireEvent.keyDown(dev, { key: "Enter" });
    await advance(5);
    expect(drawer()).toBeInTheDocument();
    find().focus();
    fireEvent.change(find(), { target: { value: "pnpm" } });
    await advance(5);
    expect(shownCommands()).toEqual(["pnpm test apps/api"]);
    fireEvent.keyDown(find(), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    expect(document.activeElement).toBe(find());
    fireEvent.change(find(), { target: { value: "" } });
    await advance(5);
    expect(shownCommands()).toContain("bun dev");
    expect(document.activeElement).toBe(find());
  });

  it("CMD-21: a command is shown, copied and found exactly as recorded; nothing is masked", async () => {
    const secret = 'curl -H "Authorization: Bearer sk-live-123" https://api.example.com';
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [commandRow({ itemId: "c1", createdAt: NOW - MIN, command: secret })],
    );
    const { slot } = await mountCommands(fake);
    expect(shownCommands()).toEqual([secret]);
    fireEvent.change(find(), { target: { value: "sk-live-123" } });
    expect(shownCommands()).toEqual([secret]);
    const menu = await openMenu(
      within(row("c1")).getByRole("button", { name: /^More actions for / }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy command" }));
    await advance(5);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: secret }]);
  });
});

type CommandServer = Awaited<ReturnType<typeof startCommands>>;

async function mountRealCommands(
  server: CommandServer,
  sync = server.call.bind(null, "commands.sync"),
  retry = () => server.call("commands.retry", null),
) {
  await mountPage(world(), {
    "commands.sync": sync,
    "commands.retry": retry,
    "commands.output": (input) => server.call("commands.output", input),
  });
  await advance(5);
  await advance(5);
}

const recent = NOW - MIN;

describe("commands page: 30,000 rows", () => {
  const COUNT = 30_000;
  const ROW = 38;
  const VIEW = 600;

  /** 30,000 rows over 50 threads, a minute apart, newest first: row i is `cmd-<i>`. */
  function many(): FakeCommands {
    const threads = Array.from({ length: 50 }, (_, t) =>
      commandThread({ id: `thr_${t}`, title: `Thread number ${t}` }),
    );
    const fake = new FakeCommands(threads);
    for (let i = 0; i < COUNT; i++) {
      fake.row(
        commandRow({
          itemId: `c${i}`,
          threadId: `thr_${i % 50}`,
          createdAt: NOW - 1000 - i * 10_000,
          command: `cmd-${i}`,
        }),
      );
    }
    return fake;
  }

  /** The scroller, laid out as a browser would: VIEW px tall, scrolled by `scrollTop`. */
  function layOut() {
    const scroller = table().parentElement as HTMLElement;
    let top = 0;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => VIEW });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, value);
      },
    });
    const scrollTo = (value: number) => {
      top = value;
      fireEvent.scroll(scroller);
    };
    return { scroller, scrollTo, top: () => top };
  }

  const domRows = () => Array.from(table().querySelectorAll<HTMLElement>("tbody [data-row-key]"));
  /** The heights the gaps stand in for, in px. */
  const gapHeight = () =>
    Array.from(table().querySelectorAll<HTMLElement>("tbody [data-gap] td")).reduce(
      (sum, cell) => sum + Number.parseFloat(cell.style.height),
      0,
    );

  it("CMD-4: only the rows in view and a few more are in the DOM, under a sticky header, with Load older at the end; scrolling renders the rows scrolled to", async () => {
    const fake = many();
    fake.earliest = NOW - 30 * DAY;
    await mountCommands(fake);
    const { scrollTo } = layOut();
    scrollTo(0);
    expect(table()).toHaveAttribute("aria-rowcount", String(COUNT + 1));
    expect(domRows().length).toBeLessThan(60);
    expect(domRows().length + gapHeight() / ROW).toBe(COUNT);
    expect(shownCommands()[0]).toBe("cmd-0");
    expect(table().querySelector("thead")).toHaveClass("sticky", "top-0");
    // Every row is one height, the cells' own.
    expect(domRows()[0]?.querySelector("td")).toHaveClass(`h-[${ROW}px]`);
    expect(table().querySelector("tbody tr:last-child")).toHaveAttribute("data-load-older");
    scrollTo(15_000 * ROW);
    expect(shownCommands()).toContain("cmd-15000");
    expect(shownCommands()).toContain(`cmd-${15_000 + Math.floor(VIEW / ROW)}`);
    expect(row("c15000", "thr_0")).toHaveAttribute("aria-rowindex", "15002");
    expect(domRows().length).toBeLessThan(60);
    expect(domRows().length + gapHeight() / ROW).toBe(COUNT);
    scrollTo((COUNT - 5) * ROW);
    expect(shownCommands().at(-1)).toBe(`cmd-${COUNT - 1}`);
  });

  it("CMD-17: a new row keeps the scroll on the rows in view, and the selected row in place", async () => {
    const fake = many();
    await mountCommands(fake);
    const { scrollTo, top } = layOut();
    scrollTo(10_000 * ROW);
    const before = shownCommands();
    fake.row(commandRow({ itemId: "n1", threadId: "thr_0", createdAt: NOW, command: "new-1" }));
    await advance(COMMANDS_SYNC_MS);
    expect(top()).toBe(10_001 * ROW);
    // The same rows in view; the first is the table's tab stop, kept in the DOM (CMD-20).
    expect(shownCommands().slice(1)).toEqual(before.slice(1));
    expect(shownCommands()[0]).toBe("new-1");
    // At the top with a row selected, the selected row keeps its place.
    scrollTo(0);
    fireEvent.click(row("c3", "thr_3"));
    fake.row(commandRow({ itemId: "n2", threadId: "thr_0", createdAt: NOW + 1, command: "new-2" }));
    await advance(COMMANDS_SYNC_MS);
    expect(top()).toBe(ROW);
    expect(row("c3", "thr_3")).toHaveAttribute("data-selected");
  });

  it("CMD-20: ↓ from the last row in view scrolls the next into view and focuses it; the focused row stays reachable once scrolled away; Esc returns focus to the drawer's row", async () => {
    await mountCommands(many());
    const { scrollTo, top } = layOut();
    scrollTo(0);
    const visibleRows = Math.floor(VIEW / ROW);
    domRows()[0]?.focus();
    for (let i = 0; i < visibleRows + 2; i++) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    }
    const focused = document.activeElement as HTMLElement;
    expect(focused.dataset.rowKey).toBe(`thr_${(visibleRows + 2) % 50}/c${visibleRows + 2}`);
    // The row sits at the bottom of the view.
    expect(top()).toBe((visibleRows + 3) * ROW - VIEW);
    fireEvent.keyDown(focused, { key: "Enter" });
    await advance(5);
    expect(drawer().querySelector("[data-command]")).toHaveTextContent(`cmd-${visibleRows + 2}`);
    // Scrolled far away, the focused row stays in the DOM as the table's tab stop.
    scrollTo(20_000 * ROW);
    expect(focused.isConnected).toBe(true);
    expect(focused.tabIndex).toBe(0);
    expect(document.activeElement).toBe(focused);
    within(drawer()).getByRole("button", { name: "Close output" }).focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
    expect(document.activeElement).toBe(focused);
    expect(top()).toBe((visibleRows + 2) * ROW);
    // ↑ from there moves through rows that were not in the DOM a moment ago.
    scrollTo(20_000 * ROW);
    fireEvent.keyDown(focused, { key: "ArrowUp" });
    expect((document.activeElement as HTMLElement).dataset.rowKey).toBe(
      `thr_${(visibleRows + 1) % 50}/c${visibleRows + 1}`,
    );
    expect(top()).toBe((visibleRows + 1) * ROW);
  });

  it("CMD-18, CMD-19: the status line and the no-match message show as with a few rows", async () => {
    const fake = many();
    fake.progress = { total: 80, read: 50, failed: [], reading: true };
    await mountCommands(fake);
    layOut().scrollTo(0);
    expect(statusLine()).toHaveTextContent(/^Checking more threads… \(50\/80\)$/);
    fireEvent.change(find(), { target: { value: "no-such-command" } });
    expect(screen.queryByRole("table", { name: "Commands" })).toBeNull();
    expect(screen.getByText("No command matches “no-such-command”.")).toBeInTheDocument();
    fireEvent.change(find(), { target: { value: "cmd-29999" } });
    expect(shownCommands()).toEqual(["cmd-29999"]);
  });
});

describe("commands page: sync regressions", () => {
  it("CMD-17: the visible page reads 13 changed threads within two seconds of an idle sync", async () => {
    const threads = Array.from({ length: 13 }, (_, index) =>
      thread({ id: `thr_${index}`, updatedAt: NOW - 1000 }),
    );
    const w = commandsWorld({ threads });
    const server = await startCommands(w);
    const sync = vi.fn(server.call.bind(null, "commands.sync"));
    await mountRealCommands(server, sync);
    await advance(3 * COMMANDS_SYNC_MS);
    const calls = sync.mock.calls.length;
    await advance(COMMANDS_SYNC_MS);
    expect(sync).toHaveBeenCalledTimes(calls + 1);
    server.sdk.threads.events.list.mockClear();
    w.events = Object.fromEntries(
      threads.map(({ id }) => [id, ran(1, recent, { id: "new", command: id })]),
    );
    for (const { id } of threads) {
      server.emit("thread:changed", { id, changes: ["events-appended"] });
    }

    await advance(2000);
    expect(server.sdk.threads.events.list).toHaveBeenCalledTimes(13);
    expect(shownCommands()).toHaveLength(13);
  });

  it("CMD-15, CMD-17: a 500-thread first load drains while visible and pauses while hidden", async () => {
    const threads = Array.from({ length: 500 }, (_, index) =>
      thread({ id: `thr_${index}`, updatedAt: NOW - index }),
    );
    const server = await startCommands(commandsWorld({ threads }));
    await mountRealCommands(server);
    const readThreads = () =>
      new Set(server.sdk.threads.events.list.mock.calls.map(([input]) => input.threadId));
    const beforeHide = readThreads().size;
    expect(beforeHide).toBeGreaterThan(0);
    expect(beforeHide).toBeLessThan(500);
    visibility = "hidden";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await advance(COMMANDS_SYNC_MS);
    expect(readThreads().size).toBe(beforeHide);

    visibility = "visible";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await advance(9000);
    expect(readThreads().size).toBe(500);
    expect(screen.getByText("No agent commands in the last 7 days.")).toBeInTheDocument();
  });

  it("CMD-18: a real listing failure cannot claim there are no commands", async () => {
    const server = await startCommands(commandsWorld({ threads: [] }));
    const list = server.sdk.threads.list.getMockImplementation()!;
    server.sdk.threads.list.mockRejectedValue(new Error("listing offline"));
    await mountRealCommands(server);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not list threads: listing offline");
    expect(screen.queryByText("No agent commands in the last 7 days.")).toBeNull();

    server.sdk.threads.list.mockImplementation(list);
    await advance(COMMANDS_SYNC_MS);
    expect(screen.getByText("No agent commands in the last 7 days.")).toBeInTheDocument();
  });

  it("CMD-18: a real reset page cannot claim an empty result while buffering rows", async () => {
    const server = await startCommands(
      commandsWorld({
        events: {
          thr_1: [
            request(1, recent),
            ...ran(2, recent, { id: "one", command: "pwd" }),
            ...ran(4, recent + 2000, { id: "two", command: "ls" }),
          ],
        },
      }),
      { rowsPerSync: 1 },
    );
    const prime = server.page();
    await prime.sync();
    await prime.sync();
    const next = deferred<void>();
    const sync = vi.fn(async (input: unknown) => {
      if ((input as CommandsSyncInput).cursor !== null) await next.promise;
      return server.call("commands.sync", input);
    });
    await mountRealCommands(server, sync);
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ cursor: expect.any(String) }));
    expect(screen.queryByText("No agent commands in the last 7 days.")).toBeNull();
    expect(statusLine()).toHaveTextContent("Checking commands…");

    next.resolve();
    await advance(5);
    expect(shownCommands()).toEqual(["ls", "pwd"]);
  });

  it("CMD-18: a real pending forward read suppresses the no-match message", async () => {
    const w = commandsWorld({
      events: { thr_1: [request(1, recent), ...ran(2, recent, { id: "one", command: "pwd" })] },
    });
    const server = await startCommands(w);
    await mountRealCommands(server);
    await advance(COMMANDS_SYNC_MS);
    fireEvent.change(find(), { target: { value: "new command" } });
    expect(screen.getByText("No command matches “new command”.")).toBeInTheDocument();

    const gate = deferred<void>();
    const list = server.sdk.threads.events.list.getMockImplementation()!;
    server.sdk.threads.events.list.mockImplementationOnce(async (input) => {
      await gate.promise;
      return list(input);
    });
    w.events?.thr_1.push(...ran(4, recent + 2000, { id: "two", command: "new command" }));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await advance(COMMANDS_SYNC_MS);
    expect(screen.queryByText("No command matches “new command”.")).toBeNull();
    expect(statusLine()).toHaveTextContent("Checking commands…");

    gate.resolve();
    await advance(COMMANDS_SYNC_MS);
    expect(shownCommands()).toEqual(["new command"]);
  });

  it("CMD-16: a thread removal closes its drawer and clears the selected command", async () => {
    const fake = sample();
    fake.earliest = SINCE - 2 * DAY;
    fake.outputs.set("thr_1/c1", { outcome: "output", text: "recorded", truncation: null });
    await mountCommands(fake);
    fireEvent.click(row("c1"));
    await advance(5);
    expect(within(drawer()).getByRole("button", { name: "Copy output" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    await advance(5);
    expect(row("c1")).toHaveAttribute("data-selected");
    expect(within(drawer()).getByRole("button", { name: "Copy output" })).toBeEnabled();

    fake.remove("thr_1");
    await advance(COMMANDS_SYNC_MS);
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();

    fake.thread(commandThread({ id: "thr_1" }));
    fake.row(commandRow({ itemId: "c1", createdAt: recent }));
    await advance(COMMANDS_SYNC_MS);
    expect(row("c1")).not.toHaveAttribute("data-selected");
    expect(screen.queryByRole("region", { name: "Output" })).toBeNull();
  });

  it.each([false, true])(
    "CMD-16: a restart closes the drawer for a thread missing from the reset (first listing fails: %s)",
    async (listingFails) => {
      const w = commandsWorld({
        events: {
          thr_1: ran(1, recent, { id: "one", command: "pwd", aggregatedOutput: "recorded" }),
        },
      });
      const server = await startCommands(w);
      let call = server.call;
      const sync = vi.fn((input: unknown) => call("commands.sync", input));
      await mountRealCommands(server, sync);
      await advance(COMMANDS_SYNC_MS);
      fireEvent.click(row("one"));
      await advance(5);
      expect(within(drawer()).getByRole("button", { name: "Copy output" })).toBeEnabled();

      const other = server.page();
      await other.sync();
      const listed = w.threads;
      w.threads = [];
      server.emit("thread:changed", { id: "thr_1", changes: ["thread-deleted"] });
      expect((await other.sync()).removedThreadIds).toEqual(["thr_1"]);
      call = await server.restart();

      if (listingFails) {
        server.sdk.threads.list.mockRejectedValueOnce(new Error("listing offline"));
        await advance(COMMANDS_SYNC_MS);
        expect(screen.getByRole("alert")).toHaveTextContent("Could not list threads");
        expect(drawer()).toBeInTheDocument();
      }
      await advance(COMMANDS_SYNC_MS);
      expect(await sync.mock.results.at(-1)?.value).toMatchObject({
        error: null,
        reset: !listingFails,
        more: false,
        removedThreadIds: [],
        threads: [],
      });
      expect(screen.queryByRole("table", { name: "Commands" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Output" })).toBeNull();

      w.threads = listed;
      server.emit("thread:changed", { id: "thr_1", changes: ["thread-created"] });
      await advance(COMMANDS_SYNC_MS + 110);
      expect(row("one")).not.toHaveAttribute("data-selected");
    },
  );

  it("CMD-18, CMD-19: after a restart, a listed thread an offset page missed and whose lookup fails stays shown and unread", async () => {
    const w = commandsWorld({
      events: {
        thr_1: ran(1, recent, { id: "one", command: "pwd", aggregatedOutput: "recorded" }),
      },
    });
    const server = await startCommands(w);
    let call = server.call;
    const sync = vi.fn((input: unknown) => call("commands.sync", input));
    await mountRealCommands(server, sync, () => call("commands.retry", null));
    await advance(COMMANDS_SYNC_MS);
    fireEvent.click(row("one"));
    await advance(5);
    expect(within(drawer()).getByRole("button", { name: "Copy output" })).toBeEnabled();

    const listed = w.threads;
    w.threads = [];
    call = await server.restart();
    const lookup = server.sdk.threads.get.getMockImplementation()!;
    server.sdk.threads.get.mockRejectedValue(
      Object.assign(new Error("HTTP 503: Service Unavailable"), { status: 503 }),
    );
    await advance(COMMANDS_SYNC_MS);
    expect(await sync.mock.results.at(-1)?.value).toMatchObject({
      error: null,
      reset: true,
      more: false,
      removedThreadIds: [],
      progress: { total: 1, read: 0, failed: ["thr_1"] },
    });
    expect(screen.queryByText("No agent commands in the last 7 days.")).toBeNull();
    expect(row("one")).toHaveAttribute("data-selected");
    expect(within(drawer()).getByRole("button", { name: "Copy output" })).toBeEnabled();
    expect(statusLine()).toHaveTextContent("Couldn't check every thread (1 missed)");

    w.threads = listed;
    server.sdk.threads.get.mockImplementation(lookup);
    fireEvent.click(within(statusLine()).getByRole("button", { name: "Retry" }));
    await advance(COMMANDS_SYNC_MS);
    await advance(COMMANDS_SYNC_MS);
    expect(row("one")).toHaveAttribute("data-selected");
    expect(statusLine()).not.toHaveTextContent("Couldn't check every thread");
  });

  it("CMD-15: a real forward read leaves Load older enabled without showing full progress", async () => {
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", createdAt: SINCE - DAY, updatedAt: NOW })],
      events: { thr_1: [request(1, recent), ...ran(2, recent, { id: "one", command: "pwd" })] },
    });
    const server = await startCommands(w);
    await mountRealCommands(server);
    await advance(COMMANDS_SYNC_MS);
    const gate = deferred<[]>();
    server.sdk.threads.events.list.mockReturnValueOnce(gate.promise);
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await advance(COMMANDS_SYNC_MS);
    expect(screen.getByRole("button", { name: "Load older" })).toBeEnabled();
    expect(statusLine()).not.toHaveTextContent("Checking more threads… (1/1)");
    gate.resolve([]);
  });
});

describe("commands page: live output", () => {
  /** A command run through `run`, started 42 s ago, still running. */
  const liveRow = commandRow({
    itemId: "live",
    createdAt: NOW - 42_000,
    command: "npm test",
    outcome: { kind: "running" },
    durationMs: null,
    runs: "npm test",
  });
  const liveFake = () =>
    new FakeCommands([commandThread({ id: "thr_1", turnActive: true })], [liveRow]);
  /** Its terminal, and an older one with the same title. */
  const liveWorld = () =>
    world({
      terminals: [
        { id: "term_old", title: "npm test", threadId: "thr_1", createdAt: NOW - 3_600_000 },
        { id: "term_live", title: "npm test", threadId: "thr_1", createdAt: NOW - 41_000 },
        { id: "term_other", title: "npm test", threadId: "thr_2", createdAt: NOW - 42_000 },
      ],
      terminalOutput: { term_live: ["\x1b[32m✓\x1b[0m a.test.ts\r\n"], term_old: ["old run\r\n"] },
    });
  const exitCell = () => row("live").querySelector("td:nth-last-child(2)") as HTMLElement;

  it("LIVE-12, LIVE-8, CMD-24: a running routed row is linked to its thread's terminal and shows live with its running time", async () => {
    const fake = liveFake();
    await mountPage(liveWorld(), fake.rpc);
    await advance(5);
    expect(exitCell()).toHaveTextContent("live 0:42");
    expect(exitCell()).toHaveAccessibleName("Live, running for 0:42");
    // In the success-tinted pill, with its dot.
    const pill = exitCell().querySelector("[data-live-pill]") as HTMLElement;
    expect(pill).toHaveTextContent("live 0:42");
    expect(pill.className).toContain("--success");
    expect(pill.querySelector("[data-live-dot]")).not.toBeNull();
    await advance(3000);
    expect(exitCell()).toHaveTextContent("live 0:45");
  });

  it("CMD-29, LIVE-8, CMD-28: in a narrow table, Exit keeps the width its live and not started pills need", async () => {
    measuredWidth(384);
    const notStarted = commandRow({
      itemId: "ns",
      createdAt: NOW - 5 * MIN,
      command: "npm run build",
      outcome: { kind: "exit", code: 2 },
      runs: "npm run build",
      notStarted: "sandboxed",
    });
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1", turnActive: true })],
      [liveRow, notStarted],
    );
    await mountPage(liveWorld(), fake.rpc);
    await advance(5);
    expect(exitCell().querySelector("[data-live-pill]")).toHaveTextContent("live 0:42");
    expect(row("ns").querySelector("[data-not-started]")).toHaveTextContent(/^not started$/);
    const cols = [...table().querySelectorAll<HTMLElement>("colgroup > col")];
    expect(cols).toHaveLength(5);
    expect(cols.at(-2)?.style.width).toBe("132px");
  });

  it("LIVE-12, CMD-24: a routed row bb recorded as ended (sent to the background) shows live while its terminal is open, then its outcome again", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1", turnActive: false })],
      [{ ...liveRow, outcome: { kind: "exit", code: 0 }, durationMs: 120 }],
    );
    const w = liveWorld();
    await mountPage(w, fake.rpc);
    await advance(5);
    expect(exitCell()).toHaveTextContent("live 0:42");
    // Its recorded outcome is an exit code, but the live pill needs the wide column.
    expect(exitCol().style.width).toBe("132px");
    fireEvent.click(row("live"));
    await advance(5);
    expect(within(drawer()).getByRole("log", { name: "Live output" })).toHaveTextContent(
      "✓ a.test.ts",
    );
    expect(
      within(drawer())
        .getByText(/running · 0:42/)
        .closest("[data-live-pill]"),
    ).not.toBeNull();
    // Its terminal ends: the recorded outcome shows again.
    w.terminals = (w.terminals ?? []).map((t) => ({ ...t, status: "exited" as const }));
    await advance(LIVE_TERMINALS_MS + 5);
    expect(exitCell()).toHaveTextContent("0");
    expect(exitCell()).not.toHaveTextContent("live");
    expect(within(drawer()).getByText("exit 0")).toBeInTheDocument();
  });

  it("LIVE-12: with no open terminal titled with the command, the row shows running", async () => {
    const fake = liveFake();
    const w = liveWorld();
    w.terminals = (w.terminals ?? []).map((t) => ({ ...t, status: "exited" as const }));
    await mountPage(w, fake.rpc);
    await advance(5);
    expect(exitCell()).toHaveTextContent("running");
    expect(exitCell()).not.toHaveTextContent("live");
  });

  it("LIVE-8, CMD-24: the drawer streams the terminal's output, kept at the end unless scrolled up, with Open terminal and Open in thread", async () => {
    const fake = liveFake();
    const w = liveWorld();
    const { slot } = await mountPage(w, fake.rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    const output = within(drawer()).getByRole("log", { name: "Live output" });
    expect(output).toHaveTextContent("✓ a.test.ts");
    expect(output).not.toHaveTextContent("old run");
    expect(within(drawer()).getByText(/running · 0:42/)).toBeInTheDocument();
    // Scrolled to the end as output arrives…
    Object.defineProperty(output, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(output, "clientHeight", { configurable: true, value: 100 });
    w.terminalOutput?.term_live?.push("✗ b.test.ts\r\n");
    await advance(1000);
    expect(output).toHaveTextContent("✗ b.test.ts");
    expect(output.scrollTop).toBe(900);
    // …unless the user scrolled up.
    output.scrollTop = 200;
    fireEvent.scroll(output);
    Object.defineProperty(output, "scrollHeight", { configurable: true, value: 1200 });
    w.terminalOutput?.term_live?.push("✓ c.test.ts\r\n");
    await advance(1000);
    expect(output).toHaveTextContent("✓ c.test.ts");
    expect(output.scrollTop).toBe(200);
    // Open terminal opens the linked terminal beside Undershell; the page stays.
    const failed = vi.spyOn(toast, "error").mockImplementation(() => "");
    fireEvent.click(within(drawer()).getByRole("button", { name: "Open terminal" }));
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "experimental_openTerminal", options: { terminalId: "term_live" } },
    ]);
    // bb's harness answers false: it says so.
    await advance(5);
    expect(failed).toHaveBeenCalledWith("bb could not open that terminal here.");
    expect(within(drawer()).getByRole("button", { name: "Open in thread" })).toBeInTheDocument();
    expect(within(drawer()).queryByRole("button", { name: "Open thread" })).toBeNull();
  });

  it("LIVE-20, CMD-25: the live drawer draws the terminal's colours in the theme's tokens, and follows Wrap lines", async () => {
    const fake = liveFake();
    const w = liveWorld();
    w.terminalOutput = {
      term_live: ["\x1b[32m✓\x1b[0m a.test.ts\r\n\x1b[1;31m✗ b.test.ts\x1b[0m\x1b[K\r\n"],
    };
    await mountPage(w, fake.rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    const output = within(drawer()).getByRole("log", { name: "Live output" });
    expect(output).toHaveTextContent("✓ a.test.ts✗ b.test.ts");
    const green = output.querySelector('[data-fg="green"]') as HTMLElement;
    expect(green).toHaveTextContent("✓");
    expect(green.className).toContain("var(--success,");
    const red = output.querySelector('[data-fg="red"]') as HTMLElement;
    expect(red).toHaveTextContent("✗ b.test.ts");
    expect(red).toHaveClass("text-[var(--destructive-text,#d85e5e)]", "font-bold");
    expect(output.textContent).not.toContain("[K");
    expect(output).toHaveClass("whitespace-pre-wrap");
    fireEvent.click(within(drawer()).getByRole("button", { name: "Wrap lines" }));
    expect(output).not.toHaveClass("whitespace-pre-wrap");
  });

  it("CMD-27: a live row that ends while Running is on leaves the list but keeps its drawer", async () => {
    const fake = liveFake();
    const w = liveWorld();
    await mountPage(w, fake.rpc);
    await advance(5);
    fireEvent.click(screen.getByRole("button", { name: "Running" }));
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    fake.row({ ...liveRow, outcome: { kind: "exit", code: 0 }, durationMs: 5000 });
    w.terminals = (w.terminals ?? []).map((t) => ({ ...t, status: "exited" as const }));
    await advance(LIVE_TERMINALS_MS + 5);
    expect(document.querySelector('[data-row-key="thr_1/live"]')).toBeNull();
    expect(within(drawer()).getByText("exit 0")).toBeInTheDocument();
  });

  it("LIVE-21: the live dot pulses in the page clock's phase, set when it appears and when the page shows again", async () => {
    const animations: { currentTime: number | null }[] = [];
    Element.prototype.getAnimations = function (this: Element) {
      if (!this.matches("[data-live-dot]")) return [];
      const animation = { currentTime: null as number | null };
      animations.push(animation);
      return [animation as unknown as Animation];
    };
    try {
      await mountPage(liveWorld(), liveFake().rpc);
      await advance(5);
      const dot = exitCell().querySelector("[data-live-dot]") as HTMLElement;
      expect(dot).toHaveClass("us-pulse");
      expect(animations.at(-1)?.currentTime).toBe(performance.now() % PULSE_MS);
      await advance(700);
      const show = (state: DocumentVisibilityState) =>
        act(() => {
          visibility = state;
          document.dispatchEvent(new Event("visibilitychange"));
        });
      await show("hidden");
      expect(document.querySelector("main")).toHaveAttribute("data-motion-paused");
      await show("visible");
      expect(animations.at(-1)?.currentTime).toBe(performance.now() % PULSE_MS);
      expect(document.querySelector("main")).not.toHaveAttribute("data-motion-paused");
    } finally {
      delete (Element.prototype as Partial<Element>).getAnimations;
    }
  });

  it("LIVE-21: a new dot starts in the page clock's phase on its first frame: its delay is set as it is drawn, and stays", async () => {
    await mountPage(liveWorld(), liveFake().rpc);
    await advance(5);
    const dot = exitCell().querySelector("[data-live-dot]") as HTMLElement;
    const delay = () => dot.style.animationDelay;
    // Drawn within the last 5 ms: started that far into the shared cycle.
    const drawnAt = -Number.parseFloat(delay());
    expect(delay()).toMatch(/^-\d+ms$/);
    expect((performance.now() - drawnAt) % PULSE_MS).toBeLessThanOrEqual(5);
    const first = delay();
    await advance(1300);
    expect(exitCell().querySelector("[data-live-dot]")).toBe(dot);
    expect(delay()).toBe(first);
  });

  it("LIVE-21: re-syncing a dot counts its delay, so it lands in the page clock's phase", async () => {
    const animations: { currentTime: number | null }[] = [];
    Element.prototype.getAnimations = function (this: Element) {
      if (!this.matches("[data-live-dot]")) return [];
      const delay = Number.parseFloat((this as HTMLElement).style.animationDelay) || 0;
      const animation = {
        currentTime: null as number | null,
        effect: { getTiming: () => ({ delay }) },
      };
      animations.push(animation);
      return [animation as unknown as Animation];
    };
    try {
      await mountPage(liveWorld(), liveFake().rpc);
      await advance(5);
      const dot = exitCell().querySelector("[data-live-dot]") as HTMLElement;
      await advance(700);
      dot.dispatchEvent(
        Object.assign(new Event("animationstart", { bubbles: true }), {
          animationName: "us-pulse",
        }),
      );
      // Active time = current time − delay: in the page clock's phase.
      const delay = Number.parseFloat(dot.style.animationDelay);
      const active = (animations.at(-1)?.currentTime ?? Number.NaN) - delay;
      expect(active % PULSE_MS).toBe(performance.now() % PULSE_MS);
    } finally {
      delete (Element.prototype as Partial<Element>).getAnimations;
    }
  });

  it("LIVE-21: a dot whose pulse restarts, moved with its row or drawn again, joins the page clock's phase", async () => {
    const animations: { currentTime: number | null }[] = [];
    Element.prototype.getAnimations = function (this: Element) {
      if (!this.matches("[data-live-dot]")) return [];
      const animation = { currentTime: null as number | null };
      animations.push(animation);
      return [animation as unknown as Animation];
    };
    try {
      await mountPage(liveWorld(), liveFake().rpc);
      await advance(5);
      const dot = exitCell().querySelector("[data-live-dot]") as HTMLElement;
      await advance(530);
      // The browser restarts a CSS animation when its element moves in the DOM.
      const before = animations.length;
      dot.dispatchEvent(
        Object.assign(new Event("animationstart", { bubbles: true }), {
          animationName: "us-pulse",
        }),
      );
      expect(animations.length).toBeGreaterThan(before);
      expect(animations.at(-1)?.currentTime).toBe(performance.now() % PULSE_MS);
    } finally {
      delete (Element.prototype as Partial<Element>).getAnimations;
    }
  });

  it("LIVE-21: new output fades in as one batch at the end the pane follows; scrolled up, it comes in with no motion", async () => {
    const w = liveWorld();
    await mountPage(w, liveFake().rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    const output = within(drawer()).getByRole("log", { name: "Live output" });
    // What was there when it opened doesn't move.
    expect(output.querySelector(".us-line-in")).toBeNull();
    w.terminalOutput?.term_live?.push("✗ b.test.ts\r\n✓ c.test.ts\r\n");
    await advance(1000);
    const batches = output.querySelectorAll(".us-line-in");
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveTextContent("✗ b.test.ts✓ c.test.ts");
    Object.defineProperty(output, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(output, "clientHeight", { configurable: true, value: 100 });
    output.scrollTop = 200;
    fireEvent.scroll(output);
    w.terminalOutput?.term_live?.push("✓ d.test.ts\r\n");
    await advance(1000);
    expect(output).toHaveTextContent("✓ d.test.ts");
    expect(output.querySelector(".us-line-in")).toBeNull();
    expect(output.scrollTop).toBe(200);
  });

  it("LIVE-21: a live run that ends while shown swaps to its exit code with a success or destructive tint for 1.2 s; the drawer too", async () => {
    const fake = liveFake();
    const w = liveWorld();
    await mountPage(w, fake.rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    expect(drawer()).toHaveClass("us-drawer-in");
    fake.row({ ...liveRow, outcome: { kind: "exit", code: 1 }, durationMs: 5000 });
    w.terminals = (w.terminals ?? []).map((t) => ({ ...t, status: "exited" as const }));
    await advance(LIVE_TERMINALS_MS + 5);
    expect(exitCell()).toHaveTextContent(/^1$/);
    expect(exitCell()).toHaveClass("us-tint-bad");
    expect(exitCell().querySelector(".us-swap-in")).not.toBeNull();
    const exit = drawer().querySelector("[data-exit]") as HTMLElement;
    expect(exit).toHaveClass("us-swap-in", "us-tint-bad");
    expect(
      within(drawer()).getByRole("button", { name: "Copy output" }).closest(".us-swap-in"),
    ).not.toBeNull();
    await advance(1200);
    expect(exitCell()).not.toHaveClass("us-tint-bad");
    expect(drawer().querySelector("[data-exit]")).not.toHaveClass("us-tint-bad");
  });

  it("LIVE-21: switching the drawer from a live run to one that ended earlier carries no tint", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1", turnActive: true })],
      [
        liveRow,
        commandRow({
          itemId: "done",
          createdAt: NOW - 60 * MIN,
          command: "ls",
          outcome: { kind: "exit", code: 0 },
        }),
      ],
    );
    await mountPage(liveWorld(), fake.rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    expect(within(drawer()).getByText(/running · 0:42/)).toBeInTheDocument();
    fireEvent.click(row("done"));
    await advance(5);
    const exit = drawer().querySelector("[data-exit]") as HTMLElement;
    expect(exit).toHaveTextContent("exit 0");
    expect(exit.className).not.toMatch(/us-tint|us-swap-in/);
  });

  it("LIVE-21: a run already ended when the view opens carries no tint", async () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [{ ...liveRow, outcome: { kind: "exit", code: 0 }, durationMs: 5000 }],
    );
    await mountPage(world({}), fake.rpc);
    await advance(5);
    expect(exitCell()).toHaveTextContent(/^0$/);
    expect(exitCell().className).not.toMatch(/us-tint/);
    expect(exitCell().querySelector(".us-swap-in")).toBeNull();
  });

  it("LIVE-8: once it ends, the row and drawer are as for any completed command", async () => {
    const fake = liveFake();
    fake.outputs.set("thr_1/live", { outcome: "output", text: "done\n", truncation: null });
    const w = liveWorld();
    await mountPage(w, fake.rpc);
    await advance(5);
    fireEvent.click(row("live"));
    await advance(5);
    // A foreground run's terminal closes when its command ends.
    fake.row({ ...liveRow, outcome: { kind: "exit", code: 0 }, durationMs: 5000 });
    w.terminals = (w.terminals ?? []).map((t) => ({ ...t, status: "exited" as const }));
    await advance(LIVE_TERMINALS_MS + 5);
    expect(exitCell()).toHaveTextContent("0");
    expect(within(drawer()).queryByRole("log", { name: "Live output" })).toBeNull();
    expect(within(drawer()).getByText("exit 0")).toBeInTheDocument();
    expect(within(drawer()).getByRole("button", { name: "Open in thread" })).toBeInTheDocument();
  });
});
