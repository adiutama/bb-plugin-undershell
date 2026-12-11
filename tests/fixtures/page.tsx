// Mounts the plugin's page and its title bar in bb's slot test harness, the
// way bb shows them.
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, type RenderedSlot, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { fakeSdk, type World } from "./fake-bb";

export async function loadApp() {
  return loadPluginApp(() => import("../../app"));
}

export interface MountedPage {
  slot: RenderedSlot;
  sdk: ReturnType<typeof fakeSdk>["sdk"];
  world: World;
}

export async function mountPage(
  w: World,
  /** The server's RPC methods; without them, Services calls fail. */
  rpc?: Record<string, (input: unknown) => unknown>,
): Promise<MountedPage> {
  const app = await loadApp();
  const panel = app.navPanels[0];
  if (!panel) throw new Error("no navPanel");
  const Page = panel.component as ComponentType<PluginNavPanelProps>;
  // bb's title bar holds the panel's headerContent, mounted apart from the page.
  const Header = panel.headerContent as ComponentType<PluginNavPanelProps>;
  const Shell = ({ subPath }: { subPath: string }) => (
    <>
      <div data-testid="title-bar">
        <Header subPath={subPath} />
      </div>
      <Page subPath={subPath} />
    </>
  );
  const bb = fakeSdk(w);
  const slot = renderSlot(
    { component: Shell },
    { subPath: "" },
    { sdk: bb.sdk as any, rpc: rpc as any, context: { threadId: null, projectId: null } },
  );
  return { slot, sdk: bb.sdk, world: w };
}

/** Opens a menu from its trigger with the keyboard, as Radix expects in jsdom. */
export async function openMenu(trigger: HTMLElement) {
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.findByRole("menu");
}
