// @rightplace/cloudflare-tunnels bundle entry — v2 defineApplet.
import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";
import TunnelsPage from "../../../page/shared/cloudflare/pages/TunnelsPage.js";

const APPLET_ID = "@rightplace/cloudflare-tunnels";
const BUNDLE_ID = "@rightplace/cloudflare-core";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: [],
  render: ({ ctx }) => createElement(TunnelsPage, { ctx }),
}).mount;
