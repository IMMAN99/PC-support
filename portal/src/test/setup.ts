import "@testing-library/jest-dom/vitest";

// jsdom has no modal <dialog> support: give it showModal/close (open attribute + the close event), enough for Glisse's Dialog, Modal and Sheet.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  const before = new WeakMap<HTMLDialogElement, Element | null>();
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    before.set(this, document.activeElement);
    this.setAttribute("open", "");
    // like a browser: focus goes to the first focusable thing inside (the dialog's focusing steps)
    this.querySelector<HTMLElement>("[autofocus], button:not([disabled]), a[href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])")?.focus();
  };
  HTMLDialogElement.prototype.show = function show(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    (before.get(this) as HTMLElement | null | undefined)?.focus?.();   // a browser gives focus back to what had it
    this.dispatchEvent(new Event("close"));
  };
}

// Browser APIs Glisse reads that jsdom lacks (no real layout or media queries here: every query is "off").
if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (!("ResizeObserver" in window)) {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
}
