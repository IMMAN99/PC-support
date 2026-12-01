import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { eraseInactiveCustomers, eraseOldRequests } from "../src/retention/retention.js";
import { searchKey } from "../src/search/normalize.js";
import { adminWithTotp, approvedTechnician, createAdmin, createRequest, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, PASSWORD,
  prisma, REMOTE_REQUEST, resetAll, resetRequests, signUpTechnician, verifyContact, type Agent } from "./helpers.js";

// Part S, spec §4: searchText is written only by database triggers. Each test drives one real write path and then checks
// the column AND a raw LIKE (the way the search routes will read it).
const DAY = 86_400_000;
/** What the default test request adds after the customer fields: its category and description (searchText now holds both). */
const BODY = searchKey(`${REMOTE_REQUEST.category} ${REMOTE_REQUEST.description}`);
type Table = "user" | "service_request";

/** Rows of `table` whose searchText contains the normalised `needle` (optionally only the row `id`). Literal LIKE, `!` as escape. */
async function found(table: Table, needle: string, id?: string): Promise<number> {
  const pattern = "%" + searchKey(needle).replace(/[!%_]/g, "!$&") + "%";
  const rows = table === "user"
    ? await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE "searchText" LIKE ${pattern} ESCAPE '!' AND (${id ?? null}::text IS NULL OR id = ${id ?? null})`
    : await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM service_request WHERE "searchText" LIKE ${pattern} ESCAPE '!' AND (${id ?? null}::text IS NULL OR id = ${id ?? null})`;
  return rows[0].n;
}
const userText = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id }, select: { searchText: true } })).searchText;
const reqText = async (id: string) => (await prisma.serviceRequest.findUniqueOrThrow({ where: { id }, select: { searchText: true } })).searchText;

const joinFields = (...f: (string | null | undefined)[]) => f.filter((x) => x != null).join(" ");
const digitsOf = (p: string | null) => (p == null ? null : searchKey(p).replace(/[^0-9]/g, ""));

/** §3 definition computed in the test (independent of the SQL): the stored column must equal it. */
async function expectUser(id: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id }, select: { name: true, email: true, username: true, displayUsername: true, phoneNumber: true, searchText: true } });
  assert.equal(u.searchText, searchKey(joinFields(u.name, u.email, u.username, u.displayUsername, u.phoneNumber, digitsOf(u.phoneNumber))));
  return u;
}
async function expectRequest(id: string) {
  const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { id }, select: { code: true, category: true, description: true, assigneeId: true, customerName: true, customerPhone: true, customerId: true, personalDataErasedAt: true, searchText: true } });
  const username = r.customerId ? (await prisma.user.findUnique({ where: { id: r.customerId }, select: { username: true } }))?.username : null;
  const tech = r.assigneeId ? (await prisma.user.findUnique({ where: { id: r.assigneeId }, select: { name: true } }))?.name : null;
  const want = r.personalDataErasedAt ? searchKey(joinFields(r.code, r.category, tech))
    : searchKey(joinFields(r.code, r.customerName, r.customerPhone, digitsOf(r.customerPhone), username, r.category, r.description, tech));
  assert.equal(r.searchText, want);
  return r;
}

describe("searchText follows every write path (spec §4)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); await prisma.$disconnect(); });
  beforeEach(async () => { await resetAll(); await resetRequests(); await prisma.changeRequest.deleteMany(); });

  const post = (agent: Agent, path: string, body: object = {}) => agent.post(path).set("Origin", ORIGIN).send(body);
  const patch = (agent: Agent, path: string, body: object) => agent.patch(path).set("Origin", ORIGIN).send(body);
  const technician = async (email: string) => {
    const agent = await signUpTechnician(app, email);
    const mobile = await verifyContact(agent, email);
    return { agent, email, mobile, user: await prisma.user.findUniqueOrThrow({ where: { email } }) };
  };
  const setUsername = async (c: { agent: Agent }, username: string) => assert.equal((await post(c.agent, "/api/auth/update-user", { username })).status, 200);

  describe("user", () => {
    it("technician sign-up", async () => {
      await signUpTechnician(app, "S1@Example.test");
      const u = await prisma.user.findUniqueOrThrow({ where: { email: "s1@example.test" } });
      assert.ok((await userText(u.id)).startsWith("کارشناس آزمایشی s1@example.test u_s1"));
      await expectUser(u.id);
      assert.equal(await found("user", "کارشناس آزمایشی", u.id), 1);
      assert.equal(await found("user", "u_s1", u.id), 1);
    });

    it("customer created on SMS verify", async () => {
      const c = await customerAgent(app);
      const text = await userText(c.userId);
      assert.equal(text, `${c.phone} ${c.phone}@customer.invalid ${c.phone} ${c.phone}`);
      await expectUser(c.userId);
      assert.equal(await found("user", c.phone.slice(1, 9), c.userId), 1);
    });

    it("auth.api.createUser (admin CLI helper)", async () => {
      const id = await createAdmin("Boss@Example.test", "Test Admin", PASSWORD);
      assert.equal(await userText(id), "test admin boss@example.test");
      await expectUser(id);
      assert.equal(await found("user", "TEST admin", id), 1);
    });

    it("/update-user username (and displayUsername)", async () => {
      const c = await customerAgent(app);
      await setUsername(c, "Cust_Name");
      const u = await expectUser(c.userId);
      assert.equal(u.username, "cust_name");
      assert.ok((await userText(c.userId)).includes(" cust_name cust_name "));
      assert.equal(await found("user", "CUST_name", c.userId), 1);
      await setUsername(c, "Other_One");
      assert.equal(await found("user", "cust_name", c.userId), 0);
      assert.equal(await found("user", "other_one", c.userId), 1);
      await expectUser(c.userId);
    });

    it("/email-otp/change-email", async () => {
      const t = await technician("ce@example.test");
      assert.equal(await found("user", "ce@example.test", t.user.id), 1);
      assert.equal((await post(t.agent, "/api/auth/email-otp/request-email-change", { newEmail: "new.mail@test.example" })).status, 200);
      const otp = (await lastOutbox("new.mail@test.example", "email")).body.match(/\d{6}/)![0];
      const ok = await post(t.agent, "/api/auth/email-otp/change-email", { newEmail: "new.mail@test.example", otp });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      await expectUser(t.user.id);
      assert.equal(await found("user", "ce@example.test", t.user.id), 0);
      assert.equal(await found("user", "new.mail@test.example", t.user.id), 1);
    });

    it("/phone-number/verify with updatePhoneNumber", async () => {
      const agent = await signUpTechnician(app, "pv@example.test");
      const id = (await prisma.user.findUniqueOrThrow({ where: { email: "pv@example.test" } })).id;
      assert.equal((await userText(id)).includes("0912"), false);
      const first = await verifyContact(agent, "pv@example.test");
      assert.ok((await userText(id)).endsWith(` ${first} ${first}`));
      await expectUser(id);
      const next = nextMobile();
      assert.equal((await post(agent, "/api/auth/phone-number/send-otp", { phoneNumber: next })).status, 200);
      const code = (await lastOutbox(next, "sms")).body;
      assert.equal((await post(agent, "/api/auth/phone-number/verify", { phoneNumber: next, code, updatePhoneNumber: true })).status, 200);
      await expectUser(id);
      assert.equal(await found("user", first, id), 0);
      assert.equal(await found("user", next, id), 1);
    });

    it("change-request name approval", async () => {
      const admin = (await adminWithTotp(app)).agent;
      const t = await approvedTechnician(app, admin, "cr@example.test");
      assert.equal(await found("user", "کارشناس آزمایشی", t.userId), 1);
      const made = await t.agent.post("/api/technician/change-requests").set("Origin", ORIGIN).field("subject", "name").field("note", "x").field("newName", "نام تازه");
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(await found("user", "نام تازه", t.userId), 0); // not yet approved
      assert.equal((await post(admin, `/api/admin/change-requests/${made.body.id}/approve`)).status, 204);
      await expectUser(t.userId);
      assert.ok((await userText(t.userId)).startsWith("نام تازه cr@example.test"));
      assert.equal(await found("user", "کارشناس آزمایشی", t.userId), 0);
      assert.equal(await found("user", "نام تازه", t.userId), 1);
    });

    it("customer profile name (PATCH /api/customer/me)", async () => {
      const c = await customerAgent(app);
      assert.equal((await patch(c.agent, "/api/customer/me", { name: "سارا احمدی" })).status, 200);
      await expectUser(c.userId);
      assert.ok((await userText(c.userId)).startsWith("سارا احمدی "));
      assert.equal(await found("user", "احمدی", c.userId), 1);
      assert.equal((await patch(c.agent, "/api/customer/me", { name: "مریم کریمی" })).status, 200);
      assert.equal(await found("user", "احمدی", c.userId), 0);
      assert.equal(await found("user", "مریم کریمی", c.userId), 1);
    });

    it("first request sets the customer's name; a later one does not", async () => {
      const c = await customerAgent(app);
      await createRequest(app, { name: "سارا احمدی" }, c);
      await expectUser(c.userId);
      assert.ok((await userText(c.userId)).startsWith("سارا احمدی "));
      assert.equal(await found("user", "سارا احمدی", c.userId), 1);
      await createRequest(app, { name: "نام دیگر" }, c);
      assert.equal(await found("user", "نام دیگر", c.userId), 0);
      await expectUser(c.userId);
    });
  });

  describe("service_request", () => {
    it("request create: code, name, mobile, digits, customer's username", async () => {
      const c = await customerAgent(app);
      await setUsername(c, "Cust_Name");
      const r = await createRequest(app, { name: "سارا احمدی" }, c);
      assert.equal(await reqText(r.id), `${r.code.toLowerCase()} سارا احمدی ${c.phone} ${c.phone} cust_name ${BODY}`);
      await expectRequest(r.id);
      for (const needle of [r.code, "سارا", "احمدی", c.phone, c.phone.slice(2, 9), "CUST_name"]) assert.equal(await found("service_request", needle, r.id), 1, needle);
    });

    it("customer name/mobile change on the request row follows; NULL name leaves no double space", async () => {
      const r = await createRequest(app, { name: "سارا احمدی" });
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerName: "كريم" } });
      assert.equal(await found("service_request", "کریم", r.id), 1);
      assert.equal(await found("service_request", "سارا", r.id), 0);
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerName: null } });
      const row = await expectRequest(r.id);
      assert.equal(row.searchText, `${r.code.toLowerCase()} ${r.customerPhone} ${r.customerPhone} ${BODY}`);
      assert.ok(!row.searchText.includes("  "));
    });
  });

  describe("separator (§3 ‖, §4)", () => {
    it("one U+0020 between user fields; no match across a boundary; NULL or empty field leaves no double space", async () => {
      const u = await prisma.user.create({ data: { id: "sep-user", name: "خانم سارا", email: "karimi@example.test", username: "karimi", phoneNumber: "09121112222" } });
      const want = "خانم سارا karimi@example.test karimi 09121112222 09121112222";
      assert.equal(await userText(u.id), want);
      assert.ok(!want.includes("  "));
      // name|email, email|username, username|phone, phone|digits boundaries
      for (const glued of ["ساراkarimi", "example.testkarimi", "karimi09121112222", "0912111222209121112222"]) assert.equal(await found("user", glued, u.id), 0, glued);
      assert.equal(await found("user", "سارا", u.id), 1);
      assert.equal(await found("user", "karimi", u.id), 1);
      // a two-word query's words each match inside one field (the route ANDs them)
      assert.equal(await found("user", "سارا", u.id) * await found("user", "karimi", u.id), 1);
      // an empty-string displayUsername leaves two spaces that search_key collapses
      await prisma.user.update({ where: { id: u.id }, data: { displayUsername: "" } });
      assert.equal(await userText(u.id), want);
      await prisma.user.update({ where: { id: u.id }, data: { displayUsername: "Karimi_X" } });
      assert.equal(await userText(u.id), "خانم سارا karimi@example.test karimi karimi_x 09121112222 09121112222");
      await prisma.user.update({ where: { id: u.id }, data: { phoneNumber: null, displayUsername: null } });
      assert.equal(await userText(u.id), "خانم سارا karimi@example.test karimi");
    });

    it("one U+0020 between request fields; «رضا0912» finds nothing, «رضا 0912» is two words", async () => {
      const c = await customerAgent(app);
      await setUsername(c, "karimi");
      const r = await createRequest(app, { name: "علی رضا", phone: "09121234567" }, c);
      const text = await reqText(r.id);
      assert.equal(text, `${r.code.toLowerCase()} علی رضا ${c.phone} ${c.phone} karimi ${BODY}`);
      for (const glued of ["رضا" + c.phone.slice(0, 4), c.phone + c.phone, c.phone + "karimi", r.code.toLowerCase() + "علی"]) assert.equal(await found("service_request", glued, r.id), 0, glued);
      assert.equal(await found("service_request", "رضا", r.id), 1);
      assert.equal(await found("service_request", c.phone.slice(0, 4), r.id), 1);
      assert.ok(!text.includes("  "));
    });
  });

  describe("username cascade", () => {
    it("customer changes username: their non-erased requests follow, erased ones stay code-only", async () => {
      const c = await customerAgent(app);
      await setUsername(c, "Old_Name");
      const open = await createRequest(app, { name: "سارا احمدی" }, c);
      const other = await createRequest(app, { name: "سارا احمدی" }, c);
      const erased = await createRequest(app, { name: "سارا احمدی" }, c);
      await prisma.serviceRequest.update({ where: { id: erased.id }, data: { personalDataErasedAt: new Date() } });
      const stranger = await createRequest(app, { name: "سارا احمدی" });
      const strangerBefore = await reqText(stranger.id);
      for (const r of [open, other]) assert.equal(await found("service_request", "old_name", r.id), 1);

      await setUsername(c, "New_Name");
      for (const r of [open, other]) {
        assert.equal(await found("service_request", "old_name", r.id), 0);
        assert.equal(await found("service_request", "new_name", r.id), 1);
        await expectRequest(r.id);
      }
      assert.equal(await reqText(erased.id), searchKey(`${erased.code} ${erased.category}`));
      assert.equal(await reqText(stranger.id), strangerBefore);
      await expectRequest(erased.id);
    });

    it("the update and the cascade are one transaction: a failure after the user update rolls both back", async () => {
      const c = await customerAgent(app);
      await setUsername(c, "Old_Name");
      const r = await createRequest(app, {}, c);
      const before = { user: await userText(c.userId), request: await reqText(r.id) };
      await assert.rejects(prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: c.userId }, data: { username: "rolled_back", displayUsername: "rolled_back" } });
        const [inside] = await tx.$queryRaw<{ t: string }[]>`SELECT "searchText" AS t FROM service_request WHERE id = ${r.id}`;
        assert.ok(inside.t.includes("rolled_back"), "cascade ran inside the transaction");
        throw new Error("forced failure");
      }), /forced failure/);
      assert.deepEqual({ user: await userText(c.userId), request: await reqText(r.id) }, before);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).username, "old_name");
    });

    it("the cascade's UPDATE ... WHERE \"customerId\" = $1 uses service_request_customerId_idx", async () => {
      const c = await customerAgent(app);
      const r = await createRequest(app, {}, c);
      // Filler rows without a customer, so the planner has a table where one customer's rows are rare.
      await prisma.$executeRaw`INSERT INTO service_request (id, code, type, category, description, "updatedAt")
        SELECT 'plan-' || g, 'PLAN' || g, 'remote', 'x', '', now() FROM generate_series(1, 5000) g`;
      try {
        await prisma.$executeRaw`ANALYZE service_request`;
        // Generic plan: what the trigger's plpgsql statement uses (the id is a parameter, not a literal).
        const explain = async (tx: Pick<typeof prisma, "$executeRawUnsafe" | "$queryRawUnsafe">) => {
          await tx.$executeRawUnsafe(`SET LOCAL plan_cache_mode = force_generic_plan`);
          await tx.$executeRawUnsafe(`PREPARE cascade_plan(text) AS UPDATE service_request r SET "searchText" = service_request_search_key(r) WHERE r."customerId" = $1 AND r."personalDataErasedAt" IS NULL`);
          try {
            const rows = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN EXECUTE cascade_plan('${c.userId}')`);
            return rows.map((x) => x["QUERY PLAN"]).join("\n");
          } finally { await tx.$executeRawUnsafe(`DEALLOCATE cascade_plan`); }
        };
        // As the schema stands, the planner may pick either index whose first column is "customerId".
        const plan = await prisma.$transaction((tx) => explain(tx));
        assert.match(plan, /Index Scan using "service_request_customerId_(idx|clientKey_key)".*\n\s+Index Cond: \("customerId" = \$1\)/, plan);
        assert.doesNotMatch(plan, /Seq Scan/, plan);
        // With the composite unique index out of the way (rolled back), the named index is the one used.
        const sentinel = new Error("rollback");
        let alone = "";
        await assert.rejects(prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`DROP INDEX "service_request_customerId_clientKey_key"`);
          alone = await explain(tx);
          throw sentinel;
        }), sentinel);
        assert.match(alone, /Index Scan using "service_request_customerId_idx"/, alone);
        assert.doesNotMatch(alone, /Seq Scan/, alone);
        assert.ok(r.id);
      } finally {
        await prisma.$executeRaw`DELETE FROM service_request WHERE id LIKE 'plan-%'`;
      }
    });
  });

  describe("erasure and deletion", () => {
    /** Customer with distinct name, email, username, displayUsername, mobile; its request uses another name. */
    async function customerWithRequest() {
      const c = await customerAgent(app);
      await setUsername(c, "Sara_K");
      await prisma.user.update({ where: { id: c.userId }, data: { name: "مریم کریمی", email: "maryam.k@example.test" } });
      const r = await createRequest(app, { name: "سارا احمدی" }, c);
      const values = { name: "مریم کریمی", email: "maryam.k@example.test", username: "sara_k", displayUsername: "Sara_K", mobile: c.phone };
      return { c, r, values };
    }
    const close = (id: string) => prisma.serviceRequest.update({ where: { id }, data: { status: "resolved", closedAt: new Date(Date.now() - 366 * DAY) } });
    const absent = async (id: string, text: string, values: string[]) => { for (const v of values) assert.ok(!text.includes(searchKey(v)), `${text} contains ${v}`); assert.ok(id); };

    it("request erased while its customer exists: not found by any customer value, found by code, stays code-only after a username change", async () => {
      const { c, r, values } = await customerWithRequest();
      for (const v of Object.values(values)) assert.equal(await found("user", v, c.userId), 1, `user ${v}`);
      for (const v of [values.username, values.mobile, "سارا احمدی"]) assert.equal(await found("service_request", v, r.id), 1, `before ${v}`);
      await close(r.id);
      assert.equal(await eraseOldRequests(), 1);

      assert.equal(await reqText(r.id), `${r.code.toLowerCase()} ${searchKey(r.category)}`);
      for (const v of [...Object.values(values), "سارا احمدی"]) assert.equal(await found("service_request", v), 0, `erased ${v}`);
      assert.equal(await found("service_request", r.code, r.id), 1);
      assert.equal(await found("service_request", r.code.slice(2, 6).toLowerCase(), r.id), 1);
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).customerId, c.userId); // link kept
      for (const v of Object.values(values)) assert.equal(await found("user", v, c.userId), 1, `user still ${v}`);

      await setUsername(c, "Changed_Name");
      assert.equal(await reqText(r.id), `${r.code.toLowerCase()} ${searchKey(r.category)}`);
      assert.equal(await found("service_request", "changed_name"), 0);
      await expectRequest(r.id);
    });

    const deletions: [string, (c: Awaited<ReturnType<typeof customerAgent>>) => Promise<void>][] = [
      ["eraseInactiveCustomers", async (c) => {
        await prisma.customerProfile.upsert({ where: { userId: c.userId }, create: { userId: c.userId, lastActiveAt: new Date(Date.now() - 366 * DAY) }, update: { lastActiveAt: new Date(Date.now() - 366 * DAY) } });
        assert.ok(await eraseInactiveCustomers() >= 1);
      }],
      ["DELETE /api/customer/me", async (c) => { assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN)).status, 204); }],
    ];
    for (const [label, remove] of deletions) {
      it(`customer deleted by ${label}: user gone, username leaves the request at once, request's own name/mobile stay until eraseOldRequests (own deletion erases them at once)`, async () => {
        const { c, r, values } = await customerWithRequest();
        await remove(c);

        assert.equal(await prisma.user.count({ where: { id: c.userId } }), 0);
        for (const v of Object.values(values)) assert.equal(await found("user", v), 0, `user ${v}`);
        assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).customerId, null);
        if (label.startsWith("DELETE")) { // the customer's own deletion erases the request's personal fields at once (audit F-13)
          const erased = await reqText(r.id);
          assert.equal(erased, `${r.code.toLowerCase()} ${searchKey(r.category)}`);
          for (const v of [...Object.values(values), "سارا احمدی", c.phone]) assert.equal(await found("service_request", v), 0, `erased ${v}`);
          await expectRequest(r.id);
          return;
        }
        // request keeps its own stored name and mobile; nothing that belonged only to the account
        const kept = await reqText(r.id);
        assert.equal(kept, `${r.code.toLowerCase()} سارا احمدی ${c.phone} ${c.phone} ${BODY}`);
        await absent(r.id, kept, [values.name, values.email, values.username, values.displayUsername]);
        assert.equal(await found("service_request", "sara_k"), 0);
        assert.equal(await found("service_request", "سارا احمدی", r.id), 1);
        assert.equal(await found("service_request", c.phone, r.id), 1);
        await expectRequest(r.id);

        await close(r.id);
        assert.equal(await eraseOldRequests(), 1);
        const final = await reqText(r.id);
        assert.equal(final, `${r.code.toLowerCase()} ${searchKey(r.category)}`);
        await absent(r.id, final, [...Object.values(values), "سارا احمدی"]);
        for (const v of [...Object.values(values), "سارا احمدی"]) assert.equal(await found("service_request", v), 0, `final ${v}`);
        assert.equal(await found("service_request", r.code, r.id), 1);
      });
    }
  });
});
