import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { verifyPassword as verifyFirst } from "better-auth/crypto";

/** scrypt at the strength OWASP asks for (N=2^15, r=8, p=3; the library's default is weaker), stored as `s2:<salt>:<key>`.
 *  Hashes without the prefix are the library's own from before; they keep working until that password is changed. */
const derive = (password: string, salt: string) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize("NFKC"), salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `s2:${salt}:${(await derive(password, salt)).toString("hex")}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (!hash.startsWith("s2:")) return verifyFirst({ hash, password });
  const [, salt, key] = hash.split(":");
  const want = Buffer.from(key ?? "", "hex"), got = await derive(password, salt);
  return want.length === got.length && timingSafeEqual(want, got);
}
