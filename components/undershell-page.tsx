// The plugin's page and its title bar (CMD-1). One navPanel shows one of two
// views, Commands or Services; the switch sits in bb's title bar, which bb
// mounts apart from the page, so the two meet in stores (lib/view-store.ts,
// lib/services-store.ts), never in the URL (SVC-21).
import { type PluginNavPanelProps, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { useSyncExternalStore } from "react";
import { CommandsView } from "@/components/commands-page";
import { ServicesView, useServicesPolling } from "@/components/services-page";
import { useVisible } from "@/hooks/useVisible";
import { commandsStoreFor } from "@/lib/commands-store";
import type { ServicesContract } from "@/lib/services-contract";
import { servicesStoreFor } from "@/lib/services-store";
import { serviceCount } from "@/lib/services-view";
import { cn } from "@/lib/utils";
import { type PageView, viewStoreFor } from "@/lib/view-store";

function useView() {
  const store = viewStoreFor(useSdk());
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { view, show: (next: PageView) => store.show(next) };
}

/**
 * CMD-1: the page shows the view last shown. It always runs the services
 * scan, so the title bar's count stays current (SVC-10).
 */
export function UndershellPage(_props: PluginNavPanelProps) {
  const sdk = useSdk();
  const { view } = useView();
  const visible = useVisible();
  const services = servicesStoreFor(sdk);
  useServicesPolling(useRpc<ServicesContract>(), services, visible, view === "services");
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      {view === "commands" ? (
        <CommandsView store={commandsStoreFor(sdk)} visible={visible} />
      ) : (
        <ServicesView store={services} visible={visible} />
      )}
    </main>
  );
}

/**
 * CMD-1, SVC-1: the title bar's switch, "Commands · Services 3". The number
 * of listed services, when above zero, sits on the Services switch.
 */
export function ViewSwitch(_props: PluginNavPanelProps) {
  const { view, show } = useView();
  const store = servicesStoreFor(useSdk());
  const { list } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const count = list ? serviceCount(list.groups) : 0;
  const item = (shown: boolean) =>
    cn(
      "flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-ring",
      shown ? "text-foreground" : "text-muted-foreground hover:text-foreground",
    );
  return (
    <fieldset aria-label="View" className="m-0 flex min-w-0 items-center gap-0.5 border-0 p-0">
      <button
        type="button"
        aria-pressed={view === "commands"}
        className={item(view === "commands")}
        onClick={() => show("commands")}
      >
        Commands
      </button>
      <span aria-hidden="true" className="text-[var(--subtle-foreground)]">
        ·
      </span>
      <button
        type="button"
        aria-pressed={view === "services"}
        className={item(view === "services")}
        onClick={() => show("services")}
      >
        Services
        {count > 0 ? " " : null}
        {count > 0 ? (
          <span data-services-count="" className="tabular-nums text-foreground/80">
            {count}
            <span className="sr-only"> running</span>
          </span>
        ) : null}
      </button>
    </fieldset>
  );
}
