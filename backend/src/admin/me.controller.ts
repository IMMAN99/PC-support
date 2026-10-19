import { Controller, Get } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";

/** Any signed-in account (the global guard rejects anonymous requests). */
@Controller("me")
export class MeController {
  @Get()
  me(@Session() session: UserSession) {
    const u = session.user as UserSession["user"] & { role?: string; twoFactorEnabled?: boolean; isSenior?: boolean };
    return { id: u.id, email: u.email, name: u.name, role: u.role, isSenior: !!u.isSenior, twoFactorEnabled: !!u.twoFactorEnabled };
  }
}
