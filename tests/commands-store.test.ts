import { describe, expect, it, vi } from "vitest";
import type { CommandsSync } from "../lib/commands-contract";
import { CommandsStore } from "../lib/commands-store";
import { NOW, SINCE } from "./fixtures/commands-world";
import { commandRow, commandThread, FakeCommands } from "./fixtures/fake-commands";

describe("commands store", () => {
  it("CMD-17: an answer that changes nothing publishes no snapshot; one that adds a row keeps the other rows as they were", () => {
    const fake = new FakeCommands(
      [commandThread({ id: "thr_1" })],
      [commandRow({ itemId: "c1", createdAt: NOW - 2000 })],
    );
    const store = new CommandsStore();
    const sync = () =>
      fake.rpc["commands.sync"]({ since: store.since(SINCE), cursor: store.getSnapshot().cursor });
    store.synced(sync() as CommandsSync);
    const listener = vi.fn();
    store.subscribe(listener);
    const quiet = store.getSnapshot();

    // Same cursor, same progress (a new but equal object), no rows, threads or removals.
    store.synced(sync() as CommandsSync);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(quiet);

    fake.row(commandRow({ itemId: "c2", createdAt: NOW - 1000 }));
    store.synced(sync() as CommandsSync);
    expect(listener).toHaveBeenCalledTimes(1);
    const [added, kept] = store.getSnapshot().rows;
    expect(added?.itemId).toBe("c2");
    expect(kept).toBe(quiet.rows[0]);
  });
});
