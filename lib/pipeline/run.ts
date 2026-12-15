import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSelection, selectFiles, type ParseResult } from "../parser/index.ts";
import { SCHEMA_VERSION } from "../parser/types.ts";
import type { Database, Enums } from "../supabase/database.types.ts";
import { downloadArchive, resolveHeadCommit, type Repository } from "./github.ts";
import { STALE_AFTER_MS } from "./stages.ts";
import { storeResult, storedCoverage } from "./store.ts";

type Db = SupabaseClient<Database>;
type Stage = Enums<"analysis_stage">;

export class AlreadyRunningError extends Error {
  override name = "AlreadyRunningError";
}

export class SupersededError extends Error {
  override name = "SupersededError";
}

/**
 * claimedStartedAt is this run's own claim on the row. Every later write is
 * scoped to it, so a stale run that was taken over can't change the row the
 * newer run now owns.
 */
export type ClaimedRun = { analysisId: string; organizationId: string; repository: Repository; claimedStartedAt: string };

export type ParsePipelineCallbacks = {
  onStage: (stage: "fetch" | "select" | "parse", message: string) => Promise<void> | void;
  onResolvedCommit: (sha: string, message: string) => Promise<void> | void;
};

// Shared fetch, archive extraction, file selection, and AST parsing step.
// Used by both the database-backed workspace pipeline and the in-memory guest pipeline.
export async function executeParsePipeline(
  repository: Repository,
  callbacks: ParsePipelineCallbacks,
): Promise<{ sha: string; result: ParseResult }> {
  let workdir: string | null = null;
  try {
    workdir = await mkdtemp(path.join(tmpdir(), "codemapper-"));
    await callbacks.onStage("fetch", `Resolving the latest commit of ${repository.owner}/${repository.name}`);
    const sha = await resolveHeadCommit(repository);
    await callbacks.onResolvedCommit(sha, `Downloading ${repository.owner}/${repository.name} at ${sha.slice(0, 7)}`);
    await downloadArchive(repository, sha, workdir);

    await callbacks.onStage("select", "Walking the repository for TypeScript and JavaScript files");
    const selection = selectFiles(workdir);

    const { candidates, skipped } = selection.walk;
    await callbacks.onStage(
      "parse",
      `Parsing ${formatCount(candidates.length, "file")}${skipped.length ? `, ${skipped.length} skipped` : ""}`,
    );
    const result = parseSelection(selection);
    return { sha, result };
  } finally {
    if (workdir) await rm(workdir, { recursive: true, force: true });
  }
}

export async function runAnalysis(db: Db, analysisId: string): Promise<void> {
  await continueRun(db, await claimAnalysis(db, analysisId));
}

// Everything after the claim. Any failure, in any stage, ends with the row
// marked failed with its reason, in the stage it happened in.
export async function continueRun(db: Db, claimed: ClaimedRun): Promise<void> {
  const { analysisId, organizationId, repository } = claimed;
  try {
    const { sha, result } = await executeParsePipeline(repository, {
      onStage: (stage, message) => enter(db, claimed, stage, message),
      onResolvedCommit: (resolvedSha, message) =>
        update(db, claimed, {
          commit_sha: resolvedSha,
          stage_message: message,
        }),
    });

    await enter(
      db,
      claimed,
      "store",
      `Storing ${formatCount(result.coverage.files.found, "file")}, ${formatCount(result.edges.length, "edge")} and ${formatCount(result.routes.length, "route")}`,
    );
    await storeResult(db, { id: analysisId, organizationId }, result);

    await update(db, claimed, {
      status: "complete",
      commit_sha: sha,
      finished_at: new Date().toISOString(),
      coverage: storedCoverage(result.coverage),
      detected_projects: result.projects,
      schema_version: SCHEMA_VERSION,
      stage_message: `Mapped ${formatCount(result.files.length, "file")} and ${formatCount(result.edges.length, "edge")}`,
    });
  } catch (error) {
    // A newer run owns the row now; its outcome is the one to record.
    if (error instanceof SupersededError) throw error;
    // The stage stays where it was, so the row says where the run stopped.
    const message = error instanceof Error ? error.message : String(error);
    const failed = await db
      .from("analyses")
      .update({ status: "failed", error: message, finished_at: new Date().toISOString() })
      .eq("id", analysisId)
      .eq("started_at", claimed.claimedStartedAt);
    if (failed.error) {
      throw new Error(`Run failed (${message}), and recording the failure failed too: ${failed.error.message}`, { cause: error });
    }
    throw error;
  }
}

// Moves the row to running and clears the last run's outcome in one update, so
// two runs of the same analysis can't overlap. A stale run can be taken over.
// Separate from the rest so a request can claim before it responds, and the
// page it lands on already says the run has started.
export async function claimAnalysis(db: Db, analysisId: string): Promise<ClaimedRun> {
  const staleBefore = new Date(Date.now() - STALE_AFTER_MS).toISOString();
  const { data, error } = await db
    .from("analyses")
    .update({
      status: "running",
      stage: "fetch",
      stage_message: "Starting",
      started_at: new Date().toISOString(),
      finished_at: null,
      error: null,
      coverage: null,
      detected_projects: null,
      schema_version: null,
    })
    .eq("id", analysisId)
    .or(`status.neq.running,started_at.lt.${staleBefore}`)
    .select("organization_id, started_at, projects!inner(repo_owner, repo_name)")
    .maybeSingle();
  if (error) throw new Error(`Starting analysis ${analysisId} failed: ${error.message}`);
  if (!data) throw new AlreadyRunningError(`Analysis ${analysisId} is already running, or doesn't exist`);
  // The claim just set it, so a null here means the update didn't do what it says.
  if (!data.started_at) throw new Error(`Starting analysis ${analysisId} left it without a start time`);
  return {
    analysisId,
    organizationId: data.organization_id,
    repository: { owner: data.projects.repo_owner, name: data.projects.repo_name },
    // As the database stored it, so matching on it later compares like with like.
    claimedStartedAt: data.started_at,
  };
}

async function enter(db: Db, claimed: ClaimedRun, stage: Stage, message: string): Promise<void> {
  await update(db, claimed, { stage, stage_message: message });
}

// No row matched means a newer run has claimed the analysis, so this one stops.
async function update(db: Db, claimed: ClaimedRun, values: Database["public"]["Tables"]["analyses"]["Update"]): Promise<void> {
  const { data, error } = await db
    .from("analyses")
    .update(values)
    .eq("id", claimed.analysisId)
    .eq("started_at", claimed.claimedStartedAt)
    .select("id");
  if (error) throw new Error(`Updating analysis ${claimed.analysisId} failed: ${error.message}`);
  if (data.length === 0) throw new SupersededError(`Analysis ${claimed.analysisId} was taken over by a newer run`);
}

export function formatCount(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
}
