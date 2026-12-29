import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DocumentType } from "../generated/prisma/enums.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { detectType, stripJpegMetadata, stripPngMetadata } from "../documents/file-checks.js";
import { POLICIES, POLICY_KEYS, type PolicyKey } from "../declarations/policies.js";
import { Prisma } from "../generated/prisma/client.js";
import { missingInAccount } from "./account.js";
import { DOCUMENT_TYPES, requiredDocuments, SKILLS, TOOLS } from "./rules.js";
import { moveApplication } from "./transitions.js";

export async function getApplication(userId: string) {
  const app = await prisma.technicianApplication.findUnique({ where: { userId } });
  if (!app) throw new NotFoundException("APPLICATION_NOT_FOUND");
  return app;
}

/** What still blocks submission (empty = ready). */
export async function missingForSubmit(userId: string): Promise<string[]> {
  const [profile, docs, accepted] = await Promise.all([
    prisma.technicianProfile.findUnique({ where: { userId } }),
    prisma.technicianDocument.findMany({ where: { userId, deletedAt: null }, select: { type: true } }),
    currentAcceptances(userId),
  ]);
  const missing = await missingInAccount(userId);
  if (!profile || profile.skills.length === 0 || profile.tools.length === 0 || profile.yearsExperience == null) missing.push("profile");
  if (profile?.onSite && !profile.serviceArea) missing.push("profile:serviceArea");
  const have = new Set(docs.map((d) => d.type));
  for (const t of requiredDocuments(!!profile?.onSite)) if (!have.has(t)) missing.push(`doc:${t}`);
  for (const k of POLICY_KEYS) if (!accepted.has(k)) missing.push(`declaration:${k}`);
  return missing;
}

async function currentAcceptances(userId: string): Promise<Set<PolicyKey>> {
  const rows = await prisma.declarationAcceptance.findMany({ where: { userId } });
  return new Set(POLICY_KEYS.filter((k) => rows.some((r) => r.key === k && r.version === POLICIES[k].version)));
}

export async function overview(userId: string) {
  const [app, user, profile, documents, declarations, missing] = await Promise.all([
    getApplication(userId),
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    prisma.technicianProfile.findUnique({ where: { userId } }),
    prisma.technicianDocument.findMany({ where: { userId, deletedAt: null }, orderBy: { createdAt: "asc" },
      select: { id: true, type: true, originalName: true, mimeType: true, size: true, createdAt: true } }),
    prisma.declarationAcceptance.findMany({ where: { userId }, orderBy: { acceptedAt: "asc" } }),
    missingForSubmit(userId),
  ]);
  const reapplyAfter = app.status === "rejected" && app.decidedAt
    ? new Date(app.decidedAt.getTime() + config.reapplyAfterDays * 86_400_000) : null;
  return {
    status: app.status, submittedAt: app.submittedAt, decisionReason: app.decisionReason,
    requestedItems: app.requestedItems, requestMessage: app.requestMessage, reapplyAfter,
    contact: { name: user.name, email: user.email, emailVerified: user.emailVerified,
               phoneNumber: user.phoneNumber, phoneNumberVerified: !!user.phoneNumberVerified },
    profile, documents, missing,
    requiredDocuments: requiredDocuments(!!profile?.onSite),
    declarations: POLICY_KEYS.map((k) => ({ key: k, title: POLICIES[k].title, version: POLICIES[k].version,
      acceptedAt: declarations.filter((d) => d.key === k && d.version === POLICIES[k].version).at(-1)?.acceptedAt ?? null })),
  };
}

/** Editing is allowed in draft, or in info_requested for the items the admin listed. */
async function assertEditable(userId: string, item: string) {
  const app = await getApplication(userId);
  if (app.status === "draft") return app;
  if (app.status === "info_requested" && app.requestedItems.includes(item)) return app;
  throw new ForbiddenException("NOT_EDITABLE_NOW");
}

export interface ProfileInput {
  skills: string[]; tools: string[]; yearsExperience: number; workHistory?: string; onSite: boolean;
  serviceArea?: string; preferredHours?: string; languages?: string[]; bio?: string;
}

export const text = (v: unknown, max: number) => {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new BadRequestException("INVALID_TEXT");
  return v.trim();
};
export const list = (v: unknown, allowed?: string[]) => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.length > 60)) throw new BadRequestException("INVALID_LIST");
  if (allowed && v.some((x) => !allowed.includes(x))) throw new BadRequestException("UNKNOWN_VALUE");
  return [...new Set(v as string[])];
};

export async function saveProfile(userId: string, body: Partial<ProfileInput>) {
  await assertEditable(userId, "profile");
  const years = typeof body.yearsExperience === "number" ? body.yearsExperience : NaN; // not Number(): null, "", true and "0x10" are not a count of years
  if (!Number.isInteger(years) || years < 0 || years > 60) throw new BadRequestException("INVALID_YEARS");
  const data = {
    skills: list(body.skills, SKILLS), tools: list(body.tools, TOOLS), yearsExperience: years,
    workHistory: text(body.workHistory, 2000), onSite: body.onSite === true, serviceArea: text(body.serviceArea, 200),
    preferredHours: text(body.preferredHours, 200), languages: list(body.languages ?? []), bio: text(body.bio, 1000),
  };
  await prisma.technicianProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  await writeAudit({ action: "application.profile_saved", actorId: userId, target: userId });
}

/** What storeUploadedFile names a file (randomUUID + the type's extension); the orphan sweep deletes only names like this (pdf: files from before photos only). */
export const STORED_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|pdf)$/;

/** Size, content type (JPG/PNG by content only), metadata removal and storage outside the served folders. */
export async function storeUploadedFile(file: { buffer: Buffer; originalname: string; size: number }) {
  if (file.size > config.maxDocumentBytes) throw new PayloadTooLargeException("FILE_TOO_LARGE");
  const kind = detectType(file.buffer);
  if (!kind) throw new BadRequestException("FILE_TYPE_NOT_ALLOWED"); // JPG or PNG by content only
  let bytes = file.buffer;
  try {
    if (kind.mime === "image/jpeg") bytes = stripJpegMetadata(bytes);
    if (kind.mime === "image/png") bytes = stripPngMetadata(bytes);
  } catch {
    throw new BadRequestException("FILE_DAMAGED");
  }
  const storedName = `${randomUUID()}.${kind.ext}`;
  await mkdir(config.storageDir, { recursive: true, mode: 0o700 }); // ID documents: only the API's own account may read them
  await writeFile(join(config.storageDir, storedName), bytes, { flag: "wx", mode: 0o600 });
  const originalName = file.originalname.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120);
  return { storedName, originalName, mimeType: kind.mime, size: bytes.length };
}

export async function addDocument(userId: string, type: string, file: { buffer: Buffer; originalname: string; size: number } | undefined) {
  if (!DOCUMENT_TYPES.includes(type as DocumentType)) throw new BadRequestException("UNKNOWN_DOCUMENT_TYPE");
  await assertEditable(userId, `doc:${type}`);
  if (!file) throw new BadRequestException("FILE_REQUIRED");
  const count = await prisma.technicianDocument.count({ where: { userId, deletedAt: null } });
  if (count >= config.maxDocumentsPerApplicant) throw new ConflictException("TOO_MANY_FILES");
  const stored = await storeUploadedFile(file);
  let doc;
  try {
    // Count and insert under a per-applicant lock: parallel uploads each saw room under the cap and all got in (audit B-8).
    doc = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      if (!await tx.technicianApplication.count({ where: { userId } })) throw new NotFoundException("APPLICATION_NOT_FOUND"); // deleted since the check above
      if (await tx.technicianDocument.count({ where: { userId, deletedAt: null } }) >= config.maxDocumentsPerApplicant) throw new ConflictException("TOO_MANY_FILES");
      return tx.technicianDocument.create({
        data: { userId, type: type as DocumentType, storedName: stored.storedName, originalName: stored.originalName, mimeType: stored.mimeType, size: stored.size },
      });
    });
  } catch (e) {
    await removeStoredFile(stored.storedName); // no row, no file (audit F-06)
    throw e;
  }
  await writeAudit({ action: "document.uploaded", actorId: userId, target: doc.id, details: { type } });
  return { id: doc.id, type: doc.type, originalName: stored.originalName, mimeType: stored.mimeType, size: doc.size, createdAt: doc.createdAt };
}

export async function deleteDocument(userId: string, documentId: string) {
  const doc = await prisma.technicianDocument.findFirst({ where: { id: documentId, userId, deletedAt: null } });
  if (!doc) throw new NotFoundException("DOCUMENT_NOT_FOUND"); // also when it belongs to someone else
  await assertEditable(userId, `doc:${doc.type}`);
  // Row first: a failed unlink leaves an orphan file, not a live row without its file (audit C-08).
  await prisma.technicianDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date() } });
  await removeStoredFile(doc.storedName);
  await writeAudit({ action: "document.deleted", actorId: userId, target: doc.id, details: { type: doc.type, by: "applicant" } });
}

export async function removeStoredFile(storedName: string) {
  await unlink(join(config.storageDir, storedName)).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
}

export async function acceptDeclarations(userId: string, keys: unknown) {
  const app = await getApplication(userId);
  if (!["contact_unverified", "draft", "info_requested"].includes(app.status)) throw new ForbiddenException("NOT_EDITABLE_NOW");
  const wanted = list(keys, POLICY_KEYS) as PolicyKey[];
  if (wanted.length === 0) throw new BadRequestException("NOTHING_TO_ACCEPT");
  await prisma.declarationAcceptance.createMany({ data: wanted.map((k) => ({ userId, key: k, version: POLICIES[k].version })), skipDuplicates: true });
  await writeAudit({ action: "declarations.accepted", actorId: userId, target: userId,
    details: Object.fromEntries(wanted.map((k) => [k, POLICIES[k].version])) });
}

/** A signed-in person begins an application. It gives no access to customers or work. */
export async function start(userId: string, body: { acceptTerms?: unknown; acceptPrivacy?: unknown }, ip: string | null) {
  if (await prisma.technicianApplication.count({ where: { userId } })) throw new ConflictException("APPLICATION_EXISTS");
  const missing = await missingInAccount(userId);
  if (missing.length) throw new ConflictException({ message: "ACCOUNT_INCOMPLETE", missing });
  if (body?.acceptTerms !== true || body.acceptPrivacy !== true) throw new BadRequestException("POLICIES_NOT_ACCEPTED");
  if (config.authRateLimit) {
    const today = { action: "application.started", createdAt: { gte: new Date(Date.now() - 86_400_000) } };
    const [fromIp, all] = await Promise.all([ip ? prisma.auditLog.count({ where: { ...today, ip } }) : 0, prisma.auditLog.count({ where: today })]);
    if (fromIp >= config.technicianSignUpsPerIpPerDay || all >= config.technicianSignUpsPerDayGlobal) throw new HttpException("TOO_MANY_ATTEMPTS", 429);
  }
  try {
    const [app] = await prisma.$transaction([
      prisma.technicianApplication.create({ data: { userId, status: "draft" } }), // email and number are confirmed already
      prisma.declarationAcceptance.createMany({ data: (["terms", "privacy"] as const).map((key) => ({ userId, key, version: POLICIES[key].version })), skipDuplicates: true }),
    ]);
    await writeAudit({ action: "application.started", actorId: userId, target: userId, ip });
    return app;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictException("APPLICATION_EXISTS"); // two starts at the same moment
    throw e;
  }
}

export async function submit(userId: string) {
  const app = await getApplication(userId);
  const missing = await missingForSubmit(userId);
  if (missing.length) throw new ConflictException({ message: "INCOMPLETE", missing });
  return moveApplication(app.id, "submitted", { kind: "applicant", id: userId });
}

export async function withdraw(userId: string) {
  const app = await getApplication(userId);
  return moveApplication(app.id, "withdrawn", { kind: "applicant", id: userId });
}

export async function reapply(userId: string) {
  const app = await getApplication(userId);
  return moveApplication(app.id, "draft", { kind: "applicant", id: userId });
}
