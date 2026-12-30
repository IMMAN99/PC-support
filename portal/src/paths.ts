/** The addresses from before the one dashboard (claude/Poshtiban_PC_Dashboard_Plan.md): saved links, messages and the website's older pages still use them. */
const MOVED: [RegExp, string][] = [
  [/^\/customer\/signin(?=\/?$)/, "/login"], [/^\/admin\/totp(?=\/?$)/, "/setup"], [/^\/(?:technician|admin)\/account(?=\/?$)/, "/dashboard/my/info"],
  [/^\/customer(?=\/|$)/, "/dashboard/my"], [/^\/technician(?=\/|$)/, "/dashboard/tech"], [/^\/admin(?=\/|$)/, "/dashboard/office"], [/^\/apply(?=\/|$)/, "/dashboard/apply"],
];
/** The new address with everything after the path kept; null when it isn't an old one. */
export function newPath(old: string): string | null {
  const path = /^[^?#]*/.exec(old)![0], hit = MOVED.find(([from]) => from.test(path));
  return hit ? path.replace(hit[0], hit[1]) + old.slice(path.length) : null;
}
