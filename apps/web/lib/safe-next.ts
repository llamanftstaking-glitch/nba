/**
 * The destination after sign-in. Only a path on this site is accepted; anything else becomes "/".
 * Browsers treat a backslash like a slash and drop tabs and newlines inside a URL, so "/\\host" and "/\t/host" would
 * leave the site: they are refused outright, and the result is rebuilt from a parsed same-origin URL.
 */
export function safeNext(raw: string | null | undefined, origin: string = typeof window === "undefined" ? "http://localhost" : window.location.origin): string {
  if (!raw || raw[0] !== "/" || raw.length > 2048) return "/";
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw) || raw.startsWith("//")) return "/";
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return "/";
  }
  if (url.origin !== origin) return "/";
  if (url.pathname === "/login" || url.pathname.startsWith("/login/")) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}
