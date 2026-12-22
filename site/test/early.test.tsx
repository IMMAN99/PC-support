// @vitest-environment jsdom
// GR-02: on a slow line the ready-made page is usable long before its script. What a visitor does in that time must not be lost.
import "./setup";
import { act } from "react";
import { hydrateRoot, type Root as ReactRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { Root } from "../src/root";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReactRoot;
const page = () => { document.body.innerHTML = `<div id="root">${renderToString(<Root lang="fa" />)}</div>`; };
const script = async () => { await act(async () => { root = hydrateRoot(document.getElementById("root")!, <Root lang="fa" />); }); };
const el = <T extends HTMLElement = HTMLInputElement>(q: string) => document.querySelector<T>(q)!;
afterEach(() => act(async () => root?.unmount()));

it("the hero question typed before the script is asked, not refused as empty", async () => {
  page(); el("#ask").value = "لپ‌تاپم خاموش می‌شود"; await script();
  await act(async () => el("form.ask button[type=submit]").click());
  expect(el("#ask-hint").textContent).toBe("");
  expect(el("#problem").value).toBe("لپ‌تاپم خاموش می‌شود");
});

it("the troubleshooter's text typed before the script is used", async () => {
  page(); el("#problem").value = "اینترنت وصل نمی‌شود"; await script();
  await act(async () => el("#check form button[type=submit]").click());
  expect(el("#problem").value).toBe("اینترنت وصل نمی‌شود");
  expect(el("#check").textContent).not.toContain("اول مشکلت را بنویس");
});

it("a credit amount chosen before the script keeps its price", async () => {
  page(); el("#plans input[type=range]").value = "300"; await script();
  expect(el("#plans input[type=range]").getAttribute("aria-valuetext")).toBe("۳۰۰ اعتبار");
});

it("a press before the script never reloads the page: a dialog form outside a dialog does nothing", () => {
  page();
  for (const f of document.querySelectorAll("form")) expect(f.getAttribute("method")).toBe("dialog");
});
