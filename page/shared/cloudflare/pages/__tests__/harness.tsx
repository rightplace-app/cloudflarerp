// The real pages over an invented Cloudflare account: methods answer from memory and every call is kept.

import { act, createElement, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@rightplace/ui";
import type { AppletCtx, SidebarAction, SidebarModel } from "@rightplace/applet-sdk/v2";

export type Answers = Record<string, (params: Record<string, unknown>) => unknown>;

export async function openPage(Page: ComponentType<{ ctx: AppletCtx }>, slug: string, answers: Answers, kept: Record<string, string> = {}, resource = "R1", seed: unknown = null) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  globalThis.CSS ??= { escape: (value: string) => value.replace(/["\\]/g, "\\$&") } as never;
  Element.prototype.scrollIntoView ??= () => {};
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: unknown }> = [];
  const listeners = new Set<() => void>();
  const drops = new Set<(drop: { receiptId: string; names: string[]; directoryNames: string[] }) => void>();
  /** The connection this Applet has now, and who hears of a change. `connect` and `disconnect` answer from `answers`. */
  const connection = { now: { id: "acc", revision: 1, selectedAccountId: "a1", authMode: "oauth" } as Record<string, unknown> | null, heard: new Set<() => void>(), asked: [] as unknown[] };
  const sidebar = { model: null as SidebarModel | null, onAction: new Set<(action: SidebarAction) => void>(), opened: [] as Array<{ resourceId: string; tabPath?: string; seed?: unknown }> };
  const methods = new Proxy({}, {
    get: (_, name: string) => async (params: Record<string, unknown>, options?: unknown) => {
      const method = name.replace(`@rightplace/${slug}.`, "");
      const { resourceId, ...rest } = params;
      if (resourceId !== resource) throw new Error("wrong resource");
      if (name === "@rightplace/cloudflare-core.getCapabilities") return (answers.getCapabilities ?? (() => ({ capabilities: {} })))(rest);
      calls.push({ method, params: rest, ...(options !== undefined && { options }) });
      const answer = answers[method];
      if (!answer) throw new Error(`no answer for ${name}`);
      return structuredClone(await answer(rest));
    },
  });
  const ctx = {
    resourceId: resource,
    signal: new AbortController().signal,
    methods,
    sdk: {
      resource: { getConfig: async () => { if (answers.getConfig) return answers.getConfig({}); throw new Error("does not own resource_type 'cloudflare'"); } },
      drops: { on: (heard: (drop: { receiptId: string; names: string[]; directoryNames: string[] }) => void) => { drops.add(heard); return () => drops.delete(heard); } },
      cloudServers: {
        connection: async () => connection.now,
        ...(answers.connect && { connect: async (id: string, options: unknown) => { if (id !== resource) throw new Error("wrong resource"); connection.asked.push(options); return answers.connect({ connection }); } }),
        ...(answers.disconnect && { disconnect: async (id: string) => { if (id !== resource) throw new Error("wrong resource"); return answers.disconnect({ connection }); } }),
      },
      resourceEvents: { on: (listener: () => void) => { connection.heard.add(listener); return () => connection.heard.delete(listener); } },
      navigation: { setActiveRoute: async (route: string) => { connection.asked.push(route); return { opened: true }; } },
      workspaces: {
        takeSeed: async () => seed,
        setSidebar: async (model: SidebarModel | null) => { sidebar.model = model; return true; },
        onSidebarAction: (heard: (action: SidebarAction) => void) => { sidebar.onAction.add(heard); return () => sidebar.onAction.delete(heard); },
        openResource: async (request: { resourceId: string }) => { sidebar.opened.push(request); },
      },
      appletState: {
        // As in Core: `resourceId` is not part of what identifies a value.
        get: async ({ scopeKey }: { scopeKey: string }) => { if (kept[scopeKey] === "unreadable") throw new Error("no database"); return kept[scopeKey] ?? null; },
        set: async ({ scopeKey, valueJson }: { scopeKey: string; valueJson: string }) => { kept[scopeKey] = valueJson; },
      },
      dataChanges: { subscribe: async (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    },
  } as unknown as AppletCtx;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  await act(async () => root.render(createElement(ConfirmProvider, null, createElement(Page, { ctx }))));
  await settle(20);

  const byText = (scope: ParentNode, text: string) =>
    [...scope.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text);
  const page = {
    /** What the left sidebar shows, and what the page asked RightPlace to open. */
    sidebar,
    connection,
    /** Files from the desktop fall on the page. */
    drop: async (receiptId: string, names: string[], directoryNames: string[] = []) => {
      await act(async () => drops.forEach((heard) => heard({ receiptId, names, directoryNames })));
      await settle(40);
    },
    /** The user does something in the left sidebar. */
    menu: async (action: SidebarAction) => {
      await act(async () => sidebar.onAction.forEach((heard) => heard(action)));
      await settle(80); // the menu is sent 50 ms after its last change
    },
    calls,
    kept,
    settle,
    container,
    names: () => calls.map((c) => c.method),
    last: (method: string) => calls.filter((c) => c.method === method).at(-1)?.params,
    row: (id: string) => {
      const row = container.querySelector<HTMLElement>(`tr[data-rp-id="${id}"]`);
      if (!row) throw new Error(`no row ${id}`);
      return row;
    },
    rowIds: () => [...container.querySelectorAll<HTMLElement>("tr[data-rp-id]")].map((r) => r.dataset.rpId),
    drawer: () => container.querySelector<HTMLElement>(".comp-cloudflare-records__panel"),
    title: () => container.querySelector(".comp-cloudflare-drawer__title")?.textContent ?? null,
    click: async (target: Element | undefined | null) => {
      if (!target) throw new Error("nothing to click");
      await act(async () => {
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await settle(20);
    },
    /** Presses the button with this text or label: in `scope`, else anywhere (dialogs are outside the page). */
    press: async (text: string, scope: ParentNode = document) => {
      const found = byText(scope, text);
      if (!found) throw new Error(`no button "${text}"`);
      if ((found as HTMLButtonElement).disabled) throw new Error(`"${text}" is disabled`);
      await page.click(found);
    },
    has: (text: string, scope: ParentNode = document) => !!byText(scope, text),
    type: async (field: Element | null | undefined, value: string) => {
      const input = field as HTMLInputElement;
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    changedElsewhere: async () => {
      listeners.forEach((listener) => listener());
      await settle(350);
    },
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
      document.body.replaceChildren();
    },
  };
  return page;
}
