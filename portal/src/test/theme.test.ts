import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, readPref } from "../theme";

const root = document.documentElement;
function mockSystem(dark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: dark && q.includes("dark"), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
}
afterEach(() => { localStorage.clear(); root.removeAttribute("data-theme"); });

describe("portal theme", () => {
  it("a saved light or dark choice wins over the device setting", () => {
    mockSystem(true);
    expect(applyTheme("light")).toBe("light");
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(applyTheme("dark")).toBe("dark");
    expect(root.getAttribute("data-theme")).toBe("dark");
  });
  it("auto is resolved to an explicit data-theme, never left off", () => {
    mockSystem(true);
    applyTheme("auto");
    expect(root.getAttribute("data-theme")).toBe("dark");
    mockSystem(false);
    applyTheme("auto");
    expect(root.getAttribute("data-theme")).toBe("light");
  });
  it("an unknown stored value counts as auto", () => {
    localStorage.setItem("portal-theme", "purple");
    expect(readPref()).toBe("auto");
  });
});
