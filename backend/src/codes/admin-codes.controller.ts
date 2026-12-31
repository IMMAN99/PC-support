import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { creditToman } from "../credits/pricing.js";
import { type GiftCode, Prisma } from "../generated/prisma/client.js";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import { prisma } from "../prisma.js";
import { addDays, tehranAt, tehranIso } from "../reservations/office-days.js";
import { holders, notify } from "../staff-messages/notify.js";
import { assertPercent, codeOf, invalid, MAX_PERCENT, percentLimit, takes, topShare } from "./codes.js";

type AdminReq = Request & { session: { user: { id: string } } };
type Body_ = Record<"code" | "name" | "percent" | "maxGift" | "minCredits" | "from" | "to" | "maxUses", unknown>;

function whole(b: Body_, field: "percent" | "maxGift" | "minCredits" | "maxUses", min: number, max: number): number {
  const v = b[field];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw invalid(field);
  return v;
}
/** A real day, as "2026-12-31". */
function day(b: Body_, field: "from" | "to"): string {
  const v = b[field];
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw invalid(field);
  return v;
}
/** `used`: paid ones. A use that is only held may become free again, so it doesn't end the code. */
const stateOf = (c: GiftCode, used: number, now: Date) => c.stoppedAt || c.endsAt <= now || (c.startedAt && used >= c.maxUses) ? "ended" : !c.startedAt ? "waiting" : c.startsAt > now ? "planned" : "running";

/** «کدها»: growth makes a code, finance starts it. After the start it can only be ended. */
@Controller("admin/codes")
@AdminOnly()
export class AdminCodesController {
  @Get()
  @Can("codes.view")
  async list() {
    const [codes, uses, share, toman] = await Promise.all([prisma.giftCode.findMany({ orderBy: { madeAt: "desc" }, take: 200 }),
      prisma.payment.groupBy({ by: ["giftCodeId", "status"], where: { giftCodeId: { not: null }, ...takes() }, _count: true, _sum: { giftCredits: true } }), topShare(), creditToman()]);
    const names = new Map((await prisma.user.findMany({ where: { id: { in: codes.flatMap((c) => [c.madeBy, c.startedBy ?? []].flat()) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const now = new Date();
    return codes.map((c) => {
      const mine = uses.filter((u) => u.giftCodeId === c.id), taken = mine.reduce((n, u) => n + u._count, 0), paid = mine.find((u) => u.status === "paid");
      const used = paid?._count ?? 0, state = stateOf(c, used, now), left = state === "ended" ? 0 : Math.max(0, c.maxUses - taken);
      const { stoppedBy: _s, startedBy, ...shown } = c;
      return { ...shown, lastDay: tehranIso(new Date(c.endsAt.getTime() - 1)), madeByName: names.get(c.madeBy) ?? null, startedByName: startedBy ? names.get(startedBy) ?? null : null,
        state, used, left, givenCredits: paid?._sum.giftCredits ?? 0,
        maxCostToman: state === "ended" ? 0 : Math.round(Math.max(0, c.maxUses - used) * c.maxGift * toman * share / 100) }; // the company pays the technicians' share of every gift credit
    });
  }

  /** What the form works out the highest cost with. */
  @Get("limits")
  @Can("codes.view")
  async limits() {
    const share = await topShare();
    return { maxPercent: percentLimit(share), costPerCredit: Math.round((await creditToman()) * share / 100) };
  }

  @Post()
  @Can("codes.prepare")
  @HttpCode(201)
  async make(@Body() b: Body_, @Req() req: AdminReq) {
    const body = b ?? ({} as Body_), me = req.session.user.id;
    const code = codeOf(body.code); if (!code) throw invalid("code");
    const name = typeof body.name === "string" ? body.name.trim() : ""; if (name.length < 2 || name.length > 60 || name.includes("\u0000")) throw invalid("name");
    const percent = whole(body, "percent", 1, MAX_PERCENT), maxGift = whole(body, "maxGift", 1, 300), minCredits = whole(body, "minCredits", 30, 3000), maxUses = whole(body, "maxUses", 1, 10_000);
    const from = day(body, "from"), to = day(body, "to");
    if (to < from || to < tehranIso(new Date()) || to > addDays(from, 366)) throw invalid("to");
    await assertPercent(percent);
    try {
      const c = await prisma.$transaction(async (tx) => {
        const c = await tx.giftCode.create({ data: { code, name, percent, maxGift, minCredits, maxUses, startsAt: tehranAt(from, 0), endsAt: tehranAt(addDays(to, 1), 0), madeBy: me } });
        await tx.auditLog.create({ data: { action: "code.made", actorId: me, target: c.id, details: { code, name, percent, maxGift, minCredits, from, to, maxUses } } });
        await notify(tx, "code_start", c.id, await holders(tx, "codes.start", { preparedBy: me }), { by: me });
        return c;
      });
      return { id: c.id, code: c.code };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictException("CODE_TAKEN");
      throw e;
    }
  }

  @Post(":id/start")
  @Can("codes.start")
  @HttpCode(200)
  async start(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const c = await this.load(id), me = req.session.user.id;
    if (c.startedAt || c.stoppedAt) throw new ConflictException("STATUS_CHANGED");
    if (c.endsAt <= new Date()) throw new ConflictException("CODE_OVER");
    await assertPercent(c.percent); // the pay settings may be others by now
    await assertCan(me, "codes.start", { preparedBy: c.madeBy }, skipOf(req), id);
    await this.step(id, me, "code.started", { startedAt: null, stoppedAt: null }, { startedAt: new Date(), startedBy: me });
    return { id };
  }

  @Post(":id/stop")
  @Can("codes.view")
  @HttpCode(200)
  async stop(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    await this.load(id);
    await this.step(id, req.session.user.id, "code.stopped", { stoppedAt: null }, { stoppedAt: new Date(), stoppedBy: req.session.user.id });
    return { id };
  }

  private async load(id: string) {
    const c = await prisma.giftCode.findUnique({ where: { id } });
    if (!c) throw new NotFoundException("CODE_NOT_FOUND");
    return c;
  }
  private step(id: string, actorId: string, action: string, from: Prisma.GiftCodeWhereInput, data: Prisma.GiftCodeUpdateManyMutationInput) {
    return prisma.$transaction(async (tx) => {
      if ((await tx.giftCode.updateMany({ where: { id, ...from }, data })).count !== 1) throw new ConflictException("STATUS_CHANGED");
      await tx.auditLog.create({ data: { action, actorId, target: id } });
    });
  }
}
