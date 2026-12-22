import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { storeUploadedFile } from "../src/applications/applicant.service.js";
import { detectType, stripJpegMetadata, stripPngMetadata } from "../src/documents/file-checks.js";
import { runRetention } from "../src/retention/retention.js";
import { adminWithTotp, approvedTechnician, fixture, makeApp, ORIGIN, prisma, resetAll, signUpTechnician, submittedTechnician, verifyContact,
  type Agent } from "./helpers.js";

const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
function pngWithText(): Buffer {
  const data = Buffer.from("Comment\0GPS 35.7,51.4 secret", "latin1");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0); chunk.write("tEXt", 4, "latin1"); data.copy(chunk, 8); // CRC left zero: we drop the chunk anyway
  const iend = PNG_1x1.length - 12;
  return Buffer.concat([PNG_1x1.subarray(0, iend), chunk, PNG_1x1.subarray(iend)]);
}
function jpegWithExif(): Buffer {
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x10]), Buffer.from("Exif\0\0GPSDATA!", "latin1")]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, fixture("national-id-sample.jpg").subarray(2)]);
}

describe("document checks (unit)", () => {
  it("detects JPG and PNG by content and refuses PDF, SVG/HTML/renamed files", () => {
    assert.equal(detectType(fixture("national-id-sample.png"))?.mime, "image/png");
    assert.equal(detectType(fixture("national-id-sample.jpg"))?.mime, "image/jpeg");
    assert.equal(detectType(fixture("agreement-sample.pdf")), null);
    assert.equal(detectType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
    assert.equal(detectType(Buffer.from("<!doctype html><script>alert(1)</script>")), null);
  });
  it("strips PNG text chunks and JPEG EXIF while keeping the image", () => {
    const png = stripPngMetadata(pngWithText());
    assert.ok(!png.includes(Buffer.from("GPS 35.7")));
    assert.ok(png.equals(PNG_1x1));
    const jpg = stripJpegMetadata(jpegWithExif());
    assert.ok(!jpg.includes(Buffer.from("GPSDATA")));
    assert.equal(detectType(jpg)?.mime, "image/jpeg");
    assert.throws(() => stripPngMetadata(Buffer.concat([PNG_1x1.subarray(0, 20)])));
  });
  it("accepts JPEG fill bytes (0xFF padding before a marker) and still strips EXIF (audit C-14)", () => {
    const padded = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xff]), jpegWithExif().subarray(2)]);
    const jpg = stripJpegMetadata(padded);
    assert.ok(!jpg.includes(Buffer.from("GPSDATA")));
    assert.equal(detectType(jpg)?.mime, "image/jpeg");
  });
});

describe("document upload and access", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); admin = (await adminWithTotp(app)).agent; });

  async function draftAgent(email: string) {
    const agent = await signUpTechnician(app, email);
    await verifyContact(agent, email);
    return agent;
  }
  const upload = (agent: Agent, type: string, buf: Buffer, name: string) =>
    agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", type).attach("file", buf, name);

  it("refuses SVG renamed to .png, HTML, unknown types, files over 10 MB, and an 11th file", async () => {
    const agent = await draftAgent("d1@example.test");
    assert.equal((await upload(agent, "national_id", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "id.png")).status, 400);
    assert.equal((await upload(agent, "national_id", Buffer.from("<html></html>"), "id.pdf")).status, 400);
    assert.equal((await upload(agent, "passport", fixture("national-id-sample.png"), "id.png")).status, 400);
    const big = Buffer.concat([fixture("national-id-sample.png"), Buffer.alloc(config.maxDocumentBytes)]);
    assert.equal((await upload(agent, "certificate", big, "big.png")).status, 413);
    for (let i = 0; i < 10; i++) assert.equal((await upload(agent, "certificate", fixture("national-id-sample.png"), `c${i}.png`)).status, 201);
    assert.equal((await upload(agent, "certificate", fixture("national-id-sample.png"), "c11.png")).status, 409);
  });

  it("stored files and their folder are readable by the API's own account only", { skip: process.platform === "win32" }, async () => {
    const before = config.storageDir;
    config.storageDir = join(mkdtempSync(join(tmpdir(), "pp-store-")), "private");
    try {
      const f = fixture("national-id-sample.png");
      const { storedName } = await storeUploadedFile({ buffer: f, originalname: "a.png", size: f.length });
      assert.equal(statSync(join(config.storageDir, storedName)).mode & 0o777, 0o600);
      assert.equal(statSync(config.storageDir).mode & 0o777, 0o700);
    } finally { config.storageDir = before; }
  });

  it("refuses every PDF: what a PDF hides can't be checked reliably", async () => {
    const agent = await draftAgent("d-pdf@example.test");
    for (const buf of [fixture("agreement-sample.pdf"), Buffer.concat([fixture("agreement-sample.pdf"), Buffer.from("\n<< /S /JavaScript /JS (app.alert(1)) >>\n")])]) {
      const res = await upload(agent, "agreement", buf, "photo.png");
      assert.deepEqual([res.status, res.body.message], [400, "FILE_TYPE_NOT_ALLOWED"]);
    }
    assert.equal(await prisma.technicianDocument.count({ where: { mimeType: "application/pdf", userId: (await prisma.user.findFirstOrThrow({ where: { email: "d-pdf@example.test" } })).id } }), 0);
  });

  it("stores metadata-free files outside served folders; admin view is audited with nosniff", async () => {
    const agent = await draftAgent("d2@example.test");
    const up = await upload(agent, "national_id", jpegWithExif(), "photo.jpg");
    assert.equal(up.status, 201);
    const row = await prisma.technicianDocument.findUniqueOrThrow({ where: { id: up.body.id } });
    assert.ok(existsSync(join(config.storageDir, row.storedName)));
    const res = await admin.get(`/api/admin/documents/${row.id}`).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = []; r.on("data", (c: Buffer) => parts.push(c)); r.on("end", () => cb(null, Buffer.concat(parts)));
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["content-security-policy"], "sandbox; default-src 'none'"); // audit F-04
    assert.ok(!(res.body as Buffer).includes(Buffer.from("GPSDATA")));
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "document.viewed", target: row.id } }));
  });

  it("deleting a document marks the row first: if the update fails the file is still on disk (audit C-08)", async () => {
    const agent = await draftAgent("d8@example.test");
    const up = await upload(agent, "national_id", fixture("national-id-sample.png"), "id.png");
    const row = await prisma.technicianDocument.findUniqueOrThrow({ where: { id: up.body.id } });
    const delegate = prisma.technicianDocument as any, real = delegate.update;
    delegate.update = () => { throw new Error("db down"); };
    try {
      assert.equal((await agent.delete(`/api/applications/me/documents/${row.id}`).set("Origin", ORIGIN)).status, 500);
    } finally { delegate.update = real; }
    assert.ok(existsSync(join(config.storageDir, row.storedName)));
    assert.equal((await prisma.technicianDocument.findUniqueOrThrow({ where: { id: row.id } })).deletedAt, null);
  });

  it("a failed row insert removes the file that was just written (audit F-06)", async () => {
    const agent = await draftAgent("d-ins@example.test");
    const before = readdirSync(config.storageDir).sort();
    const client = prisma as any, real = client.$transaction; // the row is inserted inside a transaction (count + insert under a lock)
    client.$transaction = () => { throw new Error("db down"); };
    try {
      assert.equal((await upload(agent, "national_id", fixture("national-id-sample.png"), "id.png")).status, 500);
    } finally { client.$transaction = real; }
    assert.deepEqual(readdirSync(config.storageDir).sort(), before);
  });

  it("applicants can't reach other applicants' documents or admin routes", async () => {
    const a = await draftAgent("d3@example.test");
    const b = await draftAgent("d4@example.test");
    const up = await upload(a, "national_id", fixture("national-id-sample.png"), "id.png");
    assert.equal((await b.delete(`/api/applications/me/documents/${up.body.id}`).set("Origin", ORIGIN)).status, 404);
    assert.equal((await b.get(`/api/admin/documents/${up.body.id}`)).status, 403);
    assert.equal((await b.get("/api/admin/applications")).status, 403);
  });

  it("retention deletes files 90 days after rejection, 12 months after revocation, and nothing else", async () => {
    const since = new Date();
    const rej = await submittedTechnician(app, "r1@example.test");
    const rev = await submittedTechnician(app, "r2@example.test");
    const keep = await submittedTechnician(app, "r3@example.test");
    const old = (days: number) => new Date(Date.now() - days * 86_400_000);
    await prisma.technicianApplication.update({ where: { id: rej.applicationId }, data: { status: "rejected", decidedAt: old(91) } });
    await prisma.technicianApplication.update({ where: { id: rev.applicationId }, data: { status: "revoked", decidedAt: old(300) } });
    await prisma.technicianApplication.update({ where: { id: keep.applicationId }, data: { status: "rejected", decidedAt: old(10) } });
    assert.equal(await runRetention(), 1);
    await prisma.technicianApplication.update({ where: { id: rev.applicationId }, data: { decidedAt: old(366) } });
    assert.equal(await runRetention(), 1);
    const left = await prisma.technicianDocument.findMany({ where: { deletedAt: null } });
    assert.deepEqual(left.map((d) => d.userId), [keep.userId]);
    const onDisk = new Set(readdirSync(config.storageDir));
    for (const d of await prisma.technicianDocument.findMany({ where: { deletedAt: { not: null } } })) assert.ok(!onDisk.has(d.storedName));
    assert.equal(await prisma.auditLog.count({ where: { action: "document.deleted", details: { path: ["by"], equals: "retention" }, createdAt: { gte: since } } }), 2);
  });

  it("retention also deletes the file of a still-open change request and closes it (spec §9)", async () => {
    const t = await approvedTechnician(app, admin, "cr-ret@example.test");
    const keep = await approvedTechnician(app, admin, "cr-keep@example.test");
    const make = async (agent: Agent) => (await agent.post("/api/technician/change-requests").set("Origin", ORIGIN)
      .field("subject", "id_selfie").field("note", "x").attach("file", fixture("national-id-sample.jpg"), "secret-name.jpg")).body.id as string;
    const id = await make(t.agent);
    const keepId = await make(keep.agent);
    const row = await prisma.changeRequest.findUniqueOrThrow({ where: { id } });
    const keepRow = await prisma.changeRequest.findUniqueOrThrow({ where: { id: keepId } });
    await prisma.technicianApplication.update({ where: { id: t.applicationId }, data: { status: "revoked", decidedAt: new Date(Date.now() - 400 * 86_400_000) } });

    await runRetention();
    assert.equal(existsSync(join(config.storageDir, row.storedName!)), false);
    const done = await prisma.changeRequest.findUniqueOrThrow({ where: { id } });
    assert.equal(done.status, "withdrawn");
    assert.equal(done.storedName, null);
    assert.equal(done.reason, "retention");
    assert.ok(done.decidedAt);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "change_request.withdrawn", target: id } });
    assert.deepEqual(audit.details, { subject: "id_selfie", by: "retention" });
    assert.doesNotMatch(JSON.stringify(audit.details), /secret-name|\.jpg/);
    // someone not due is untouched
    assert.ok(existsSync(join(config.storageDir, keepRow.storedName!)));
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id: keepId } })).status, "open");
  });
});
