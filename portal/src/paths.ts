/** The addresses from before the one dashboard (claude/Poshtiban_PC_Dashboard_Plan.md): saved links, messages and the website's older pages still use them. */
const MOVED: [RegExp, string][] = [
  [/^\/customer\/signin(?=\/?$)/i, "/login"], [/^\/admin\/totp(?=\/?$)/i, "/setup"], [/^\/(?:technician|admin)\/account(?=\/?$)/i, "/dashboard/my/info"],
  [/^\/customer(?=\/|$)/i, "/dashboard/my"], [/^\/technician(?=\/|$)/i, "/dashboard/tech"], [/^\/admin(?=\/|$)/i, "/dashboard/office"], [/^\/apply(?=\/|$)/i, "/dashboard/apply"],
];
/** The new address with everything after the path kept; null when it isn't an old one. */
export function newPath(old: string): string | null {
  const path = /^[^?#]*/.exec(old)![0], hit = MOVED.find(([from]) => from.test(path));
  return hit ? path.replace(hit[0], hit[1]) + old.slice(path.length) : null;
}
