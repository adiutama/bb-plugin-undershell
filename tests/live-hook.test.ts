import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { hookDecision, isQuick, runCommandFor } from "../lib/live-commands";
import { shellWord, singleQuoted } from "../lib/shell-words";
import type { FakeThread } from "./fixtures/fake-bb";
import {
  disposeServers,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

afterEach(async () => {
  await disposeServers();
});

/** The hook's stdin, as Claude Code and Codex send it for a Bash call. */
const hookInput = (command: unknown) =>
  JSON.stringify({
    session_id: "s1",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    cwd: "/Users/me/kai",
  });

async function hook(
  command: unknown,
  threadId: string | null = "thr_map",
  permissionMode: FakeThread["permissionMode"] | null = "full",
) {
  const w = servicesWorld();
  for (const t of w.threads) t.permissionMode = permissionMode ?? undefined;
  const server = await startServer(w, servicesMachine());
  return server.runCli(["hook", "--input", hookInput(command)], threadId ? { threadId } : {});
}

/** printf calls that only print: each conversion is on the list, and numeric ones get plain numbers. */
const PRINTS_ONLY = [
  "printf x",
  "printf '%s\\n' a b",
  "printf '%s' -x",
  "printf '%d' -1",
  "printf '%%n' counter",
  "printf '%d\\n' 5",
  "printf '%s %d' 7 5",
  "printf '%5.2f|%x|%X|%o|%e|%E|%g|%G|%i|%u' 1 255 255 8 1 2 3 4 5 6",
  "printf '%-10s|%+d|% d|%#x|%05d' 9 1 2 255 7",
  "printf '%b' 'a=b'",
  "printf '%c' c3=7",
  "printf '%s' c4=7",
  "printf '%s=%s' name value",
  "printf 'done\\n'",
  "printf 'a\\tb\\n'",
  "printf 'a\\\\b'",
  "printf '%s\\t%d\\n' 1 2",
];

/** printf calls whose format sets a variable: %n in bash 3.2 and zsh, a numeric conversion's arithmetic in zsh. */
const SETS_STATE = [
  "printf 'abc%n' counter",
  "printf '%n' v1",
  // R10-W1: zsh decodes a Unicode escape in the format into a conversion first.
  "printf '\\u0025n' v3",
  "printf '\\U00000025d' 'v2=7'",
  "printf '%d' c2=7",
  "printf '%i' c5=1",
  "printf '%x' c6=255",
];

/** Commands that tripped earlier quick checks, and ones agents often write. */
const TRICKY = [
  "npm test",
  "echo $(printf ok)",
  "cat <(printf ok)",
  "echo `date`",
  "echo $'\\'' ; npm test",
  "tail --fol\\\nlow=name f",
  "echo it's",
  "printf '%s\\n' \"a b\" | sort",
  "npm test 2>&1 | tail -5",
  'for f in *.ts; do wc -l "$f"; done',
  "cat <<'EOF'\nhello\nEOF",
  "line one\nline two",
  'echo "it\'s \\"quoted\\""',
  "  npm run build  ",
];

describe("live output: the quick list", () => {
  it.each([
    "ls -la",
    "cat package.json",
    "head -20 README.md",
    "tail -n 50 log.txt",
    "tail -qn 5 a.txt b.txt",
    "wc -l lib/*.ts",
    'grep -rn "foo|bar" lib',
    "rg useSdk components",
    "find . -name '*.ts'",
    "sed -n 1,40p lib/commands.ts",
    "pwd",
    "echo hi",
    "which node",
    "bb status",
    "git status --short",
    "git diff docs",
    "git log --oneline -5",
    "git show HEAD",
    "git branch -a",
    "git rev-parse HEAD",
    "git status && git diff | head -40",
    "ls; pwd",
    "cat a.txt || echo missing",
    "cat a.txt 2>&1 | head",
    "cd ./app && ls",
    // git after -C <folder>.
    "git -C app status",
    "git -C ../other log --oneline -3",
    "git -C 'my app' diff --stat",
    // A redirection is not a word git gets, so it never stands in the folder's place.
    "git -C app status 2>/dev/null",
    "git 2>/dev/null -C app status",
    "git -C 'a<b' status",
    // An echo of the last exit code.
    "echo $?",
    "ls; echo $?",
    'git status; echo "exit $?"',
    'cat a.txt && echo "exit=$?"',
    "grep -q x a.txt || echo exit=$?",
    // echo and printf writing to a file.
    "echo done > out.txt",
    "echo done >> notes.txt",
    "printf 'done\\n' >> notes.txt",
    'printf "%s" x > notes.txt',
    "printf x",
    "printf 'v=%s\\n' x",
    "echo done>out.txt",
    // find, rg and git without an option that runs a program, deletes or writes a file.
    "find src -name '*.ts'",
    "find . -type f -name '*.md' -newer a.txt",
    "rg foo",
    "rg 'a.*b' src",
    "rg --pretty foo",
    "git log",
    "git diff --no-ext-diff",
    "git log --no-textconv -p",
    // The redirections bash and zsh read the same way: <, > and >> after an optional one-digit descriptor, >&N, >&- and &>.
    "ls 2>/dev/null",
    "git status >out",
    "ls &>log",
    "ls >>out",
    "ls 1>>out",
    "cat <app.log",
    "cat 0<app.log",
    "ls >&2",
    "ls 1>&2",
    "ls 2>&-",
    "ls >&-",
    // sed that only prints: -n, and a script of addresses and p.
    "sed -n '10,20p' f",
    "sed -n '/foo/p' f",
    "sed -n '$p' f",
    "sed -n 5p",
    "sed -n '1p;3p' f",
    "sed -n '/a/,/b/p' f",
    "sed -n '3!p' f",
    "sed -nE '/a|b/p' f",
    "sed -n -e 1p -e '$p' f",
    "sed --quiet 2p f",
    // git branch in its listing forms.
    "git branch",
    "git branch -vv",
    "git branch -r --no-column",
    "git branch --list feat",
    "git branch -l feat",
    "git branch --contains HEAD",
    "git branch --merged main",
    "git branch --no-merged=main",
    "git branch --show-current",
    "git branch --sort=-committerdate",
    "git branch --sort -committerdate -a",
    "git branch --color=always -a",
    "git branch --points-at HEAD",
    "git -C app branch -a",
    // The suggested run followed by quick parts.
    "bb undershell run -- 'npm test'; echo $?",
    `bb undershell run -- 'npm test'; echo "exit=$?"`,
    "bb undershell run -- 'echo '\\''hi'\\'''; echo $?",
    "bb undershell run -- 'npm test' | tail -5",
    `/bin/zsh -lc 'bb undershell run -- '\\''npm test'\\''; echo "exit=$?"'`,
  ])("LIVE-4: %s is quick", (command) => {
    expect(isQuick(command)).toBe(true);
  });

  it.each([
    "npm test",
    "tail -f server.log",
    "tail -F server.log",
    "tail -fn 50 server.log",
    "tail -n 50 -qF server.log",
    "tail --follow=name server.log",
    "tail --follow server.log",
    // GNU tail takes any prefix of --follow down to --f.
    "tail --f server.log",
    "tail --fo server.log",
    "tail --foll=name server.log",
    "tail --follo=descriptor server.log",
    "tail -n 5 --fol server.log",
    "tail --retry --f server.log",
    "sed -i s/a/b/ file",
    "git commit -m wip",
    "git push",
    "git status && npm test",
    "ls | xargs npm test",
    "cat package.json; npm run build",
    "pnpm vitest run",
    "ls & npm test",
    "echo $(npm test)",
    "echo `npm test`",
    "cat <(npm test)",
    "echo hi > >(npm test)",
    "export MODE=test",
    "source ./env.sh",
    "source /dev/stdin <<<'npm test'",
    ". ./env.sh",
    // git -C with a folder the check can't read, or a subcommand off the list.
    'git -C "$d" status',
    "git -C $d status",
    "git -C ~ status",
    "git -C {a,b} status",
    "git -C x push",
    "git -C status",
    "git -C",
    "git -Cx status",
    // A redirection in the folder's place: git gets the next word as the folder.
    "git -C </dev/null status push",
    "git -C < /dev/null status push",
    "git -C 2>/dev/null status push",
    "git -C >x status push",
    "git -C &>x status push",
    "git -C app >x push",
    "git -C app 2>&1 push",
    // printf -v sets a variable instead of printing.
    "printf -v CDPATH '%s' /tmp && cd sample",
    "printf -v x hi",
    "printf -vx hi",
    "printf >f -v x hi",
    "printf {-v,x} hi",
    // An option that runs another program, deletes or writes a file.
    "find . -name x -exec npm test ';'",
    "find . -execdir npm test ';'",
    "find . -ok rm '{}' ';'",
    "find . -okdir rm '{}' ';'",
    "find . -delete",
    "find . '-delete'",
    "find . 2>/dev/null -delete",
    "find . -fprint out",
    "find . -fprint0 out",
    "find . -fprintf out '%p'",
    "find . -fls out",
    "find . {-delete,}",
    "find . -name *.ts",
    "rg --pre ./x foo",
    "rg --pre=./x foo",
    "rg --pre-glob '*.gz' --pre ./x foo",
    "rg --pre-glob=*.gz foo",
    "rg {--pre=./x,} foo",
    // R8-W2: rg runs the program --hostname-bin names.
    "rg --hostname-bin ./h foo",
    "rg --hostname-bin=./h foo",
    "rg foo --hostname-bin ./h",
    "git -c core.pager=sh log",
    "git -C app -c core.pager=sh status",
    "git --exec-path=./x status",
    "git log --ext-diff",
    "git diff --textconv",
    "git -C app show --ext-diff",
    // R7-W1: an option after an operand counts, as GNU tools read it, though BSD tools take it as an operand.
    "tail server.log -f",
    "tail server.log --follow",
    "find . -name x -delete",
    "rg foo src --pre ./x",
    "printf x -v y",
    "git branch feat -d",
    "git log main --output=out",
    "sed -n 1p f -e 'w out'",
    // A redirection with no target, or one that stores its file descriptor in a variable.
    "ls >",
    "ls > | wc -l",
    "echo hi {fd}>f",
    // R5-W1: zsh reads >! as one operator, so it runs `npm test` with its output in a file named echo.
    ">! echo npm test",
    // Any other redirection: one bash and zsh read differently, or one the check doesn't take.
    "ls >!f",
    "ls >| f",
    "ls >>|f",
    "ls >>!f",
    "cat <>app.log",
    "cat <<EOF\nx\nEOF",
    "cat <<<x",
    "cat <&0",
    "ls >&f",
    "ls >&10",
    "ls >& 1",
    "ls 10>f",
    "ls 2&>f",
    "ls x&>f",
    "ls &>>log",
    "ls >>&f",
    "ls &>|f",
    "ls 2>&-x",
    "ls 2>&1x",
    // M6-W2: sed that writes, runs a program, reads another file, or anything else but printing.
    "sed -n -i '' 's/a/b/p' f",
    "sed -n -i.bak 1p f",
    "sed -ni 1p f",
    "sed -in 1p f",
    "sed -n --in-place 1p f",
    "sed -n 1p f -i",
    "sed -n -I '' 1p f",
    "sed -n 'w out' f",
    "sed -n '1W out' f",
    "sed -n '1e npm test' f",
    "sed -n 's/a/b/w out' f",
    "sed -n 's/a/b/e' f",
    "sed -n 's/a/b/p' f",
    "sed -n '1r other' f",
    "sed -n '1R other' f",
    "sed -n -f script.sed f",
    "sed -n --file=script.sed f",
    "sed -n -s 1p f",
    "sed -n '1d' f",
    "sed -n '1p;1w out' f",
    "sed -n -e 1p -e 'w out' f",
    "sed -n -e",
    "sed -n",
    "sed -n '\\%a%p' f",
    "sed -n '/a/Ip' f",
    "sed 1p f",
    // M6-N1: git writing its own output to a file.
    "git log --output=out",
    "git diff --output out",
    "git show HEAD --output=out",
    "git -C app log -p --output=out",
    // R5-W3a: git branch that creates, deletes, renames, copies or configures a branch.
    "git branch feat",
    "git branch -d old",
    "git branch -D old",
    "git branch -m old new",
    "git branch -M old new",
    "git branch -c old new",
    "git branch -C old new",
    "git branch -u origin/main",
    "git branch --set-upstream-to=origin/main",
    "git branch --unset-upstream",
    "git branch --edit-description",
    "git branch -f feat main",
    "git branch --track feat origin/feat",
    "git branch -v feat",
    "git branch -a feat",
    "git branch -rd origin/old",
    "git branch --sort x feat",
    "git -C app branch feat",
    // $? only in an echo, and no other $.
    "npm test; echo $?",
    "ls; echo $HOME",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
    "ls; echo ${?}",
    "ls; echo $?$HOME",
    'ls; echo "$? $(npm test)"',
    "ls; printf $?",
    "ls $?",
    "$? ls",
    // A write whose text or target expands.
    "echo $(npm test) > f",
    'printf x > "$f"',
    "printf x > $f",
    "echo hi > `f`",
    "printf x > >(npm test)",
    // The suggested run followed by anything not quick.
    "bb undershell run -- 'x'; npm test",
    "bb undershell run -- 'x' && tail -f app.log",
    "bb undershell run -- 'x' &",
    "bb undershell run -- 'x';",
    "bb undershell run -- 'x'\\''y; npm test",
    "",
  ])("LIVE-4: %s is not quick", (command) => {
    expect(isQuick(command)).toBe(false);
  });

  it("LIVE-3, LIVE-4: a command longer than 4,000 characters is never quick, and the hook denies it fast", async () => {
    const modeOf = async () => "full";
    const decide = (command: string) => hookDecision(hookInput(command), "thr_map", modeOf);
    const echoOf = (length: number) => `echo ${"a".repeat(length - 5)}`;
    expect(echoOf(4_000)).toHaveLength(4_000);
    expect(isQuick(echoOf(4_000))).toBe(true);
    expect(await decide(echoOf(4_000))).toBeNull();
    expect(isQuick(echoOf(4_001))).toBe(false);
    expect((await decide(echoOf(4_001)))?.hookSpecificOutput.permissionDecision).toBe("deny");
    // Within the bound, a long command is read to the end in a loop, never through the error path.
    expect(isQuick(`git branch ${"-l ".repeat(1_300)}`)).toBe(true);
    expect(isQuick(`git branch ${"-l ".repeat(1_300)}; npm test`)).toBe(false);
    expect(isQuick(`sed -n '${"1 , 2 ! p ;".repeat(350)}' f`)).toBe(true);
    expect(isQuick(`sed -n '${" ".repeat(3_900)}' f`)).toBe(false);
    expect(isQuick(`printf '%${"0".repeat(3_980)}d' 5`)).toBe(true);
    expect(isQuick(`printf '%${"0".repeat(3_980)}q' 5`)).toBe(false);
    for (const command of [
      `echo ${"a".repeat(300_000)}`,
      `git branch ${"-l ".repeat(100_000)}`,
      `printf '%${"0".repeat(100_000)}q' x`,
      `printf '%${"0".repeat(100_000)}d' 5`,
      `printf '%${"0".repeat(300_000)}q'; npm test`,
      `sed -n '/${"a".repeat(100_000)}' f`,
      `npm test ${"a ".repeat(150_000)}`,
      `bb >|f undershell run -- 'x'; npm test ${"a ".repeat(150_000)}`,
    ]) {
      const started = performance.now();
      expect(isQuick(command)).toBe(false);
      expect((await decide(command))?.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(performance.now() - started, command.slice(0, 40)).toBeLessThan(500);
    }
    // The run the hook gives for a long command is let through, so the agent is never denied in a loop.
    const long = `npm test ${"a ".repeat(150_000)}`;
    for (const command of [
      runCommandFor(long),
      `${runCommandFor(long)}; echo $?`,
      `/bin/zsh -lc ${singleQuoted(runCommandFor(long))}`,
    ]) {
      const started = performance.now();
      expect(isQuick(command)).toBe(true);
      expect(await decide(command)).toBeNull();
      expect(performance.now() - started).toBeLessThan(500);
    }
    expect(isQuick(`${runCommandFor(long)}; npm test`)).toBe(false);
  });

  it.each([
    {
      program: "tail",
      quick: [
        "tail f",
        "tail -n 5 f",
        "tail -n5 f",
        "tail -n +5 f",
        "tail --lines=5 f",
        "tail --lines 5 f",
        "tail -c 100 f",
        "tail -c100 f",
        "tail --bytes=100 f",
        "tail -q a b",
        "tail --quiet a b",
        "tail --silent a b",
        "tail -v f",
        "tail --verbose f",
        "tail -r f",
        "tail -qn 5 a b",
        "tail -5 f",
        "tail +5 f",
        "tail +5c f",
        "tail f -n 5",
        "tail -",
      ],
      not: [
        "tail -f f",
        "tail -F f",
        "tail --follow f",
        "tail --fo f",
        "tail +1f f",
        "tail +5F f",
        "tail -s 1 f",
        "tail --pid=1 f",
        "tail --retry f",
        "tail -z f",
        "tail --line=5 f",
        "tail +x f",
        "tail -nf f",
      ],
    },
    {
      program: "rg",
      quick: [
        "rg foo",
        "rg -i foo src",
        "rg -S -w foo",
        "rg -uuu foo",
        "rg -iwn foo",
        "rg -e foo -e bar",
        "rg -e -foo",
        "rg -g '*.ts' foo",
        "rg --glob='*.ts' foo",
        "rg --iglob '*.TS' foo",
        "rg -t ts foo",
        "rg -tts foo",
        "rg --type=ts --type-not js foo",
        "rg -l foo",
        "rg --files",
        "rg --files-with-matches foo",
        "rg --files-without-match foo",
        "rg -c foo",
        "rg --count-matches foo",
        "rg -n --no-heading foo",
        "rg -N --with-filename foo",
        "rg --no-filename foo",
        "rg -A 3 -B2 -C 1 foo",
        "rg --context=3 foo",
        "rg -m 1 foo",
        "rg --max-count=1 foo",
        "rg --max-depth 2 foo",
        "rg --hidden --no-ignore --no-ignore-vcs foo",
        "rg -L foo",
        "rg --follow foo",
        "rg -o foo",
        "rg -v foo",
        "rg --json foo",
        "rg --color=never foo",
        "rg --vimgrep foo",
        "rg -0 -l foo",
        "rg --sort path foo",
        "rg --sortr=modified foo",
        "rg --trim foo",
        "rg -U --multiline-dotall foo",
        "rg -P --engine=pcre2 foo",
        "rg --max-filesize 1M foo",
        "rg --type-list",
        "rg --stats foo",
        "rg --column foo",
        "rg -r bar foo",
        "rg --replace=bar foo",
        "rg -z foo",
        "rg --search-zip foo",
        "rg --pretty foo",
        "rg -F -- -foo",
      ],
      not: [
        "rg --pre ./x foo",
        "rg --pre=./x foo",
        "rg --pre-glob '*.gz' foo",
        "rg --hostname-bin ./h foo",
        "rg --hostname-bin=./h foo",
        "rg -e foo --pre ./x",
        "rg --hyperlink-format=default foo",
        "rg --generate=man",
        "rg --type-add 'x:*.x' foo",
        "rg --unknown foo",
        "rg -K foo",
        "rg -iK foo",
        "rg --hidde foo",
      ],
    },
    {
      program: "find",
      quick: [
        "find .",
        "find . -name x",
        "find src -iname x -type f",
        "find . -path ./a -prune -o -print",
        "find . -ipath x -print0",
        "find . -regex x -iregex y",
        "find . -maxdepth 2 -mindepth 1",
        "find . -newer a.txt",
        "find . -mtime -1 -mmin +5 -atime 2 -ctime 3 -amin 1 -cmin 1",
        "find . -size -10k -empty",
        "find . -perm -644 -user me -group staff -links 1",
        "find . -not -name x",
        "find . ! -name x",
        "find . '(' -name a -or -name b ')' -and -type f",
        "find . -name a -a -type f -o -type d",
        "find . -ls",
        "find . -printf '%p'",
        "find -L . -follow",
        "find -H .",
        "find -P .",
        "find -- . -name x",
        "find . -depth -xdev -mount",
        "find . -samefile a -inum 1",
        "find . -wholename x -iwholename y",
        "find . -readable -writable -executable",
      ],
      not: [
        // The value of -name, but the check keeps its whole-word guard.
        "find . -name -delete",
        "find . -exec ls ';'",
        "find . -execdir ls ';'",
        "find . -ok ls ';'",
        "find . -okdir ls ';'",
        "find . -delete",
        "find . -fprint out",
        "find . -fprint0 out",
        "find . -fprintf out '%p'",
        "find . -fls out",
        "find . -quit",
        // After find's --, the expression is still read.
        "find -- . -quit",
        "find . -newermt 2020",
        "find . -unknown",
      ],
    },
    {
      program: "printf",
      quick: PRINTS_ONLY,
      not: [
        "printf -v x hi",
        "printf -vx hi",
        "printf -- x",
        "printf -x",
        ...SETS_STATE,
        "printf '%d' x",
        "printf '%d %s' 5 x",
        "printf '%d' 1+1",
        "printf '%*d' 5 1",
        "printf '%.*f' 2 1",
        "printf '%q' x",
        "printf '%(%Y)T' -1",
        "printf '%1$s' x",
        "printf '%' x",
        "printf 'a%' x",
        "printf '%k' x",
        "printf '%ld' 5",
        // Any backslash escape but \n, \t and \\.
        "printf 'a\\c'",
        "printf '\\x25d' 5",
        "printf '\\045d' 5",
        "printf '\\e[31m'",
        "printf 'a\\'",
        `printf "%'d" 1000`,
        "printf",
      ],
    },
    {
      program: "git diff, log and show",
      quick: [
        "git diff",
        "git diff --stat",
        "git diff --stat=100",
        "git diff --numstat --shortstat",
        "git diff --name-only HEAD~1",
        "git diff --name-status main..feat",
        "git diff --cached",
        "git diff --staged -- docs",
        "git diff -U5",
        "git diff --unified=5",
        "git diff --word-diff",
        "git diff --word-diff=color",
        "git diff --color=always",
        "git diff --no-color",
        "git diff --no-ext-diff --no-textconv",
        "git diff -w -b --ignore-space-change",
        "git diff -M -C",
        "git diff -M50% -C50%",
        "git diff --diff-filter=AM",
        "git diff --diff-filter AM",
        "git diff --relative",
        "git diff --summary",
        "git log -p -u --patch",
        "git log --no-patch -s",
        "git log --oneline --graph --decorate --all",
        "git log --branches",
        "git log -n 5",
        "git log -n5",
        "git log -5",
        "git log --max-count=5",
        "git log --max-count 5",
        "git log --since=2.weeks --until yesterday",
        "git log --author me --grep fix -i",
        "git log -S foo",
        "git log -Sfoo",
        "git log -G foo",
        "git log --format=%H",
        "git log --pretty=oneline",
        "git log --pretty",
        "git log --abbrev-commit",
        "git log --follow -- f",
        "git log --merges --no-merges --first-parent --reverse",
        "git log --date=iso",
        "git log --date short",
        "git show HEAD --stat",
        "git show HEAD:f",
        "git -C app log --oneline -3",
      ],
      not: [
        "git log --output=out",
        "git diff --output out",
        "git diff --ext-diff",
        "git log --textconv",
        "git diff -c",
        "git log --format x",
        "git diff -U 5",
        "git log -O order",
        "git diff --no-index a b",
        // M9-W2: git diff finds --no-index in any slot, even as -S's or -G's value.
        "git diff -S --no-index f g",
        "git diff -G --no-index f g",
        "git diff --stat -- --no-index",
        "git log --unknown",
        "git log --exec=x",
        "git log --author --output=out",
      ],
    },
  ])("LIVE-4: $program is quick only with the options it lists", ({ quick, not }) => {
    for (const command of quick) expect(isQuick(command), command).toBe(true);
    for (const command of not) expect(isQuick(command), command).toBe(false);
  });

  it("LIVE-4: no quick printf sets a variable in bash or zsh, and the formats that do are not quick", () => {
    const shells: [string, string[]][] = [["/bin/bash", ["-c"]]];
    if (ZSH) shells.push([ZSH, ["-f", "-c"]]);
    /** The names in `command` that are unset before it runs and set after, in `shell`. */
    const setBy = ([shell, flags]: [string, string[]], command: string): string[] => {
      const names = [...new Set(command.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])];
      const check = (tag: string) =>
        names.map((name) => `eval '[ -n "\${${name}+x}" ]' && echo ${tag}:${name}`).join("; ");
      const script = `${check("pre")}; ${command} >/dev/null 2>&1; ${check("post")}`;
      const ran = spawnSync(shell, [...flags, script], { encoding: "utf8", timeout: 5000 });
      const lines = ran.stdout.split("\n");
      return names.filter(
        (name) => lines.includes(`post:${name}`) && !lines.includes(`pre:${name}`),
      );
    };
    for (const command of PRINTS_ONLY) {
      expect(isQuick(command), command).toBe(true);
      for (const shell of shells)
        expect(setBy(shell, command), `${shell[0]}: ${command}`).toEqual([]);
    }
    for (const command of SETS_STATE) {
      expect(isQuick(command), command).toBe(false);
      // The probe sees the variable these set in at least one shell.
      expect(
        shells.flatMap((shell) => setBy(shell, command)),
        command,
      ).not.toEqual([]);
    }
  });

  it("LIVE-4: a pipe, ; or && inside quotes does not split the command", () => {
    expect(isQuick("grep 'a; npm test' file")).toBe(true);
    expect(isQuick('echo "x && npm test"')).toBe(true);
  });

  it("LIVE-4: sed reads its options only before its first operand, so no quick sed writes a file with this machine's sed", () => {
    // BSD sed (macOS) stops reading options at the first operand; GNU sed reads them anywhere.
    const commands = [
      "sed -n 'w out' -e 1p f",
      "sed -n 'w out' --expression=1p f",
      "sed -n 1p -e 'w out' f",
      "sed -n 1p f -e 'w out'",
      "sed 'w out' -n f",
      "sed -n -- 'w out' f",
      "sed -n -e 1p f",
      "sed -n 1p f",
      "sed -n -- 1p f",
      "sed -ne 1p -e '$p' f",
    ];
    const bsd = spawnSync("/usr/bin/sed", ["--version"]).status !== 0;
    for (const command of commands) {
      const root = mkdtempSync(join(tmpdir(), "undershell-sed-"));
      try {
        writeFileSync(join(root, "f"), "a\nb\n");
        const ran = spawnSync("/bin/sh", ["-c", command], {
          cwd: root,
          encoding: "utf8",
          env: { PATH: "/usr/bin:/bin" },
          timeout: 5000,
        });
        const wrote = existsSync(join(root, "out"));
        if (isQuick(command)) {
          expect(wrote, command).toBe(false);
          // A quick sed really runs and prints, so the check is not just rejecting what it can't read.
          expect(ran.status, command).toBe(0);
          expect(ran.stdout, command).toMatch(/^a\n/);
        }
        // The case the check once missed: BSD sed runs the operand as its script.
        if (bsd && command === commands[0]) expect(wrote, command).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    expect(commands.filter((command) => isQuick(command))).toEqual([
      "sed -n -e 1p f",
      "sed -n 1p f",
      "sed -n -- 1p f",
      "sed -ne 1p -e '$p' f",
    ]);
  });

  it("LIVE-4: tail's old +N form that follows is not quick, and no quick tail waits with this machine's tail", () => {
    // BSD tail (macOS) reads a first operand +N[bcl] followed by f or F as `-n +N -f`; GNU tail reads it as a file.
    const commands = [
      "tail +1f f",
      "tail +5F f",
      "tail +0cf f",
      "tail +1 f",
      "tail +1c f",
      "tail -n +1 f",
    ];
    const bsd = spawnSync("/usr/bin/tail", ["--version"]).status !== 0;
    // Each one that follows waits for the kill, so run only the quick ones and the one BSD case.
    const run = commands.filter((command) => isQuick(command) || (bsd && command === commands[0]));
    for (const command of run) {
      const root = mkdtempSync(join(tmpdir(), "undershell-tail-"));
      try {
        writeFileSync(join(root, "f"), "a\nb\n");
        const ran = spawnSync("/bin/sh", ["-c", command], {
          cwd: root,
          encoding: "utf8",
          env: { PATH: "/usr/bin:/bin" },
          timeout: 1500,
        });
        if (isQuick(command)) {
          expect(ran.signal, command).toBeNull();
          expect(ran.status, command).toBe(0);
        }
        // The case the check once missed: BSD tail follows and never ends.
        if (bsd && command === commands[0]) expect(ran.signal, command).toBe("SIGTERM");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    expect(commands.filter((command) => isQuick(command))).toEqual([
      "tail +1 f",
      "tail +1c f",
      "tail -n +1 f",
    ]);
  });

  it("LIVE-3, LIVE-4: a program named like an Object member is not quick, and the hook still decides", async () => {
    const modeOf = async () => "full";
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      for (const command of [name, `${name}; sleep 1`, `ls; ${name}`, `git ${name}`]) {
        expect(isQuick(command), command).toBe(false);
        const denial = await hookDecision(hookInput(command), "thr_map", modeOf);
        expect(denial?.hookSpecificOutput.permissionDecision, command).toBe("deny");
      }
    }
  });

  it("LIVE-4: a command it can't read as plain words, quoted words and separators is not quick", () => {
    for (const command of [
      // A backslash, anywhere outside single quotes: an escape or a line joined back up.
      "echo it\\'s; npm test",
      'echo a \\"; npm test',
      "echo a\\; npm test",
      'echo "a \\" ; npm test"',
      "tail --fol\\\nlow=name f",
      "tail -\\\nf f",
      // ANSI-C quoting, and any other $.
      "echo $'\\'' ; npm test",
      "echo $HOME",
      'echo "$(npm test)"',
      // Command and process substitution, quoted or not.
      "echo `date`",
      'echo "`date`"',
      "cat <(printf ok)",
      // A quote left open, and a line break inside a quoted word.
      "echo 'open",
      "echo 'a\nb'",
      'echo "a\nb"',
      // Parentheses: a subshell or a function, never a quick-list program.
      "(npm test)",
    ]) {
      expect(isQuick(command), command).toBe(false);
    }
    // Braces, globs and a leading tilde on an argument of tail, sed or git, which bash expands after the check.
    for (const command of [
      "tail {-f,} app.log",
      "tail -n 5 *",
      "tail -n 5 ?",
      "tail -n 5 [-]f",
      "tail ~-f",
      "sed -n p *.txt",
      "sed -n 1p '{a,b}'",
      "git log {--output=x,}",
      "git diff -- *.ts",
      "git show ~",
      "git status && tail {-f,} app.log",
    ]) {
      expect(isQuick(command), command).toBe(false);
    }
    // The commands whose arguments the check does not test may have them.
    expect(isQuick("cat ~/a.txt lib/*.ts {a,b}.md")).toBe(true);
    expect(isQuick("tail -n 5 a~b")).toBe(true);
    expect(isQuick("echo 'a\\'; npm test")).toBe(false);
    // Inside single quotes anything goes but the quote itself.
    expect(isQuick("grep '$(x) `y` \\z' file")).toBe(true);
  });

  it.each(TRICKY)(
    "LIVE-3, LIVE-4: the run command suggested for %j is quick, bare and as Codex wraps it",
    (command) => {
      const run = runCommandFor(command);
      expect(isQuick(run)).toBe(true);
      expect(isQuick(`/bin/bash -lc ${shellWord(run)}`)).toBe(true);
      expect(isQuick(`/bin/zsh -lc ${doubleQuoted(run)}`)).toBe(true);
    },
  );

  it("LIVE-4: a double-quoted wrapper the shell would expand is not read as the suggested form", () => {
    expect(isQuick(`bash -lc "bb undershell run -- '$(npm test)'"`)).toBe(false);
    expect(isQuick("bash -lc \"bb undershell run -- '`npm test`'\"")).toBe(false);
  });
});

/** The text as one double-quoted shell word. */
const doubleQuoted = (text: string) => `"${text.replace(/[\\"$`]/g, "\\$&")}"`;

/** Commands meant to slip a second command, or a following tail, past the hook. */
const ESCAPES = [
  ...TRICKY,
  ...TRICKY.map(runCommandFor),
  "git status",
  "echo $'\\'' ; ls",
  "echo a; npm test",
  "ls\nnpm test",
  "ls & npm test",
  "ls &>/dev/null; pwd",
  "cat a 2>&1 | head",
  "echo hi > >(npm test)",
  "ls #; npm test",
  "echo 'a;' \"b|c\" && pwd",
  "git status; git log --oneline -1",
  "tail -n 5 log.txt || cat log.txt",
  "ls|wc -l",
  "echo ''\"\"x",
  "bb undershell run -- 'npm test'\\''x'",
  "bb undershell run -- 'a'\\'' ; npm test ; '\\''b'",
  "ls; { npm test; }",
  // The harmless shapes: git -C, an echo of $?, a write, the suggested run then quick parts.
  "git -C app status",
  "git -C app push",
  "ls; echo $?",
  'git status; echo "exit=$?"',
  "npm test; echo $?",
  "printf 'done' >> notes.txt",
  "echo $(npm test) > f",
  `bb undershell run -- 'npm test'; echo "exit=$?"`,
  "bb undershell run -- 'npm test'; npm run build",
  // A redirection in git's folder place, printf -v, and a run call spelled with other blanks or quotes.
  "git -C </dev/null status push",
  "git -C 2>/dev/null status push",
  "git -C app status 2>/dev/null",
  "git 2>/dev/null -C app status",
  "git -C 'a<b' status",
  "printf -v CDPATH '%s' /tmp && cd sample",
  "printf >f -v x hi",
  "printf {-v,x} hi",
  "printf 'v=%s\\n' x",
  "find . -delete",
  "find . {-delete,}",
  "find . -name x -exec npm test ';'",
  "find src -name '*.ts'",
  "rg {--pre=./x,} foo",
  "rg 'a.*b' src",
  "git log --ext-diff",
  // Redirections: the ones on the list, and ones bash and zsh read differently or the check doesn't take.
  ">! echo npm test",
  ">! pwd",
  "ls >!f; pwd",
  "ls >| f",
  "npm test >| out",
  "cat <>app.log",
  "cat <<<'npm test'",
  "npm test <<<x",
  "ls 2>/dev/null",
  "git status >out",
  "ls &>log",
  "ls >>out",
  "cat <app.log",
  "cat 0<app.log -n",
  "ls 2>&1 -la",
  "ls >&2 -la",
  "ls 2>&- -la",
  "ls 10>f npm test",
  "ls 2&>f npm test",
  "ls 2>&-x npm test",
  "ls >&10 npm test",
  "ls &>>log npm test",
  "git branch -a",
  "git branch feat",
  "sed -n '10,20p' app.log",
  "sed -n -i '' 's/a/b/p' app.log",
  "sed -n 'w out' app.log",
  "git log --output=out",
  "git diff --output out",
  "bb >|f undershell run -- 'x'; npm test",
  "bb >!f undershell run -- 'x'; npm test",
  "bb <<<x undershell run -- 'x'; npm test",
  "bb  undershell run -- 'x'; npm test",
  "bb undershell\trun -- 'x'; npm test",
  `bb "undershell" run -- 'x'; npm test`,
  "bb 2>/dev/null undershell run -- 'x'; npm test",
  `bash -lc "bb  undershell run -- 'x'; npm test"`,
  // Braces, globs and a tilde, which bash expands after the check.
  "ls {a,b}",
  "cat {a,b}.md *.log ~",
  "tail {-f,} app.log",
  "tail -n 5 *",
  "tail -n 5 ?f",
  "tail -n 5 [-]f",
  "tail ~",
  "sed -n p *",
  "git log {--output=x,}",
  "git show ~",
  // Codex's wrapper, single-quoted and double-quoted.
  "/bin/bash -lc 'git status'",
  "/bin/zsh -lc 'npm test'",
  "bash -lc 'tail {-f,} app.log'",
  "bash -lc 'ls; npm test'",
  `/bin/bash -lc ${shellWord(runCommandFor("npm test 2>&1 | tail"))}`,
  'bash -lc "git status"',
  'bash -lc "tail -n 5 *"',
  `bash -lc "bb undershell run -- '$(printf x >&2)'"`,
  `bash -lc "bb undershell run -- 'npm test'; $(printf x)"`,
  'bash -lc "ls `npm test`"',
  '/bin/zsh -lc "ls ~ $HOME"',
  `/bin/zsh -lc ${doubleQuoted(runCommandFor("npm test"))}`,
  // bash drops a backslash-newline inside double quotes.
  "bash -lc \"echo 'first\\\nsecond'\"",
  "bash -lc \"npm test 'first\\\nsecond'\"",
  // zsh expands a word that starts with `=` to a command's path.
  "npm test =ls",
  "bash -lc 'npm test =ls'",
];

/** zsh, the shell agents run commands in on macOS; the zsh cases are skipped without it. */
const ZSH = ["/bin/zsh", "/usr/bin/zsh"].find(existsSync);

/** Codex's wrapper as the whole command: a shell called with one single-quoted script. */
const SINGLE_QUOTED_WRAPPER = /^\s*(?:\/[\w.+-]+)*\/?(?:ba|z)?sh -lc (?:'[^']*'|\\')+\s*$/;

/** LIVE-4: `cd` runs in the agent's own shell; `export` and `source` are redirected (null) like any other command. */
const SHELL_STATE_CASES = new Map<string, string[][] | null>([
  ["cd ./app", [["cd", "./app"]]],
  ["cd './my app' && pwd", [["cd", "./my app"], ["pwd"]]],
  ["/bin/zsh -lc 'cd ./app && ls'", [["cd", "./app"], ["ls"]]],
  ["cd $HOME", null],
  ["cd ./app && npm test", null],
  ["export MODE=test", null],
  ["source './test env.sh'", null],
  ["source /dev/stdin <<<'npm test'", null],
  ["/bin/zsh -lc 'cd ./app && export MODE=test; source ./env.sh'", null],
  ["cd ./app; . ./env.sh", null],
  ["export MODE=`echo test`", null],
  ["source ./test\\ env.sh", null],
  ["source <(echo test)", null],
  ["export MODE='test", null],
]);

describe.each(["bash", "zsh"] as const)("live output: what %s runs after the hook", (shell) => {
  it.skipIf(shell === "zsh" && !ZSH).each([...ESCAPES, ...SHELL_STATE_CASES.keys()])(
    "LIVE-3, LIVE-4: for %j, the shell runs only quick programs, or the suggested run gets the command byte for byte",
    async (command) => {
      const server = await startServer(servicesWorld(), servicesMachine());
      const decide = async (text: string) => {
        const result = await server.runCli(["hook", "--input", hookInput(text)], {
          threadId: "thr_map",
        });
        return result.stdout ? JSON.parse(result.stdout) : null;
      };
      const denial = await decide(command);
      const expected = SHELL_STATE_CASES.get(command);
      if (expected === null) expect(denial).not.toBeNull();
      else if (expected !== undefined) expect(denial).toBeNull();
      if (denial === null) {
        const ran = programsIn(runIn(shell, command));
        if (expected !== undefined) expect(ran).toEqual(expected);
        for (const words of ran) {
          expect(ranQuick(words), words.join(" ")).toBe(true);
        }
        return;
      }
      const reason: string = denial.hookSpecificOutput.permissionDecisionReason;
      // A command that holds a run, as the shell builds its words, gets no run to wrap it in.
      const holdsRun = runIn(shell, command).some(
        ([program, group, action]) =>
          program === "bb" && group === "undershell" && action === "run",
      );
      if (holdsRun || command.includes("bb undershell run")) {
        expect(reason).not.toMatch(/Run this instead/);
        return;
      }
      const suggested =
        /Run this instead: ([\s\S]*?)\nIt runs in this thread's terminal/.exec(reason)?.[1] ?? "";
      // What the agent's shell would have run: the script a single-quoted wrapper's shell gets, else the command as written.
      const script = runIn(shell, command).find(([name]) => name === SHELL_SCRIPT)?.[1];
      const original = SINGLE_QUOTED_WRAPPER.test(command) ? script : command;
      for (const run of [suggested, `/bin/bash -lc ${shellWord(suggested)}`]) {
        expect(await decide(run), run).toBeNull();
        const ran = programsIn(runIn(shell, run));
        expect(ran, run).toEqual([["bb", "undershell", "run", "--", original]]);
      }
    },
  );
});

/** A word as the quick check reads it whole: single-quoted, else double-quoted; null when neither holds it. */
function quoted(word: string): string | null {
  if (!/['\n]/.test(word)) return `'${word}'`;
  return /["$`\\\n]/.test(word) ? null : `"${word}"`;
}

/** A program bash ran, by its words, is quick: written with plain quotes, or as `run`'s suggested form. */
const ranQuick = (words: readonly string[]) =>
  isQuick(words.map((word) => quoted(word) ?? "$unreadable").join(" ")) ||
  isQuick(words.map(shellWord).join(" "));

/** How the stub of a `<shell> -lc` wrapper records the script it was given. */
const SHELL_SCRIPT = "<shell -lc>";

/** What ran, without the wrappers' records. */
const programsIn = (ran: string[][]) => ran.filter(([name]) => name !== SHELL_SCRIPT);

/** The quick-list programs bash would find on PATH. */
const STUB_PROGRAMS = [
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "sed",
  "which",
  "bb",
  "git",
];

/** Every bash builtin, so a builtin records itself too. */
const BUILTINS = spawnSync("/bin/bash", ["-c", "compgen -b"], { encoding: "utf8" })
  .stdout.split("\n")
  .filter((name) => name !== "");

/** The wrapper shells, and the shell each one's script runs in: zsh's in zsh where there is one. */
const WRAPPERS: readonly (readonly [string, "bash" | "zsh"])[] = [
  ["bash", "bash"],
  ["sh", "bash"],
  ["/bin/bash", "bash"],
  ["/bin/sh", "bash"],
  ["zsh", ZSH ? "zsh" : "bash"],
  ["/bin/zsh", ZSH ? "zsh" : "bash"],
];

/** How a stubbed shell starts another one with its prelude, through `env` so the stub functions don't catch it. */
const STUBBED = {
  bash: '/usr/bin/env /bin/bash -c "$PRELUDE$2"',
  zsh: `/usr/bin/env ${ZSH} -f -c "$ZPRELUDE" zsh "$2"`,
} as const;

/**
 * Preludes that turn every builtin, and every unknown command, into a stub
 * that records its words, and every `<shell> -lc <script>` wrapper (Codex's)
 * into one that records the script and runs it in that shell, stubbed the
 * same way, so nothing really runs. zsh's builtins are disabled, so they
 * reach the unknown-command stub.
 */
const PRELUDE = [
  ...BUILTINS.map((name) => `${name}() { "$RECORD" ${name} "$@"; }`),
  'command_not_found_handle() { "$RECORD" "$@"; }',
  ...WRAPPERS.map(
    ([wrapper, runsIn]) =>
      `${wrapper}() { case "$1:$#" in -lc:2) "$RECORD" '${SHELL_SCRIPT}' "$2"; ${STUBBED[runsIn]} ;; *) "$RECORD" ${wrapper} "$@" ;; esac; }`,
  ),
  "",
].join("\n");

const ZPRELUDE = [
  'command_not_found_handler() { "$RECORD" "$@"; }',
  'function cd { "$RECORD" cd "$@"; }',
  ...WRAPPERS.map(
    ([wrapper, runsIn]) =>
      `function ${wrapper} { if [[ $1 == -lc && $# == 2 ]]; then "$RECORD" '${SHELL_SCRIPT}' "$2"; ${STUBBED[runsIn]}; else "$RECORD" ${wrapper} "$@"; fi }`,
  ),
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a zsh parameter expansion, not a template.
  "eval 'disable ${(k)builtins}\n'\"$1\"",
].join("\n");

/** The stub programs and the recorder, written once: macOS checks each new executable the first time it runs. */
let stubs: { root: string; bin: string; record: string } | undefined;

function stubPrograms() {
  if (stubs) return stubs;
  const root = mkdtempSync(join(tmpdir(), "undershell-stubs-"));
  const bin = join(root, "bin");
  const record = join(root, "record");
  mkdirSync(bin);
  const writes = '#!/bin/sh\nprintf "%s\\0" "$@" >>"$LOG"; printf "\\036" >>"$LOG"\n';
  writeFileSync(record, writes, { mode: 0o755 });
  const stub = `#!/bin/sh\nexec "$RECORD" "\${0##*/}" "$@"\n`;
  for (const name of STUB_PROGRAMS) writeFileSync(join(bin, name), stub, { mode: 0o755 });
  stubs = { root, bin, record };
  return stubs;
}

afterAll(() => {
  if (stubs) rmSync(stubs.root, { recursive: true, force: true });
});

/**
 * What the shell runs for `command`, each program by its words, every program
 * a stub. It runs in a folder that holds files named `-f` and `--follow=name`,
 * with HOME set to `--follow=name`, so an expanded brace, glob or tilde shows
 * up in the words a program gets.
 */
function runIn(shell: "bash" | "zsh", command: string): string[][] {
  const { bin, record } = stubPrograms();
  const root = mkdtempSync(join(tmpdir(), "undershell-quick-"));
  try {
    const work = join(root, "work");
    mkdirSync(work);
    for (const name of ["-f", "--follow=name", "app.log"]) writeFileSync(join(work, name), "");
    const log = join(root, "ran.log");
    const [program, args] =
      shell === "zsh"
        ? [ZSH ?? "zsh", ["-f", "-c", ZPRELUDE, "zsh", command]]
        : ["/bin/bash", ["-c", PRELUDE + command]];
    const ran = spawnSync(program, args, {
      cwd: work,
      encoding: "utf8",
      env: { PATH: bin, LOG: log, RECORD: record, PRELUDE, ZPRELUDE, HOME: "--follow=name" },
      timeout: 5000,
    });
    const text = existsSync(log) ? readFileSync(log, "utf8") : "";
    const recorded = text
      .split("\x1e")
      .filter((line) => line !== "")
      .map((line) => line.split("\0").slice(0, -1));
    // bash before 4 has no command_not_found_handle: it says so on stderr.
    const missing = [...ran.stderr.matchAll(/: ([^:\n]+): command not found/g)].map(([, name]) => [
      name ?? "",
    ]);
    return [...recorded, ...missing];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("live output: the hook", () => {
  it("LIVE-3: denies a command that is not quick, with the exact run command and how to wait", async () => {
    const result = await hook("npm test");
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout ?? "");
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    const reason: string = output.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("bb undershell run -- 'npm test'");
    // LIVE-2: what the agent needs to know before it waits.
    expect(reason).toContain('terminal titled "npm test"');
    expect(reason).toMatch(/keeps running/);
    expect(reason).toMatch(/longer (Bash )?timeout/i);
    // LIVE-16: another guard's block stands.
    expect(reason).toMatch(/another hook or a permission rule blocked/);
    expect(reason).toMatch(/do not run it through bb undershell run/i);
    expect(output.hookSpecificOutput).not.toHaveProperty("updatedInput");
  });

  it("LIVE-3: single-quotes the command as one argument, so no shell expands any of it", async () => {
    const command = "npm test 2>&1 | tail -5";
    const result = await hook(command);
    const reason = JSON.parse(result.stdout ?? "").hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain(runCommandFor(command));
    expect(runCommandFor(command)).toBe("bb undershell run -- 'npm test 2>&1 | tail -5'");
    expect(runCommandFor("echo 'it'")).toBe("bb undershell run -- 'echo '\\''it'\\'''");
    // Plain words too: zsh expands a word that starts with `=`.
    expect(runCommandFor("npm test")).toBe("bb undershell run -- 'npm test'");
    expect(runCommandFor("npm test =ls")).toBe("bb undershell run -- 'npm test =ls'");
  });

  it("LIVE-3: a bb undershell call lets only its own part run, not the parts after it", async () => {
    const command = "bb undershell services && npm run build";
    const result = await hook(command);
    const output = JSON.parse(result.stdout ?? "");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain(runCommandFor(command));
  });

  it("LIVE-3: reads a command Codex sends as <shell> -lc '…' as the command inside", async () => {
    const result = await hook("/bin/zsh -lc 'npm test'");
    const reason = JSON.parse(result.stdout ?? "").hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("Run this instead: bb undershell run -- 'npm test'\n");
    // The suggested command, wrapped the same way, is let through: no deny loop.
    for (const command of [
      `bash -lc "bb undershell run -- 'npm test'"`,
      `/bin/bash -lc 'bb undershell run -- '\\''npm test 2>&1 | tail'\\'''`,
      "/bin/zsh -lc 'git status'",
    ]) {
      expect((await hook(command)).stdout ?? "").toBe("");
    }
  });

  it("LIVE-3, LIVE-4: only sh, bash or zsh by name is read as Codex's <shell> -lc wrapper", async () => {
    for (const command of [
      "/bin/zsh -lc 'ls'",
      "/bin/bash -lc 'ls'",
      "/usr/local/bin/zsh -lc 'ls'",
      "bash -lc 'ls'",
      "sh -lc 'ls'",
    ]) {
      expect(isQuick(command), command).toBe(true);
    }
    // R11-W1: a program whose name only ends in sh is that program, not a shell.
    for (const command of [
      "/usr/bin/ssh -lc 'ls'",
      "/tmp/evilsh -lc 'ls'",
      "/x/fixture-wish -lc 'ls'",
      "/tmp/sh/evilsh -lc 'ls'",
    ]) {
      expect(isQuick(command), command).toBe(false);
      const reason = JSON.parse((await hook(command)).stdout ?? "").hookSpecificOutput
        .permissionDecisionReason;
      expect(reason, command).toContain(`Run this instead: ${runCommandFor(command)}\n`);
    }
    // Over the 4,000-character bound too.
    const run = runCommandFor(`npm test ${"a ".repeat(3_000)}`);
    expect(isQuick(`/bin/zsh -lc ${singleQuoted(run)}`)).toBe(true);
    expect(isQuick(`/x/fixture-wish -lc ${singleQuoted(run)}`)).toBe(false);
  });

  it("LIVE-3, LIVE-4: a run longer than 4,000 characters that is not single-quoted is told to quote it", async () => {
    const long = `npm test ${"a ".repeat(2_500)}`;
    for (const command of [`bb undershell run -- ${long}`, `bb undershell run -- "${long}"`]) {
      expect(isQuick(command)).toBe(false);
      const reason: string = JSON.parse((await hook(command)).stdout ?? "").hookSpecificOutput
        .permissionDecisionReason;
      expect(reason).toMatch(/longer than 4,000 characters/);
      expect(reason).toContain("bb undershell run -- '<command>'");
      expect(reason).toMatch(/single-quoted as one word/);
      expect(reason).not.toMatch(/run each bb undershell run call/i);
      // LIVE-2 and LIVE-16 hold for this reason too.
      expect(reason).toMatch(/keeps running/);
      expect(reason).toMatch(/do not run it through bb undershell run/i);
    }
    // The single-quoted run with a part after it that isn't quick still gets the split reason.
    const reason: string = JSON.parse((await hook(`${runCommandFor(long)}; npm test`)).stdout ?? "")
      .hookSpecificOutput.permissionDecisionReason;
    expect(reason).toMatch(/run each bb undershell run call as its own command/i);
  });

  it("LIVE-3: never suggests a run that wraps a bb undershell run", async () => {
    for (const command of [
      "bb undershell run -- 'npm test'; npm run build",
      `bash -lc "bb undershell run -- '$(printf x >&2)'"`,
      `bash -lc "bb undershell run -- 'npm test'; echo $?"`,
      // The call as the shell builds its words: other blanks, quotes or a redirection between them.
      "bb  undershell run -- 'npm test'; npm run build",
      "npm run build; bb undershell\t run -- 'npm test'",
      `bb "undershell" r'un' -- 'npm test'; npm run build`,
      "bb 2>/dev/null undershell run -- 'npm test'; npm run build",
      `bash -lc "bb  undershell run -- 'x'; npm test"`,
      // R5-W2: a redirection operator the check doesn't take, between the words the shell builds.
      "bb >|f undershell run -- 'npm test'; npm run build",
      "bb >!f undershell run -- 'npm test'; npm run build",
      "bb >|'a b' undershell run -- 'npm test'; npm run build",
      "bb <<<x undershell run -- 'npm test'; npm run build",
      "bb 2>&1 undershell run -- 'npm test'; npm run build",
      `bash -lc "bb >|f undershell run -- 'npm test'; npm run build"`,
    ]) {
      const output = JSON.parse((await hook(command)).stdout || "null");
      expect(output?.hookSpecificOutput.permissionDecision, command).toBe("deny");
      const reason: string = output.hookSpecificOutput.permissionDecisionReason;
      expect(reason, command).not.toMatch(/Run this instead/);
      expect(reason).not.toContain(runCommandFor(command));
      expect(reason).toMatch(/run each bb undershell run call as its own command/i);
      expect(reason).toMatch(/This command may hold a bb undershell run/);
      expect(reason).toContain("bb undershell run -- '<the rest>'");
      // LIVE-2 and LIVE-16 hold for this reason too.
      expect(reason).toMatch(/keeps running/);
      expect(reason).toMatch(/longer (Bash )?timeout/i);
      expect(reason).toMatch(/do not run it through bb undershell run/i);
    }
  });

  it("LIVE-3: denies a double-quoted <shell> -lc wrapper the shell would expand, and suggests running it whole", async () => {
    for (const command of [
      'bash -lc "git status; echo `npm test`"',
      `/bin/zsh -lc "ls $(npm test)"`,
    ]) {
      const output = JSON.parse((await hook(command)).stdout || "null");
      expect(output?.hookSpecificOutput.permissionDecision, command).toBe("deny");
      expect(output.hookSpecificOutput.permissionDecisionReason).toContain(
        `Run this instead: ${runCommandFor(command)}\n`,
      );
    }
  });

  it("LIVE-3: gives run a single-quoted wrapper's script, and a double-quoted wrapper whole, decoding nothing", async () => {
    for (const [command, run] of [
      ["bash -lc 'npm test'", "npm test"],
      ['bash -lc "npm test"', 'bash -lc "npm test"'],
      [`/bin/zsh -lc "rg -n 'x' docs; npm test"`, `/bin/zsh -lc "rg -n 'x' docs; npm test"`],
      ["bash -lc \"npm test 'a\\\nb'\"", "bash -lc \"npm test 'a\\\nb'\""],
    ]) {
      const reason = JSON.parse((await hook(command)).stdout || "null")?.hookSpecificOutput
        .permissionDecisionReason;
      expect(reason, command).toContain(`Run this instead: ${runCommandFor(run)}\n`);
    }
  });

  it.each([
    ["outside bb", "npm test", null],
    ["a quick command", "git status", "thr_map"],
    ["a command already through bb undershell", "bb undershell run -- npm test", "thr_map"],
    [
      "the suggested run followed by an echo of its exit code",
      `bb undershell run -- 'npm test 2>&1 | tail -5'; echo "exit=$?"`,
      "thr_map",
    ],
    ["a command that is not a string", 42, "thr_map"],
  ])("LIVE-3: lets %s run unchanged", async (_name, command, threadId) => {
    const result = await hook(command, threadId);
    expect(result.exitCode).toBe(0);
    expect(result.stdout ?? "").toBe("");
  });

  it.each([
    ["Accept Edits", "accept-edits"],
    ["Approve for me", "auto"],
    ["unknown", null],
  ] as const)(
    "LIVE-14: lets a long command run where the agent runs it when the thread's mode is %s",
    async (_name, mode) => {
      const result = await hook("npm test", "thr_map", mode);
      expect(result.exitCode).toBe(0);
      expect(result.stdout ?? "").toBe("");
    },
  );

  it("LIVE-14: lets the command run when bb cannot say the thread's mode", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    server.harness.sdk.stub("threads.defaultExecutionOptions", (async () => {
      throw Object.assign(new Error("boom"), { status: 500 });
    }) as any);
    const result = await server.runCli(["hook", "--input", hookInput("npm test")], {
      threadId: "thr_map",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout ?? "").toBe("");
  });

  it("LIVE-3: lets the command run when the hook's input is not what it expects", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    for (const input of ["not json", "[]", "{}", JSON.stringify({ tool_input: null })]) {
      const result = await server.runCli(["hook", "--input", input], { threadId: "thr_map" });
      expect(result.exitCode).toBe(0);
      expect(result.stdout ?? "").toBe("");
    }
  });
});
