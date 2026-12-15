"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { StateMark } from "@/components/state-mark";
import { ThemeControl } from "@/components/theme-control";
import { authUrlWithRedirect } from "@/lib/auth-redirect";
import { STAGES, type Progress, type Stage, type Status } from "@/lib/pipeline/stages";
import type { Theme } from "@/lib/theme";
import { rememberGuestReturn } from "./auth-prompt-modal";
import { useGuestLifecycle } from "./use-guest-lifecycle";

type Step = "done" | "current" | "failed" | "pending";

type Props = {
  analysisId: string;
  expiresAt: number;
  repository: { owner: string; name: string };
  initialCommitSha: string | null;
  initial: Progress;
  initialTheme: Theme;
};

const POLL_INTERVAL_MS = 600;

export function GuestAnalysisProgress({
  analysisId,
  expiresAt,
  repository,
  initialCommitSha,
  initial,
  initialTheme,
}: Props) {
  useGuestLifecycle(expiresAt);
  const router = useRouter();
  const [progress, setProgress] = useState<Progress>(initial);
  const [commitSha, setCommitSha] = useState<string | null>(initialCommitSha);
  const [lost, setLost] = useState<string | null>(null);

  const following = progress.status === "queued" || progress.status === "running";
  const complete = progress.status === "complete";

  useEffect(() => {
    if (!following) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch(`/api/guest/analyses/${analysisId}/progress`, { cache: "no-store" });
        if (res.status === 404) {
          if (!cancelled) window.location.replace("/");
          return;
        }
        if (!res.ok) {
          if (!cancelled) setLost(`HTTP ${res.status}`);
          return;
        }
        const data = (await res.json()) as {
          status: Status;
          stage: Stage | null;
          message: string | null;
          commitSha: string | null;
        };
        if (cancelled) return;
        setLost(null);
        if (data.commitSha) setCommitSha(data.commitSha);
        setProgress((curr) =>
          curr.status === data.status && curr.stage === data.stage && curr.message === data.message
            ? curr
            : { status: data.status, stage: data.stage, message: data.message },
        );
      } catch (err) {
        if (!cancelled) setLost(err instanceof Error ? err.message : "Network error");
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);
    void poll();

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [analysisId, following]);

  useEffect(() => {
    if (complete) router.refresh();
  }, [complete, router]);

  const current = STAGES.findIndex((s) => s.stage === progress.stage);
  const step = (i: number): Step => {
    if (progress.status === "complete") return "done";
    if (progress.status === "queued" || current === -1 || i > current) return "pending";
    if (i < current) return "done";
    if (progress.status === "failed") return "failed";
    return "current";
  };

  const claimUrl = `/explore/${analysisId}/claim`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-9 shrink-0 items-center gap-3 border-b border-line bg-surface px-3 text-xs">
        <Link href="/" className="font-mono text-xs font-semibold tracking-tight transition-colors hover:text-accent">
          codemapper
        </Link>
        <span className="text-line">/</span>
        <span className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
          guest preview
        </span>
        <div className="ml-auto flex items-center gap-2">
          <ThemeControl initial={initialTheme} />
          <Link
            href={authUrlWithRedirect("sign-in", claimUrl)}
            onClick={() => rememberGuestReturn(claimUrl)}
            className="inline-flex h-6 items-center rounded border border-line px-2 font-mono text-[11px] text-fg transition-colors hover:bg-raised"
          >
            Sign in
          </Link>
          <Link
            href={authUrlWithRedirect("sign-up", claimUrl)}
            onClick={() => rememberGuestReturn(claimUrl)}
            className="inline-flex h-6 items-center rounded bg-accent px-2 font-mono text-[11px] font-medium text-accent-fg transition-opacity hover:opacity-90"
          >
            Sign up
          </Link>
        </div>
      </header>

      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-line px-3 text-xs">
        <h1 className="font-mono text-[13px]">
          <span className="text-fg-muted">{repository.owner}/</span>
          {repository.name}
        </h1>
        {commitSha && (
          <span className="font-mono text-fg-muted" title={commitSha}>
            {commitSha.slice(0, 7)}
          </span>
        )}
        <span className="flex items-center gap-1.5 text-fg-muted">
          <StateMark status={progress.status} />
          {progress.status}
        </span>
        {progress.status === "failed" && (
          <Link
            href="/"
            className="ml-auto inline-flex h-6 items-center rounded border border-line px-2 text-xs hover:bg-raised"
          >
            Try another repo
          </Link>
        )}
      </div>

      <div className="px-3 py-4">
        <ol className="max-w-2xl text-xs">
          {STAGES.map(({ stage, label }, i) => {
            const state = step(i);
            const displayLabel = stage === "store" ? "Prepare map" : label;
            const detail = state === "current" || state === "failed" ? progress.message : null;
            return (
              <li key={stage} className="grid grid-cols-[1rem_7rem_minmax(0,1fr)] items-baseline gap-x-2 py-1">
                <span className={state === "pending" ? "text-line" : "text-fg"}>
                  <StepMark state={state} />
                </span>
                <span className={state === "pending" ? "text-fg-muted" : "text-fg"}>{displayLabel}</span>
                <span className={state === "failed" ? "text-fg" : "text-fg-muted"}>{detail}</span>
              </li>
            );
          })}
        </ol>

        {complete && progress.message && <p className="mt-3 text-xs text-fg">{progress.message} — opening the map…</p>}
        {lost && (
          <p className="mt-3 max-w-2xl text-xs text-fg">
            Live updates stopped ({lost}).{" "}
            <Link href="/" className="underline hover:text-accent">
              Return home
            </Link>{" "}
            to start again.
          </p>
        )}
      </div>
    </div>
  );
}

function StepMark({ state }: { state: Step }) {
  switch (state) {
    case "done":
      return <StateMark status="complete" />;
    case "current":
      return <StateMark status="running" />;
    case "failed":
      return <StateMark status="failed" />;
    case "pending":
      return <StateMark status="queued" />;
  }
}
