// Undershell frontend entry. Compiled by `bb plugin build`; React and
// @get-bb/plugin-sdk/app are provided by bb at load time.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ServicesCount, ServicesPage } from "./components/services-page";

export default definePluginApp((app) => {
  // SVC-1: one page with its own rail entry, at /plugins/undershell/services,
  // showing the Services view; its title bar holds the count of services.
  app.slots.navPanel({
    id: "services",
    title: "Undershell",
    icon: "Terminal",
    path: "services",
    component: ServicesPage,
    headerContent: ServicesCount,
  });
});
