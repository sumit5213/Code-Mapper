"use client";

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import {
  guestExplainFileAction,
  guestExplainFolderAction,
  guestFileAtHeadAction,
  guestRepositoryHeadAction,
} from "@/app/explore/[id]/actions";
import { AnalysisView } from "@/components/analysis-view";
import type { Tab } from "@/components/detail-pane";
import { ThemeControl } from "@/components/theme-control";
import { authUrlWithRedirect } from "@/lib/auth-redirect";
import type { Coverage, Edge, ParsedFile, Project, Route } from "@/lib/parser/types";
import type { ModelRole } from "@/lib/roles";
import type { Theme } from "@/lib/theme";
import { AuthPromptModal, rememberGuestReturn } from "./auth-prompt-modal";
import { useGuestLifecycle } from "./use-guest-lifecycle";

type ModalReason = "limit" | "rerun" | "manual";

type Props = {
  analysisId: string;
  expiresAt: number;
  repository: {
    owner: string;
    name: string;
    projects: Project[];
    skipped: number;
    unresolved: number;
  };
  commitSha: string;
  files: ParsedFile[];
  edges: Edge[];
  routes: Route[];
  routeCoverage: Coverage["routes"];
  modelRoles: Record<string, ModelRole>;
  initialRemainingExplanations: number;
  maxExplanations: number;
  initialTheme: Theme;
};

export function GuestWorkspace({
  analysisId,
  expiresAt,
  repository,
  commitSha,
  files,
  edges,
  routes,
  routeCoverage,
  modelRoles,
  initialRemainingExplanations,
  maxExplanations,
  initialTheme,
}: Props) {
  useGuestLifecycle(expiresAt);
  const [remaining, setRemaining] = useState(initialRemainingExplanations);
  const [viewState, setViewState] = useState<{ select: string | null; tab: Tab }>({
    select: null,
    tab: "structure",
  });
  const [modal, setModal] = useState<{
    open: boolean;
    reason: ModalReason;
    select?: string;
    tab?: Tab;
    autoExplain?: boolean;
  }>({ open: false, reason: "limit" });

  const buildClaimUrl = useCallback(
    (override?: { select?: string | null; tab?: Tab; autoExplain?: boolean }) => {
      const params = new URLSearchParams();
      const select = override?.select !== undefined ? override.select : viewState.select;
      const tab = override?.tab ?? viewState.tab;
      if (select) params.set("select", select);
      if (tab) params.set("tab", tab);
      if (override?.autoExplain) params.set("autoExplain", "1");
      const query = params.toString();
      return `/explore/${analysisId}/claim${query ? `?${query}` : ""}`;
    },
    [analysisId, viewState],
  );

  const headerClaimUrl = useMemo(() => buildClaimUrl(), [buildClaimUrl]);
  const modalClaimUrl = useMemo(
    () =>
      modal.open
        ? buildClaimUrl({
            select: modal.select ?? viewState.select,
            tab: modal.tab ?? viewState.tab,
            autoExplain: modal.autoExplain,
          })
        : headerClaimUrl,
    [modal, buildClaimUrl, viewState, headerClaimUrl],
  );

  const handleRequestAuth = useCallback(
    (context?: { select?: string; tab?: Tab; autoExplain?: boolean; reason: ModalReason }) => {
      setModal({
        open: true,
        reason: context?.reason ?? "manual",
        select: context?.select,
        tab: context?.tab,
        autoExplain: context?.autoExplain,
      });
    },
    [],
  );

  const guestConfig = useMemo(
    () => ({
      initialRemainingExplanations,
      maxExplanations,
      onRemainingChange: setRemaining,
      onRequestAuth: handleRequestAuth,
      explainFile: guestExplainFileAction,
      explainFolder: guestExplainFolderAction,
      repositoryHead: guestRepositoryHeadAction,
      fileAtHead: guestFileAtHeadAction,
    }),
    [initialRemainingExplanations, maxExplanations, handleRequestAuth],
  );

  const modalCopy =
    modal.reason === "rerun"
      ? {
          title: "Sign in to re-analyse repositories",
          description:
            "Guest previews run once for the current session. Sign in or create a free account to re-analyse at the latest commit and keep your project synced.",
        }
      : modal.reason === "manual"
        ? {
            title: "Save this project to your workspace",
            description:
              "Sign in or create a free account to save this map to your dashboard and unlock unlimited AI explanations.",
          }
        : {
            title: `You've used your ${maxExplanations} free guest explanations`,
            description:
              "Sign in or create a free account to unlock unlimited AI file and folder explanations, save this project to your dashboard, and continue right where you left off.",
          };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-9 shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
        <Link
          href="/"
          className="font-mono text-xs font-semibold tracking-tight transition-colors hover:text-accent"
        >
          codemapper
        </Link>
        <span className="text-line">/</span>
        <span className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
          guest preview
        </span>
        <span className="hidden font-mono text-[11px] text-fg-muted tabular-nums sm:inline">
          {remaining}/{maxExplanations} free explanations left
        </span>
        <div className="ml-auto flex items-center gap-2">
          <ThemeControl initial={initialTheme} />
          <Link
            href={authUrlWithRedirect("sign-in", headerClaimUrl)}
            onClick={() => rememberGuestReturn(headerClaimUrl)}
            className="inline-flex h-6 items-center rounded border border-line px-2 font-mono text-[11px] text-fg transition-colors hover:bg-raised"
          >
            Sign in
          </Link>
          <Link
            href={authUrlWithRedirect("sign-up", headerClaimUrl)}
            onClick={() => rememberGuestReturn(headerClaimUrl)}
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
        <span className="font-mono text-fg-muted" title={commitSha}>
          {commitSha.slice(0, 7)}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleRequestAuth({ reason: "manual" })}
            className="h-6 rounded border border-line px-2 text-xs hover:bg-raised"
          >
            Save to dashboard
          </button>
        </span>
      </div>

      <AnalysisView
        files={files}
        edges={edges}
        routes={routes}
        routeCoverage={routeCoverage}
        modelRoles={modelRoles}
        analysisId={analysisId}
        commitSha={commitSha}
        repository={{
          name: repository.name,
          projects: repository.projects,
          skipped: repository.skipped,
          unresolved: repository.unresolved,
        }}
        onViewStateChange={setViewState}
        guest={guestConfig}
      />

      <AuthPromptModal
        open={modal.open}
        onClose={() => setModal((prev) => ({ ...prev, open: false }))}
        title={modalCopy.title}
        description={modalCopy.description}
        redirectUrl={modalClaimUrl}
      />
    </div>
  );
}
