import type { SupabaseClient } from "@supabase/supabase-js";
import { SCHEMA_VERSION } from "@/lib/parser/types";
import { claimAnalysis, continueRun } from "@/lib/pipeline/run";
import { storeResult, storedCoverage } from "@/lib/pipeline/store";
import { submitRepository } from "@/lib/pipeline/submit";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import { getSessionGuestAnalyses, type GuestAnalysis } from "./store";

type Db = SupabaseClient<Database>;

const IN_PROGRESS_WAIT_MS = 5000;
const CHUNK = 500;

export async function migrateGuestSessionToOrg(
  sessionId: string,
  organizationId: string,
  targetGuestId?: string,
): Promise<{ targetAnalysisId: string | null; migratedCount: number }> {
  const analyses = getSessionGuestAnalyses(sessionId);
  if (analyses.length === 0) {
    return { targetAnalysisId: null, migratedCount: 0 };
  }

  const admin = createAdminSupabase();
  let targetAnalysisId: string | null = null;
  let migratedCount = 0;

  for (const guest of analyses) {
    const already = guest.migratedTo.get(organizationId);
    if (already) {
      if (guest.id === targetGuestId) targetAnalysisId = already;
      continue;
    }

    if ((guest.status === "running" || guest.status === "queued") && guest.runPromise) {
      await Promise.race([
        guest.runPromise,
        new Promise<void>((resolve) => setTimeout(resolve, IN_PROGRESS_WAIT_MS)),
      ]);
    }

    if (guest.status === "complete" && guest.result && guest.commitSha) {
      const realId = await persistCompletedGuestAnalysis(admin, organizationId, guest);
      guest.migratedTo.set(organizationId, realId);
      migratedCount++;
      if (guest.id === targetGuestId) targetAnalysisId = realId;
      continue;
    }

    // If the target analysis is still running after the brief wait, hand it off
    // to the standard DB pipeline so the user returns to a live progress page.
    if (guest.id === targetGuestId && (guest.status === "running" || guest.status === "queued")) {
      const repoUrl = `https://github.com/${guest.repository.owner}/${guest.repository.name}`;
      const submission = await submitRepository(admin, organizationId, repoUrl);
      if (submission.created) {
        const claimed = await claimAnalysis(admin, submission.analysisId);
        continueRun(admin, claimed).catch((err) => console.error("Migrated pipeline run error:", err));
      }
      guest.migratedTo.set(organizationId, submission.analysisId);
      targetAnalysisId = submission.analysisId;
      migratedCount++;
    }
  }

  return { targetAnalysisId, migratedCount };
}

async function persistCompletedGuestAnalysis(
  admin: Db,
  organizationId: string,
  guest: GuestAnalysis,
): Promise<string> {
  if (!guest.result || !guest.commitSha) {
    throw new Error("Guest analysis is incomplete");
  }

  const repoUrl = `https://github.com/${guest.repository.owner}/${guest.repository.name}`;
  const submission = await submitRepository(admin, organizationId, repoUrl);
  const analysisId = submission.analysisId;

  let shouldWriteResult = submission.created;
  if (!shouldWriteResult) {
    const { data: existing, error } = await admin
      .from("analyses")
      .select("status, commit_sha, schema_version")
      .eq("id", analysisId)
      .single();
    if (error) throw new Error(`Reading existing analysis failed: ${error.message}`);
    if (
      existing.status !== "running" &&
      (existing.status !== "complete" ||
        existing.commit_sha !== guest.commitSha ||
        existing.schema_version !== SCHEMA_VERSION)
    ) {
      shouldWriteResult = true;
    }
  }

  if (shouldWriteResult) {
    await storeResult(admin, { id: analysisId, organizationId }, guest.result);

    const { error: updateError } = await admin
      .from("analyses")
      .update({
        status: "complete",
        stage: "store",
        stage_message: guest.stageMessage ?? `Mapped ${guest.result.files.length} files`,
        commit_sha: guest.commitSha,
        started_at: guest.startedAt ?? guest.createdAt,
        finished_at: guest.finishedAt ?? new Date().toISOString(),
        error: null,
        coverage: storedCoverage(guest.result.coverage),
        detected_projects: guest.result.projects,
        schema_version: SCHEMA_VERSION,
      })
      .eq("id", analysisId);
    if (updateError) throw new Error(`Updating migrated analysis failed: ${updateError.message}`);
  }

  await persistModelRoles(admin, organizationId, analysisId, guest);
  await persistAiCache(admin, organizationId, guest);

  return analysisId;
}

async function persistModelRoles(
  admin: Db,
  organizationId: string,
  analysisId: string,
  guest: GuestAnalysis,
): Promise<void> {
  const entries = Object.entries(guest.modelRoles);
  if (entries.length === 0) return;

  const paths = entries.map(([path]) => path);
  const { data: files, error } = await admin
    .from("files")
    .select("id, path")
    .eq("analysis_id", analysisId)
    .in("path", paths);
  if (error) throw new Error(`Reading files for model roles failed: ${error.message}`);

  const idByPath = new Map((files ?? []).map((f) => [f.path, f.id]));
  const rows = entries.flatMap(([path, role]) => {
    const fileId = idByPath.get(path);
    return fileId ? [{ organization_id: organizationId, file_id: fileId, role, source: "model" }] : [];
  });

  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error: upsertError } = await admin
      .from("file_roles")
      .upsert(rows.slice(i, i + CHUNK), { onConflict: "file_id", ignoreDuplicates: true });
    if (upsertError) throw new Error(`Migrating model roles failed: ${upsertError.message}`);
  }
}

async function persistAiCache(admin: Db, organizationId: string, guest: GuestAnalysis): Promise<void> {
  if (guest.aiCache.size === 0) return;

  const rows = [...guest.aiCache.values()].map((entry) => ({
    organization_id: organizationId,
    key: entry.key,
    task: entry.task,
    model: entry.model,
    body: entry.body,
  }));

  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await admin
      .from("ai_cache")
      .upsert(rows.slice(i, i + CHUNK), { onConflict: "organization_id,key", ignoreDuplicates: true });
    if (error) throw new Error(`Migrating AI cache failed: ${error.message}`);
  }
}
