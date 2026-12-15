"use client";

import Link from "next/link";
import { useEffect } from "react";
import { authUrlWithRedirect } from "@/lib/auth-redirect";
import { GUEST_RETURN_COOKIE } from "@/lib/guest/constants";

export function rememberGuestReturn(redirectUrl: string): void {
  if (typeof document === "undefined") return;
  if (!redirectUrl.startsWith("/explore/")) return;
  document.cookie = `${GUEST_RETURN_COOKIE}=${encodeURIComponent(redirectUrl)}; path=/; max-age=3600; SameSite=Lax`;
}

export function AuthPromptModal({
  open,
  onClose,
  title,
  description,
  redirectUrl,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  redirectUrl: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const signUpHref = authUrlWithRedirect("sign-up", redirectUrl);
  const signInHref = authUrlWithRedirect("sign-in", redirectUrl);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="guest-auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded border border-line bg-surface p-5 text-fg shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 font-mono text-[11px] text-accent">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent" />
          <span>full access required</span>
        </div>

        <h2 id="guest-auth-modal-title" className="mt-2 text-base font-semibold tracking-tight">
          {title}
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-fg-muted">{description}</p>

        <ul className="mt-3 space-y-1 border-t border-line pt-3 text-[11px] text-fg-muted">
          <li>• Unlimited AI explanations for every file and folder</li>
          <li>• Save explored repositories to your workspace dashboard</li>
          <li>• Return right where you left off with your cache preserved</li>
        </ul>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <Link
            href={signUpHref}
            onClick={() => rememberGuestReturn(redirectUrl)}
            className="inline-flex h-8 items-center justify-center rounded bg-accent px-3 font-mono text-xs font-medium text-accent-fg transition-opacity hover:opacity-90"
          >
            Sign up for free
          </Link>
          <Link
            href={signInHref}
            onClick={() => rememberGuestReturn(redirectUrl)}
            className="inline-flex h-8 items-center justify-center rounded border border-line bg-raised px-3 font-mono text-xs font-medium text-fg transition-colors hover:border-fg-muted"
          >
            Sign in
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto inline-flex h-8 items-center justify-center px-2 font-mono text-[11px] text-fg-muted hover:text-fg"
          >
            Keep exploring
          </button>
        </div>
      </div>
    </div>
  );
}
