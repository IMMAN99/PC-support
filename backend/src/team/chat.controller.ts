import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { Can } from "../policy/can.decorator.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";
import { read, send, waitingRequests } from "./chat.js";

/** The office's side. Closed to an owner inside an account, also for reading: it would count as seen by that person. */
@Controller("admin/team/:userId")
@OpenInside(false)
@AdminOnly()
export class OfficeChatController {
  /** An open page asks every 5 seconds: not counted against the office's shared address, like the message bell. */
  @Get("messages")
  @Can("team.contact")
  @SkipThrottle()
  messages(@Param("userId") userId: string, @Query("before") before?: string) { return read(userId, "office", before); }

  @Get("requests")
  @Can("team.contact")
  requests(@Param("userId") userId: string) { return waitingRequests(userId); }

  @Post("messages")
  @Can("team.contact")
  send(@Param("userId") userId: string, @Body() b: Record<string, unknown>, @Session() s: UserSession) { return send(userId, "office", s.user.id, b); }
}

/** The technician's side: only their own thread, and only while they work. */
@Controller("technician/messages")
@OpenInside(false)
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianChatController {
  @Get()
  @SkipThrottle()
  messages(@Session() s: UserSession, @Query("before") before?: string) { return read(s.user.id, "technician", before); }

  @Post()
  send(@Body() b: Record<string, unknown>, @Session() s: UserSession) { return send(s.user.id, "technician", s.user.id, b); }
}
