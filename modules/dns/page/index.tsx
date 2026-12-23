// @rightplace/cloudflare-dns bundle entry — v2 defineApplet.
// Sub-applet of @rightplace/cloudflare-core (zones + DNS records).

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";
import DnsPage from "../../../page/shared/cloudflare/pages/DnsPage.js";
import { CloudflareFrame } from "../../../page/shared/cloudflare/components/CloudflareFrame.js";

const APPLET_ID = "@rightplace/cloudflare-dns";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: [],
  render: ({ ctx }) =>
    createElement(CloudflareFrame, { ctx, slug: "cloudflare-dns", children: createElement(DnsPage, { ctx }) }),
}).mount;
