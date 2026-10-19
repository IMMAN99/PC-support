import { prisma } from "../prisma.js";

/** Nothing is ever sent: messages that would go out by email/SMS are stored for the developer to read. */
export async function sendToOutbox(channel: "email" | "sms", recipient: string, subject: string, body: string) {
  await prisma.devOutbox.create({ data: { channel, recipient, subject, body } });
}
