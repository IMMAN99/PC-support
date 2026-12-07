import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { DocumentType } from "../generated/prisma/enums.js";
import type { ChangeRequest } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { removeStoredFile, storeUploadedFile } from "../applications/applicant.service.js";
import { DOCUMENT_TYPES } from "../applications/rules.js";

type Upload = { buffer: Buffer; originalname: string; size: number };

/** What a technician sees; never the stored file name. */
export const toView = (r: ChangeRequest) => ({
  id: r.id, subject: r.subject, note: r.note, newName: r.newName, hasFile: !!r.storedName,
  status: r.status, reason: r.reason, createdAt: r.createdAt, decidedAt: r.decidedAt,
});

const cleanName = (v: unknown) => {
  const n = typeof v === "string" ? v.trim() : "";
  if (n.length < 3 || n.length > 100) throw new BadRequestException("INVALID_NAME");
  return n;
};

export function requireReason(v: unknown) {
  const r = typeof v === "string" ? v.trim() : "";
  if (r.length < 3 || r.length > 1000) throw new BadRequestException("REASON_REQUIRED");
  return r;
}

export const listFor = async (userId: string) =>
  (await prisma.changeRequest.findMany({ where: { userId }, orderBy: { createdAt: "desc" } })).map(toView);

export async function create(userId: string, body: Record<string, unknown>, file: Upload | undefined) {
  const subject = body.subject;
  if (typeof subject !== "string" || (subject !== "name" && !DOCUMENT_TYPES.includes(subject as DocumentType))) throw new BadRequestException("UNKNOWN_SUBJECT");
  if (subject !== "name" && (await prisma.technicianApplication.findUnique({ where: { userId }, select: { status: true } }))?.status !== "approved") {
    throw new ForbiddenException("NOT_APPROVED"); // documents are replaced only after approval; before it the application form is the place
  }
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!note) throw new BadRequestException("NOTE_REQUIRED");
  if (note.length > 1000) throw new BadRequestException("NOTE_TOO_LONG");
  const newName = subject === "name" ? cleanName(body.newName) : null;
  if (subject !== "name" && !file) throw new BadRequestException("FILE_REQUIRED");

  const stored = file ? await storeUploadedFile(file) : null;
  let row: ChangeRequest;
  try {
    row = await prisma.$transaction(async (tx) => {
      // Serialises concurrent requests of one technician for one subject, so "one open per subject" holds.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`change-request:${userId}:${subject}`}))`;
      if (await tx.changeRequest.count({ where: { userId, subject, status: "open" } })) throw new ConflictException("CHANGE_REQUEST_OPEN");
      return tx.changeRequest.create({
        data: { userId, subject, note, newName, storedName: stored?.storedName, mimeType: stored?.mimeType, size: stored?.size },
      });
    });
  } catch (e) {
    if (stored) await removeStoredFile(stored.storedName); // no row, no file
    throw e;
  }
  // after the try: the row is saved, so a failed audit write must not remove its file (audit B-9)
  await writeAudit({ action: "change_request.created", actorId: userId, target: row.id, details: { subject } });
  return toView(row);
}

/** Moves an open request to its final status in one guarded update; false when someone else decided it first. */
async function close(tx: Pick<typeof prisma, "changeRequest">, id: string, data: object) {
  const { count } = await tx.changeRequest.updateMany({ where: { id, status: "open" }, data: { ...data, decidedAt: new Date(), storedName: null } });
  if (count !== 1) throw new ConflictException("NOT_OPEN");
}

export async function withdraw(userId: string, id: string) {
  const row = await prisma.changeRequest.findFirst({ where: { id, userId } });
  if (!row) throw new NotFoundException("CHANGE_REQUEST_NOT_FOUND"); // also when it belongs to someone else
  if (row.status !== "open") throw new ConflictException("NOT_OPEN");
  await close(prisma, id, { status: "withdrawn" });
  if (row.storedName) await removeStoredFile(row.storedName);
  await writeAudit({ action: "change_request.withdrawn", actorId: userId, target: id, details: { subject: row.subject } });
}

async function openRequest(id: string) {
  const row = await prisma.changeRequest.findUnique({ where: { id } });
  if (!row) throw new NotFoundException("CHANGE_REQUEST_NOT_FOUND");
  if (row.status !== "open") throw new ConflictException("NOT_OPEN");
  return row;
}

export async function approve(adminId: string, id: string, typedName: unknown) {
  const row = await openRequest(id);
  const decided = { status: "approved" as const, decidedBy: adminId };
  if (row.subject === "name") {
    const newName = cleanName(typedName ?? row.newName);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { name: true } });
    await prisma.$transaction(async (tx) => {
      await close(tx, id, decided);
      await tx.user.update({ where: { id: row.userId }, data: { name: newName } }); // Better Auth's update-user refuses name changes
    });
    if (row.storedName) await removeStoredFile(row.storedName); // evidence is not kept past the decision
    await writeAudit({ action: "change_request.approved", actorId: adminId, target: id, details: { subject: "name", from: user.name.slice(0, 1) + "***", to: newName.slice(0, 1) + "***" } }); // initials only: names are personal data (audit F-05)
    return;
  }
  if (!row.storedName || !row.mimeType || row.size == null) throw new ConflictException("NOT_OPEN");
  const { fresh, replaced } = await prisma.$transaction(async (tx) => {
    const old = await tx.technicianDocument.findMany({ where: { userId: row.userId, type: row.subject as DocumentType, deletedAt: null } });
    await close(tx, id, decided);
    await tx.technicianDocument.updateMany({ where: { id: { in: old.map((d) => d.id) } }, data: { deletedAt: new Date() } });
    const doc = await tx.technicianDocument.create({
      data: { userId: row.userId, type: row.subject as DocumentType, storedName: row.storedName!, mimeType: row.mimeType!, size: row.size!,
        originalName: `document.${row.storedName!.split(".").pop()}` }, // the upload's own name is not kept for change requests
    });
    await tx.changeRequest.update({ where: { id }, data: { documentId: doc.id } });
    return { fresh: doc, replaced: old };
  });
  for (const d of replaced) await removeStoredFile(d.storedName);
  await writeAudit({ action: "change_request.approved", actorId: adminId, target: id,
    details: { subject: row.subject, documentId: fresh.id, replaced: replaced.map((d) => d.id) } });
}

export async function reject(adminId: string, id: string, reasonInput: unknown) {
  const reason = requireReason(reasonInput);
  const row = await openRequest(id);
  await close(prisma, id, { status: "rejected", decidedBy: adminId, reason });
  if (row.storedName) await removeStoredFile(row.storedName);
  await writeAudit({ action: "change_request.rejected", actorId: adminId, target: id, details: { subject: row.subject } });
}

export async function adminList() {
  // C-18: every open request (the admin's work) plus the newest 200 decided ones.
  const include = { user: { select: { id: true, name: true, email: true } } };
  const [openRows, doneRows] = await Promise.all([
    prisma.changeRequest.findMany({ where: { status: "open" }, orderBy: { createdAt: "desc" }, include }),
    prisma.changeRequest.findMany({ where: { status: { not: "open" } }, orderBy: { createdAt: "desc" }, take: 200, include }),
  ]);
  const rows = [...openRows, ...doneRows];
  const open = (r: { status: string }) => (r.status === "open" ? 0 : 1);
  return rows.sort((a, b) => open(a) - open(b)).map(({ user, ...r }) => ({ ...toView(r), user }));
}

export async function adminDetail(id: string) {
  const row = await prisma.changeRequest.findUnique({ where: { id }, include: { user: { select: { id: true, name: true, email: true } } } });
  if (!row) throw new NotFoundException("CHANGE_REQUEST_NOT_FOUND");
  const { user, ...rest } = row;
  const currentDocuments = row.subject === "name" ? [] : await prisma.technicianDocument.findMany({
    where: { userId: row.userId, type: row.subject as DocumentType, deletedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } });
  return { ...toView(rest), user, currentName: user.name, currentDocuments };
}
