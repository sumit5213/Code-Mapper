"use client";

import { useEffect } from "react";

// Redirects guest previews back to the home landing page if the user refreshes
// the browser or once the guest preview session time expires.
export function useGuestLifecycle(expiresAt: number): void {
  useEffect(() => {
    const entries = performance.getEntriesByType("navigation");
    const nav = entries[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type === "reload") {
      window.location.replace("/");
      return;
    }

    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) {
      window.location.replace("/");
      return;
    }

    const timer = window.setTimeout(() => {
      window.location.replace("/");
    }, remainingMs);

    return () => window.clearTimeout(timer);
  }, [expiresAt]);
}
