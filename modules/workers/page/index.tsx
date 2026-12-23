// @rightplace/cloudflare-workers bundle entry — v2 defineApplet.
import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";
import WorkersPage from "../../../page/shared/cloudflare/pages/WorkersPage.js";
import { CloudflareFrame } from "../../../page/shared/cloudflare/components/CloudflareFrame.js";

const APPLET_ID = "@rightplace/cloudflare-workers";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: [],
  render: ({ ctx }) =>
    createElement(CloudflareFrame, { ctx, slug: "cloudflare-workers", children: createElement(WorkersPage, { ctx }) }),
}).mount;
