"use server";

import { createHash } from "node:crypto";
import type { ExplainResult, FileAtHead, HeadResult } from "@/app/(workspace)/analyses/[id]/actions";
import { tracingStatus } from "@/lib/ai/client";
import { classifyFile, explainFile, explainFolder, type Cache } from "@/lib/ai/tasks";
import { buildGuestFileInput, buildGuestFolderInput } from "@/lib/guest/context";
import {
  consumeGuestExplanationQuota,
  getGuestAnalysis,
  guestExplanationQuota,
  MAX_GUEST_EXPLANATIONS,
  readGuestSession,
  type GuestAnalysis,
} from "@/lib/guest/store";
import { fetchFileAt, resolveHeadCommit } from "@/lib/pipeline/github";
import type { ModelRole } from "@/lib/roles";

export type GuestExplainResult =
  | (Extract<ExplainResult, { ok: true }> & { remainingExplanations: number })
  | { ok: false; error: string; limitReached?: boolean; expired?: boolean; remainingExplanations?: number };

export async function guestExplainFileAction(
  guestAnalysisId: string,
  path: string,
): Promise<GuestExplainResult> {
  try {
    const session = await readGuestSession();
    if (!session) {
      return {
        ok: false,
        error: "Session timed out.",
        expired: true,
        remainingExplanations: 0,
      };
    }

    const analysis = getGuestAnalysis(guestAnalysisId, session.id);
    if (!analysis || analysis.status !== "complete" || !analysis.result || !analysis.commitSha) {
      return { ok: false, error: "Session timed out.", expired: true };
    }

    const targetKey = `file:${path}`;
    const quota = guestExplanationQuota(session, analysis.id, targetKey);
    if (!quota.allowed) {
      return {
        ok: false,
        error: `You've used all ${MAX_GUEST_EXPLANATIONS} free guest explanations. Sign in or sign up for full access.`,
        limitReached: true,
        remainingExplanations: 0,
      };
    }

    const loaded = buildGuestFileInput(analysis.result, analysis.modelRoles, path);
    if (!loaded) return { ok: false, error: `${path} isn't a file in this analysis` };

    const cache = memoryCacheFor(analysis);
    const source = sourceAtAnalysedCommit(analysis, path, loaded.file.hash);

    let labelled: { role: ModelRole | null } | null = null;
    let labelError: string | null = null;
    const input = loaded.input;
    if (input.role === null) {
      try {
        const { role } = await classifyFile(loaded.classify, { cache, source });
        labelled = { role };
        if (role !== null) {
          analysis.modelRoles[path] = role;
          input.role = role;
        }
      } catch (error) {
        labelError = messageOf(error);
      }
    }

    const answer = await explainFile(input, { cache, source });
    const remainingExplanations = consumeGuestExplanationQuota(session, analysis.id, targetKey);
    return {
      ok: true,
      ...answer,
      tracing: tracingStatus(),
      labelled,
      labelError,
      remainingExplanations,
    };
  } catch (error) {
    console.error(`Guest explaining ${path} failed:`, error);
    return { ok: false, error: messageOf(error) };
  }
}

export async function guestExplainFolderAction(
  guestAnalysisId: string,
  dir: string,
): Promise<GuestExplainResult> {
  try {
    const session = await readGuestSession();
    if (!session) {
      return {
        ok: false,
        error: "Session timed out.",
        expired: true,
        remainingExplanations: 0,
      };
    }

    const analysis = getGuestAnalysis(guestAnalysisId, session.id);
    if (!analysis || analysis.status !== "complete" || !analysis.result || !analysis.commitSha) {
      return { ok: false, error: "Session timed out.", expired: true };
    }

    const targetKey = `group:${dir}`;
    const quota = guestExplanationQuota(session, analysis.id, targetKey);
    if (!quota.allowed) {
      return {
        ok: false,
        error: `You've used all ${MAX_GUEST_EXPLANATIONS} free guest explanations. Sign in or sign up for full access.`,
        limitReached: true,
        remainingExplanations: 0,
      };
    }

    const input = buildGuestFolderInput(analysis.result, dir);
    if (!input) return { ok: false, error: `${dir} isn't a folder on this map` };

    const answer = await explainFolder(input, { cache: memoryCacheFor(analysis) });
    const remainingExplanations = consumeGuestExplanationQuota(session, analysis.id, targetKey);
    return {
      ok: true,
      ...answer,
      tracing: tracingStatus(),
      labelled: null,
      labelError: null,
      remainingExplanations,
    };
  } catch (error) {
    console.error(`Guest explaining folder ${dir} failed:`, error);
    return { ok: false, error: messageOf(error) };
  }
}

export async function guestRepositoryHeadAction(guestAnalysisId: string): Promise<HeadResult> {
  try {
    const session = await readGuestSession();
    if (!session) return { ok: false, error: "Guest session expired" };
    const analysis = getGuestAnalysis(guestAnalysisId, session.id);
    if (!analysis || analysis.status !== "complete" || !analysis.commitSha) {
      return { ok: false, error: "Guest analysis not found" };
    }
    return {
      ok: true,
      head: await resolveHeadCommit(analysis.repository),
      analysed: analysis.commitSha,
    };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

export async function guestFileAtHeadAction(
  guestAnalysisId: string,
  path: string,
  head: string,
): Promise<FileAtHead> {
  try {
    if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, error: "That isn't a commit" };
    const session = await readGuestSession();
    if (!session) return { ok: false, error: "Guest session expired" };
    const analysis = getGuestAnalysis(guestAnalysisId, session.id);
    if (!analysis || analysis.status !== "complete" || !analysis.result) {
      return { ok: false, error: "Guest analysis not found" };
    }
    const file = analysis.result.files.find((f) => f.path === path);
    if (!file) return { ok: false, error: `${path} isn't a parsed file in this analysis` };
    const bytes = await fetchFileAt(analysis.repository, head, path);
    if (bytes === null) return { ok: true, state: "deleted" };
    return { ok: true, state: sha256(bytes) === file.hash ? "unchanged" : "changed" };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

function memoryCacheFor(analysis: GuestAnalysis): Cache {
  return {
    async read(key) {
      return analysis.aiCache.get(key)?.body ?? null;
    },
    async write(entry) {
      if (!analysis.aiCache.has(entry.key)) {
        analysis.aiCache.set(entry.key, entry);
      }
    },
  };
}

function sourceAtAnalysedCommit(
  analysis: GuestAnalysis,
  path: string,
  hash: string,
): () => Promise<string> {
  let pending: Promise<string> | null = null;
  const commitSha = analysis.commitSha!;
  return () => {
    pending ??= (async () => {
      const bytes = await fetchFileAt(analysis.repository, commitSha, path);
      if (bytes === null) {
        throw new Error(`GitHub has no ${path} at ${commitSha.slice(0, 7)}, the commit that was analysed`);
      }
      if (sha256(bytes) !== hash) {
        throw new Error(`GitHub's copy of ${path} at ${commitSha.slice(0, 7)} isn't what was parsed`);
      }
      return bytes.toString("utf8");
    })();
    return pending;
  };
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
