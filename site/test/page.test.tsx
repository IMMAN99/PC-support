// @vitest-environment jsdom
// The page's windows, form, languages, themes and cookie choice, as a visitor uses them.
import "./setup";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fa from "../src/copy.fa.json";
import en from "../src/copy.en.json";
import { Root } from "../src/root";

beforeEach(() => { history.replaceState(null, "", "/"); localStorage.clear(); document.documentElement.dataset.theme = "light"; render(<Root lang="fa" />); });
afterEach(cleanup);
const press = (name: string, i = 0) => fireEvent.click(screen.getAllByRole("button", { name })[i]);
const shown = () => waitFor(() => { const d = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1); if (!d) throw new Error("no window"); return d; });

describe("windows", () => {
  it.each([
    ["the menu", fa["header.menu.aria"], "nav.menu"], ["the remote request", fa["header.remote.long"], "#remote-form"], ["tracking", fa["header.track.aria"], "#track-form"],
    ["booking", fa["office.book"], "h2"], ["the chat", fa["drawer.launcher"], "input"], ["sign-in", "ورود", ".form a"],
    ["privacy", fa["legal.tab.privacy"], ".legal"], ["terms", fa["legal.tab.terms"], ".legal"], ["cookies", fa["legal.tab.cookies"], ".legal"],
  ])("%s opens, and Esc closes it", async (_, button, inside) => {
    press(button);
    const d = await shown();
    await waitFor(() => expect(d.querySelector(inside)).not.toBeNull());
    fireEvent(d, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
  });
});

it("English and back: words, direction and language of the page", async () => {
  press("English");
  await screen.findByText(en["help.title"]);
  expect([document.documentElement.lang, document.documentElement.dir]).toEqual(["en", "ltr"]);
  press("فارسی");
  await screen.findByText(fa["help.title"]);
  expect([document.documentElement.lang, document.documentElement.dir]).toEqual(["fa", "rtl"]);
});

it("the theme button turns the page dark and light", async () => {
  const button = () => screen.getByRole("button", { name: new RegExp(fa["theme.label"].split("{")[0].trim()) });
  fireEvent.click(button()); expect(document.documentElement.dataset.theme).toBe("dark");
  await waitFor(() => expect(button().getAttribute("aria-label")).toContain(fa["theme.dark"]));
  fireEvent.click(button()); expect(document.documentElement.dataset.theme).toBe("light");
});

it("choosing a credit pack shows its price with the discount", () => {
  press("۳۰۰ اعتبار");
  expect(document.querySelector(".calc .big")!.textContent).toContain("۱٬۹۹۵٬۰۰۰");
});

it("the question comes before the picture, with the lowest price beside it", () => {
  const hero = document.getElementById("top")!, ask = hero.querySelector(".ask")!, stage = hero.querySelector(".stage")!;
  expect(ask.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(ask.textContent).toContain("۱۵ دقیقهٔ اول ریموت رایگان؛ کارها از ۳۰ اعتبار (۲۱۰٬۰۰۰ تومان)");
});

it("prices say what a credit costs and offer the first job at half price", () => {
  const plans = document.getElementById("plans")!.textContent;
  expect(plans).toContain("هر اعتبار = ۷٬۰۰۰ تومان"); expect(plans).toContain(fa["plans.offer"]);
});

it("the remote apps are downloaded from their own sites, in a new tab", () => {
  for (const id of ["remote", "faq"]) {
    const links = [...document.querySelectorAll<HTMLAnchorElement>(`#${id} a[target=_blank]`)];
    expect(links.map((a) => a.href)).toEqual(["https://anydesk.com/en/all-platforms", "https://dorsandesk.ir/"]);
    for (const a of links) { expect(a.rel).toBe("noopener noreferrer"); expect(a.textContent).toContain("در صفحهٔ تازه باز می‌شود"); }
  }
  expect(document.getElementById("remote")!.textContent).toContain(fa["remote.fact.os.title"]);
});

it("the footer leads to every part of the page, to tracking and back to the top", async () => {
  const nav = screen.getByRole("navigation", { name: fa["footer.links.aria"] });
  expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#check", "#remote", "#office", "#faq", "#plans", "http://127.0.0.1:5173/signup?lang=fa"]);
  for (const a of within(nav).getAllByRole("link").slice(0, 5)) expect(document.querySelector(a.getAttribute("href")!)).not.toBeNull();
  expect(screen.getByRole("link", { name: fa["footer.top.aria"] }).getAttribute("href")).toBe("#top");
  expect(document.querySelector("footer")!.textContent).toContain(fa["footer.fax"]);
  fireEvent.click(within(nav).getByRole("button", { name: fa["footer.track"] }));
  expect((await shown()).querySelector("#track-form")).not.toBeNull();
});

it("the address and the title follow the language, and nothing else in the address changes", async () => {
  history.replaceState(null, "", "/?x=1#faq"); press("English");
  await screen.findByText(en["help.title"]); expect(location.search + location.hash).toBe("?x=1&lang=en#faq"); expect(document.title).toBe(en["meta.title"]);
  press("فارسی"); await screen.findByText(fa["help.title"]); expect(location.search + location.hash).toBe("?x=1#faq"); expect(document.title).toBe(fa["meta.title"]);
});

it("#privacy opens the legal texts, and closing clears the address; today's section addresses still lead to their part", async () => {
  location.hash = "#terms"; const d = await shown(); await waitFor(() => expect(d.querySelector(".legal")).not.toBeNull());
  expect(within(d).getByRole("radio", { name: fa["legal.tab.terms"] }).getAttribute("aria-checked")).toBe("true");
  fireEvent(d, new Event("cancel", { cancelable: true })); await waitFor(() => expect(location.hash).toBe(""));
  const seen: string[] = [], real = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function () { seen.push(this.id); };
  for (const [old, now] of [["remote-support", "remote"], ["ai-diagnostic", "check"], ["slow-pc", "slow"]]) { location.hash = old; await waitFor(() => expect(seen).toContain(now)); }
  Element.prototype.scrollIntoView = real;
});
