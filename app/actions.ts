"use server";

import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { after } from "next/server";
import {
  createOrReuseGuestAnalysis,
  getOrCreateGuestSession,
  MAX_GUEST_ANALYSES,
  startGuestAnalysis,
} from "@/lib/guest/store";
import { parseRepositoryUrl, PipelineError } from "@/lib/pipeline/github";
import { claimAnalysis, continueRun } from "@/lib/pipeline/run";
import { submitRepository } from "@/lib/pipeline/submit";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type LandingFormState = {
  error: string | null;
  limitReached?: boolean;
  pendingUrl?: string;
};

export async function submitLandingRepo(
  _prev: LandingFormState,
  formData: FormData,
): Promise<LandingFormState> {
  const url = formData.get("url");
  if (typeof url !== "string" || !url.trim()) {
    return { error: "Please enter a GitHub repository URL" };
  }

  // 1. Validate repository URL syntax first
  let repository;
  try {
    repository = parseRepositoryUrl(url);
  } catch (err) {
    if (err instanceof PipelineError) {
      return { error: err.message };
    }
    return { error: "Invalid repository URL (expected github.com/owner/name)" };
  }

  // 2. Check user authentication
  const { userId, orgId } = await auth();

  // Signed-in user without active org yet: resolve org first, then return to dashboard with repo prefilled
  if (userId && !orgId) {
    const nextUrl = `/dashboard?repo=${encodeURIComponent(url.trim())}`;
    redirect(`/start?next=${encodeURIComponent(nextUrl)}`);
  }

  // Unauthenticated visitor: run in ephemeral in-memory guest mode (no DB writes)
  if (!userId) {
    const session = await getOrCreateGuestSession();
    const guest = createOrReuseGuestAnalysis(session, repository);
    if (!guest.ok) {
      return {
        error: `Guest preview is limited to ${MAX_GUEST_ANALYSES} repositories. Sign in or sign up to explore unlimited repositories and save your history.`,
        limitReached: true,
        pendingUrl: url.trim(),
      };
    }

    if (guest.created) {
      after(async () => {
        try {
          await startGuestAnalysis(guest.analysis);
        } catch (err) {
          console.error(`Guest analysis ${guest.analysis.id} failed:`, err);
        }
      });
    }

    redirect(`/explore/${guest.analysis.id}`);
  }

  // Authenticated user with active organization: submit directly into database pipeline
  const admin = createAdminSupabase();
  let analysisId: string;
  try {
    const submission = await submitRepository(admin, orgId!, url.trim());
    analysisId = submission.analysisId;
    if (submission.created) {
      const claimed = await claimAnalysis(admin, analysisId);
      after(async () => {
        try {
          await continueRun(admin, claimed);
        } catch (err) {
          console.error("Pipeline run error:", err);
        }
      });
    }
  } catch (error) {
    if (error instanceof PipelineError) {
      return { error: error.message };
    }
    return { error: error instanceof Error ? error.message : "Failed to analyze repository" };
  }

  redirect(`/analyses/${analysisId}`);
}
