import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Put, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { list, text } from "../applications/applicant.service.js";
import { requiredDocuments, SKILLS, TOOLS } from "../applications/rules.js";
import { listFor } from "../change-requests/change-requests.service.js";
import { ApprovedTechnicianGuard } from "./approved.guard.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

const FIELDS = ["skills", "tools", "onSite", "serviceArea", "preferredHours"] as const;
/** Reviewed at application time; after approval they change only through the admin. */
const LOCKED = ["bio", "workHistory", "languages", "yearsExperience"];

const view = (p: { skills: string[]; tools: string[]; onSite: boolean; serviceArea: string | null; preferredHours: string | null }) =>
  Object.fromEntries(FIELDS.map((k) => [k, p[k]]));

@Controller("technician")
@OpenInside()
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianAccountController {
  @Get("account")
  async account(@Session() s: UserSession) {
    const profile = await prisma.technicianProfile.findUnique({ where: { userId: s.user.id } });
    if (!profile) throw new NotFoundException("PROFILE_NOT_FOUND");
    return { profile: view(profile), changeRequests: await listFor(s.user.id) };
  }

  /** Same limits as the application form; the application status stays approved (no new review). */
  @Put("profile")
  async save(@Session() s: UserSession, @Body() body: Record<string, unknown> = {}) {
    if (LOCKED.some((k) => k in body)) throw new BadRequestException("FIELD_NOT_EDITABLE");
    const old = await prisma.technicianProfile.findUnique({ where: { userId: s.user.id } });
    if (!old) throw new NotFoundException("PROFILE_NOT_FOUND");
    if (Array.isArray(body.skills) && body.skills.some((x) => !SKILLS.includes(x))) throw new BadRequestException("UNKNOWN_SKILL");
    if (Array.isArray(body.tools) && body.tools.some((x) => !TOOLS.includes(x))) throw new BadRequestException("UNKNOWN_TOOL");
    if (typeof body.onSite !== "boolean") throw new BadRequestException("INVALID_ON_SITE");
    const area = text(body.serviceArea, 200);
    const data = {
      skills: list(body.skills, SKILLS), tools: list(body.tools, TOOLS), onSite: body.onSite,
      serviceArea: body.onSite ? area : null, // no stale area once the technician stops working on site
      preferredHours: text(body.preferredHours, 200),
    };
    // Same rules as submitting: at least one skill and tool, and an area when working on site.
    if (!data.skills.length || !data.tools.length) throw new BadRequestException("INVALID_LIST");
    if (data.onSite && !area) throw new BadRequestException("SERVICE_AREA_REQUIRED");
    if (data.onSite && !old.onSite) { // A-17: after approval a document gets on file only through a change request an admin approved
      const have = new Set((await prisma.technicianDocument.findMany({ where: { userId: s.user.id, deletedAt: null }, select: { type: true } })).map((d) => d.type));
      if (requiredDocuments(true).some((t) => !have.has(t))) throw new ConflictException("DOCUMENTS_REQUIRED");
    }
    const saved = await prisma.technicianProfile.update({ where: { userId: s.user.id }, data });
    const same = (k: (typeof FIELDS)[number]) => JSON.stringify(Array.isArray(old[k]) ? [...(old[k] as string[])].sort() : old[k])
      === JSON.stringify(Array.isArray(data[k]) ? [...(data[k] as string[])].sort() : data[k]);
    await writeAudit({ action: "technician.profile_updated", actorId: s.user.id, target: s.user.id,
      details: { fields: FIELDS.filter((k) => !same(k)) } });
    return view(saved);
  }
}
