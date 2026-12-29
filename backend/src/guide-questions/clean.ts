const D = "[0-9۰-۹٠-٩]";
const SECRET = "رمز|پسورد|گذرواژه|پسوورد|کد (?:ورود|تایید|تأیید|یک ?بار|پیامک)|pass ?word|passw?o?r?d?|passcode|\\bpin\\b|\\bcvv2?\\b|\\bramz|\\botp\\b";
// a secret's word, then soon a sign or word that gives its value, or something with 3 digits or more
const GIVES_SECRET = new RegExp(`(?:${SECRET})[^\\n]{0,25}?(?:[:=]|\\bis\\b|${D}[^\\s]*${D}[^\\s]*${D})`, "iu");
const EMAIL = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/gu;
const LINK = /(?:https?:\/\/|www\.)\S+/giu;
const IP = new RegExp(`${D}{1,3}(?:\\.${D}{1,3}){3}`, "gu");
// 7 digits or more, also with spaces or dashes: phone, card and national numbers. Error codes (0x0000007B, KB5034441) start with a letter.
const LONG_NUMBER = new RegExp(`(?<![0-9۰-۹٠-٩A-Za-z])\\+?${D}(?:[ ()\\-]{0,2}${D}){6,}`, "gu");

/** The question without contact details, or null when it seems to give a password or code. Names are not found: whoever reads the list removes them. */
export function cleanQuestion(raw: string): string | null {
  const text = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim();
  if (GIVES_SECRET.test(text)) return null;
  return text.replace(EMAIL, "[…]").replace(LINK, "[…]").replace(IP, "[…]").replace(LONG_NUMBER, "[…]");
}
