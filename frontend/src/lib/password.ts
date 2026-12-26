// What a strong password needs, shown while typing. The server gets only a key made from the password, so the check is here.
// No field may cut a long password (maxLength does that without a word): the sign-in would then refuse what the person typed.
const MAX = 128;

export const PASSWORD_RULES: { text: string; ok: (pw: string, username: string) => boolean }[] = [
  { text: "At least 8 characters", ok: pw => pw.length >= 8 && pw.length <= MAX },
  { text: "An upper-case letter (A-Z)", ok: pw => /[A-Z]/.test(pw) },
  { text: "A lower-case letter (a-z)", ok: pw => /[a-z]/.test(pw) },
  { text: "A number (0-9)", ok: pw => /[0-9]/.test(pw) },
  { text: "A special character (! @ # $ % …)", ok: pw => /[^A-Za-z0-9\s]/.test(pw) },
  { text: "No spaces", ok: pw => !/\s/.test(pw) },
  { text: "No user name inside it", ok: (pw, u) => !u || !pw.toLowerCase().includes(u.trim().toLowerCase()) },
];

export const isStrong = (pw: string, username = "") => PASSWORD_RULES.every(r => r.ok(pw, username));
