import { useEffect, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Dialog, SegmentedControl } from "glisse";
import { expect, it, vi } from "vitest";

// GR-05: Glisse listens, and opens its dialogs, in an effect that runs just after the drawing. setup.ts makes findBy… and waitFor wait for it.
const block = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };
function Later({ onPick }: { onPick: (v: string) => void }) {
  const [on, setOn] = useState(false);
  useEffect(() => { const id = setTimeout(() => setOn(true), 1); return () => clearTimeout(id); }, []);
  if (on) block(8);   // a drawing over 5 ms: React then runs the effects in a later turn, as on a busy computer
  return on ? <>
    <SegmentedControl aria-label="x" defaultValue="a" onValueChange={onPick} items={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
    <Dialog open onOpenChange={() => {}} title="T" description="D" actions={<button>Go</button>} />
  </> : null;
}

it("a control found on the page is ready to be used, also on a busy computer", async () => {
  let lost = 0, hidden = 0;
  for (let i = 0; i < 60; i++) {
    const pick = vi.fn(), { unmount } = render(<Later onPick={pick} />);
    await screen.findByText("D");
    if (!screen.queryByRole("button", { name: "Go" })) hidden++;
    fireEvent.click(screen.getByRole("radio", { name: "B", hidden: true }));
    if (!pick.mock.calls.length) lost++;
    unmount();
  }
  expect({ lost, hidden }).toEqual({ lost: 0, hidden: 0 });
}, 30_000);
