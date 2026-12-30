import { newPath } from "../paths";
import { nextPage } from "../pages/Login";

describe("the addresses from before the one dashboard", () => {
  it.each([
    ["/customer", "/dashboard/my"], ["/customer/", "/dashboard/my/"], ["/customer/new?type=onsite", "/dashboard/my/new?type=onsite"], ["/customer/requests/PC-7K2M9Q", "/dashboard/my/requests/PC-7K2M9Q"],
    ["/customer/credits?need=20&lang=fa", "/dashboard/my/credits?need=20&lang=fa"], ["/customer#from-site", "/dashboard/my#from-site"], ["/customer/info", "/dashboard/my/info"], ["/customer/signin", "/login"],
    ["/technician", "/dashboard/tech"], ["/technician/requests/r1", "/dashboard/tech/requests/r1"], ["/technician/wallet", "/dashboard/tech/wallet"], ["/technician/account", "/dashboard/my/info"],
    ["/admin", "/dashboard/office"], ["/admin/requests?status=new", "/dashboard/office/requests?status=new"], ["/admin/applications/a1", "/dashboard/office/applications/a1"], ["/admin/account", "/dashboard/my/info"],
    ["/admin/totp", "/setup"], ["/apply", "/dashboard/apply"], ["/Customer/credits", "/dashboard/my/credits"], ["/ADMIN", "/dashboard/office"],
  ])("%s leads to %s", (old, now) => expect(newPath(old)).toBe(now));
  it.each(["/", "/login?next=/customer", "/dashboard/my", "/customers", "/administrator", "/applying"])("%s stays", (p) => expect(newPath(p)).toBeNull());
  it("the page to return to after signing in is the new one; another site's is still ignored", () => {
    expect(nextPage("/customer/credits?need=1")).toBe("/dashboard/my/credits?need=1");
    expect(nextPage("/dashboard/my/credits?need=1")).toBe("/dashboard/my/credits?need=1");
    for (const bad of ["https://evil.example/customer", "//evil.example/customer", "/\\evil.example"]) expect(nextPage(bad)).toBeNull();
    expect(nextPage("/customer/signin")).toBeNull();
  });
});
