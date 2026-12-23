// What Glisse and the page read in a browser and jsdom does not have. Every media query is "off".
import { configure, getConfig } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import "../../assets/js/site/consent.js";   // as main.tsx does
window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
window.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
window.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof IntersectionObserver;
Element.prototype.scrollIntoView ??= () => {};
// jsdom has no modal <dialog>: enough of it for Glisse's Modal and Sheet.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { if (this.open) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); } };
if (!window.crypto?.subtle) Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });   // the human check hashes

// As in portal/src/test/setup.ts (GR-05): effects run a few turns after the drawing that findBy… and waitFor see.
const { asyncWrapper } = getConfig(), turn = setImmediate;
configure({ asyncWrapper: (cb) => asyncWrapper(async () => { const found = await cb(); for (let i = 0; i < 3; i++) await new Promise((r) => turn(r)); return found; }) });
