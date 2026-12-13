// Undershell frontend entry. Compiled by `bb plugin build`; React and
// @get-bb/plugin-sdk/app are provided by bb at load time.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import "./app.css";
import { UndershellPage, ViewSwitch } from "./components/undershell-page";

export default definePluginApp((app) => {
  // CMD-1: one page with its own rail entry, at /plugins/undershell/services,
  // showing Commands or Services; its title bar holds the switch between them,
  // with the count of services on Services.
  app.slots.navPanel({
    id: "services",
    title: "Undershell",
    icon: "Terminal",
    path: "services",
    component: UndershellPage,
    headerContent: ViewSwitch,
  });
});
