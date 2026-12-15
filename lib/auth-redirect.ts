export function safeRedirectPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }
  return trimmed;
}

export function authUrlWithRedirect(kind: "sign-in" | "sign-up", redirectUrl?: string | null): string {
  const safe = safeRedirectPath(redirectUrl);
  if (!safe) return `/${kind}`;
  return `/${kind}?redirect_url=${encodeURIComponent(safe)}`;
}
