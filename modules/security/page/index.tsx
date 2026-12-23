// @rightplace/cloudflare-security bundle entry — v2 defineApplet.
import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";
import SecurityPage from "../../../page/shared/cloudflare/pages/SecurityPage.js";
import { CloudflareFrame } from "../../../page/shared/cloudflare/components/CloudflareFrame.js";

const APPLET_ID = "@rightplace/cloudflare-security";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: [],
  render: ({ ctx }) =>
    createElement(CloudflareFrame, { ctx, slug: "cloudflare-security", children: createElement(SecurityPage, { ctx }) }),
}).mount;
