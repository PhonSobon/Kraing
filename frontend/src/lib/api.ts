// Talking to the website (worker/index.js). Errors become exceptions with its message; signed out goes to the login page.
import { keyOf, newPassword } from "../../../local/password.js";

async function handle<T>(r: Response): Promise<T> {
  if (r.status === 401 && !location.pathname.startsWith("/login")) location.href = "/login";
  const j = await r.json().catch(() => ({}));
  if (r.status === 403 && j.error === "Choose your own password first") location.href = "/change-password";
  if (!r.ok) throw new Error(j.error_description || j.error || `HTTP ${r.status}`);
  return j as T;
}
const send = async (url: string, init?: RequestInit) => {
  try { return await fetch(url, init); } catch { throw new Error("Kraing is not answering. Check your internet connection."); }
};
/** JSON request -> JSON reply. */
export const api = async <T = any>(url: string, body?: unknown, method = "POST"): Promise<T> =>
  handle<T>(await send(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }));
export const getJson = async <T = any>(url: string): Promise<T> => handle<T>(await send(url));
export const del = async <T = any>(url: string): Promise<T> => handle<T>(await send(url, { method: "DELETE" }));

/** The password stays in the browser; what is sent is a key made from it (local/password.js). */
export async function passwordKey(username: string, password: string): Promise<string> {
  const { salt } = await api<{ salt: string }>("/api/auth/salt", { username });
  return keyOf(password, salt);
}
/** Without `next` the password stays; without `name` the user name stays. */
export async function changePassword(username: string, current: string, next: string, name = username) {
  if (current === next) throw new Error("Choose a password different from the current one.");
  return api("/api/auth/password", { current: await passwordKey(username, current), ...(next && await newPassword(next)), ...(name !== username && { username: name }) });
}
export { newPassword };
