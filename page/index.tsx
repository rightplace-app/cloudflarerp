// @rightplace/cloudflare-core bundle entry — v2 defineApplet.
// Owner applet for the `cloudflare` resource type: connection, account
// selection, capability scan, and the generic apiRequest escape hatch.

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";

import CloudflareCorePage from "./components/CloudflareCorePage.js";
import DeletionSettings from "./components/DeletionSettings.js";
import { CloudflareFrame } from "./shared/cloudflare/components/CloudflareFrame.js";

const APPLET_ID = "@rightplace/cloudflare-core";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const CLOUDFLARE_CORE_APPLET_ID = APPLET_ID;

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: ["cloudflare"],
  render: ({ ctx, tabPath }) => {
    if (tabPath === "settings" || tabPath === "agent") return null;
    if (tabPath === "account") return createElement(CloudflareCorePage, { ctx, settings: true });
    if (tabPath === "deletion") return createElement(DeletionSettings, { ctx });
    return createElement(CloudflareFrame, { ctx, slug: "cloudflare-core", children: createElement(CloudflareCorePage, { ctx }) });
  },
}).mount;
