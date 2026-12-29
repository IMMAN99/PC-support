/** Staff who can sign in to their work: not banned, and with a second way to prove who they are (a confirmed number or the app). */
export const CAN_WORK = { AND: [{ OR: [{ banned: false }, { banned: null }] }, { OR: [{ phoneNumberVerified: true }, { twoFactorEnabled: true }] }] };
