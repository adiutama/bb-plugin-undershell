import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOOK_COMMAND, HOOK_TIMEOUT_SECONDS } from "../lib/live-setup";
import {
  disposeServers,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "undershell-setup-"));
});

afterEach(async () => {
  await disposeServers();
  await rm(home, { recursive: true, force: true });
});

const CLAUDE = () => join(home, ".claude", "settings.json");
const CODEX = () => join(home, ".codex", "hooks.json");

/** The user's own settings: another hook on Bash, and settings that are not hooks. */
const USER_CLAUDE = {
  model: "opus",
  permissions: { allow: ["Bash(ls:*)"] },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "rtk hook claude" }] }],
    Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
  },
};
const USER_CODEX = {
  hooks: {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ type: "command", command: "sh guard.sh", async: false }] },
    ],
  },
};

async function writeJson(path: string, value: unknown) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function setup(...args: string[]) {
  const server = await startServer(servicesWorld(), servicesMachine(), { live: { home } });
  return server.runCli(["setup", ...args]);
}

const ourGroups = (config: any, matcher: string) =>
  (config.hooks?.PreToolUse ?? []).filter((group: any) =>
    group.hooks.some((hook: any) => hook.command === HOOK_COMMAND && group.matcher === matcher),
  );

describe("live output: setup", () => {
  it("LIVE-5: adds the hook to Claude Code and Codex, keeping everything else in both files", async () => {
    await writeJson(CLAUDE(), USER_CLAUDE);
    await writeJson(CODEX(), USER_CODEX);
    const result = await setup();
    expect(result.exitCode).toBe(0);
    const claude = await readJson(CLAUDE());
    const codex = await readJson(CODEX());
    expect(ourGroups(claude, "Bash")).toHaveLength(1);
    expect(ourGroups(codex, "^Bash$")).toHaveLength(1);
    // Everything the user had is still there, as it was.
    expect(claude.model).toBe("opus");
    expect(claude.permissions).toEqual(USER_CLAUDE.permissions);
    expect(claude.hooks.Stop).toEqual(USER_CLAUDE.hooks.Stop);
    expect(claude.hooks.PreToolUse[0]).toEqual(USER_CLAUDE.hooks.PreToolUse[0]);
    expect(codex.hooks.PreToolUse[0]).toEqual(USER_CODEX.hooks.PreToolUse[0]);
    expect(result.stdout).toContain("Claude Code");
    expect(result.stdout).toContain(
      "In Codex, review and trust the new hook with /hooks before it runs.",
    );
  });

  it("LIVE-5: the hook does nothing outside bb and lets the command run when bb fails", () => {
    expect(HOOK_COMMAND).toBe(
      '[ -z "$BB_THREAD_ID" ] || bb undershell hook --input-stdin 2>/dev/null || true',
    );
  });

  it("LIVE-5: gives the hook a short timeout, so a hung bb lets the command run", async () => {
    await setup();
    const hookOf = (config: any) =>
      config.hooks.PreToolUse.flatMap((group: any) => group.hooks).find(
        (hook: any) => hook.command === HOOK_COMMAND,
      );
    expect(hookOf(await readJson(CLAUDE())).timeout).toBe(HOOK_TIMEOUT_SECONDS);
    expect(hookOf(await readJson(CODEX())).timeout).toBe(HOOK_TIMEOUT_SECONDS);
    expect(HOOK_TIMEOUT_SECONDS).toBeLessThanOrEqual(10);
  });

  it("LIVE-5: creates the files when they are missing", async () => {
    const result = await setup();
    expect(result.exitCode).toBe(0);
    expect(ourGroups(await readJson(CLAUDE()), "Bash")).toHaveLength(1);
    expect(ourGroups(await readJson(CODEX()), "^Bash$")).toHaveLength(1);
  });

  it("LIVE-5: is idempotent", async () => {
    await writeJson(CLAUDE(), USER_CLAUDE);
    await setup();
    const once = await readFile(CLAUDE(), "utf8");
    const again = await setup();
    expect(await readFile(CLAUDE(), "utf8")).toBe(once);
    expect(again.stdout).toMatch(/already/);
  });

  it("LIVE-5: --dry-run prints the change and writes nothing", async () => {
    await writeJson(CLAUDE(), USER_CLAUDE);
    const before = await readFile(CLAUDE(), "utf8");
    const result = await setup("--dry-run");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("would add");
    expect(result.stdout).toContain(HOOK_COMMAND.replaceAll('"', '\\"'));
    expect(await readFile(CLAUDE(), "utf8")).toBe(before);
    await expect(stat(CODEX())).rejects.toThrow();
  });

  it("LIVE-5: --remove takes the hook out and leaves the user's settings as they were", async () => {
    await writeJson(CLAUDE(), USER_CLAUDE);
    await writeJson(CODEX(), USER_CODEX);
    await setup();
    const result = await setup("--remove");
    expect(result.exitCode).toBe(0);
    expect(await readJson(CLAUDE())).toEqual(USER_CLAUDE);
    expect(await readJson(CODEX())).toEqual(USER_CODEX);
    const dry = await setup("--remove", "--dry-run");
    expect(dry.stdout).toMatch(/not set up/);
  });

  it("LIVE-5: a settings file that is a symlink stays one; its target is changed", async () => {
    const target = join(home, "dotfiles", "claude-settings.json");
    await writeJson(target, USER_CLAUDE);
    await mkdir(join(home, ".claude"), { recursive: true });
    await symlink(target, CLAUDE());
    await setup();
    expect((await lstat(CLAUDE())).isSymbolicLink()).toBe(true);
    expect(ourGroups(await readJson(target), "Bash")).toHaveLength(1);
    const removed = await setup("--remove");
    expect(removed.exitCode).toBe(0);
    expect((await lstat(CLAUDE())).isSymbolicLink()).toBe(true);
    expect(await readJson(target)).toEqual(USER_CLAUDE);
  });

  it("LIVE-5: leaves a symlink to a missing file as it is and says so", async () => {
    await mkdir(join(home, ".claude"), { recursive: true });
    await symlink(join(home, "dotfiles", "gone.json"), CLAUDE());
    const result = await setup();
    expect(result.exitCode).not.toBe(0);
    expect((await lstat(CLAUDE())).isSymbolicLink()).toBe(true);
    expect(result.stdout).toMatch(/settings\.json\): not changed/);
  });

  it("LIVE-5: leaves a file it cannot read as JSON untouched and says so", async () => {
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(CLAUDE(), "{ not json");
    const result = await setup();
    expect(result.exitCode).not.toBe(0);
    expect(await readFile(CLAUDE(), "utf8")).toBe("{ not json");
    expect(`${result.stdout}${result.stderr}`).toContain("settings.json");
    // The other file is still set up.
    expect(ourGroups(await readJson(CODEX()), "^Bash$")).toHaveLength(1);
  });
});
