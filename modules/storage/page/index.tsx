// @rightplace/cloudflare-storage bundle entry — v2 defineApplet.
// Sub-applet of @rightplace/cloudflare-core (R2 / D1 / KV / Hyperdrive).

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";
import StoragePage from "../../../page/shared/cloudflare/pages/StoragePage.js";
import { CloudflareFrame } from "../../../page/shared/cloudflare/components/CloudflareFrame.js";

const APPLET_ID = "@rightplace/cloudflare-storage";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: [],
  render: ({ ctx }) =>
    createElement(CloudflareFrame, { ctx, slug: "cloudflare-storage", children: createElement(StoragePage, { ctx }) }),
}).mount;
