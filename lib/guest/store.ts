import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { Task } from "@/lib/ai/tasks";
import { env } from "@/lib/env";
import type { ParseResult } from "@/lib/parser/types";
import type { Repository } from "@/lib/pipeline/github";
import { executeParsePipeline, formatCount } from "@/lib/pipeline/run";
import type { Stage, Status } from "@/lib/pipeline/stages";
import type { ModelRole } from "@/lib/roles";

import {
  GUEST_RETURN_COOKIE,
  GUEST_SESSION_COOKIE,
  GUEST_SESSION_TTL_MS,
  MAX_GUEST_ANALYSES,
  MAX_GUEST_EXPLANATIONS,
} from "./constants";

export {
  GUEST_RETURN_COOKIE,
  GUEST_SESSION_COOKIE,
  GUEST_SESSION_TTL_MS,
  MAX_GUEST_ANALYSES,
  MAX_GUEST_EXPLANATIONS,
};
const MAX_CACHED_ANALYSES = 100;

export type GuestCacheEntry = {
  key: string;
  task: Task;
  model: string;
  body: string;
};

export type GuestAnalysis = {
  id: string;
  sessionId: string;
  repository: Repository;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  expiresAt: number;
  status: Status;
  stage: Stage | null;
  stageMessage: string | null;
  commitSha: string | null;
  error: string | null;
  result: ParseResult | null;
  modelRoles: Record<string, ModelRole>;
  aiCache: Map<string, GuestCacheEntry>;
  migratedTo: Map<string, string>;
  runPromise?: Promise<void>;
};

export type GuestSession = {
  id: string;
  createdAt: number;
  expiresAt: number;
  analysisIds: string[];
  explainedKeys: Set<string>;
};

type GuestStore = {
  sessions: Map<string, GuestSession>;
  analyses: Map<string, GuestAnalysis>;
};

const globalForGuest = globalThis as typeof globalThis & {
  __codemapperGuestStore?: GuestStore;
};

function store(): GuestStore {
  if (!globalForGuest.__codemapperGuestStore) {
    globalForGuest.__codemapperGuestStore = {
      sessions: new Map(),
      analyses: new Map(),
    };
  }
  return globalForGuest.__codemapperGuestStore;
}

function pruneExpired(now = Date.now()): void {
  const s = store();
  for (const [id, session] of s.sessions) {
    if (session.expiresAt <= now) {
      for (const analysisId of session.analysisIds) {
        s.analyses.delete(analysisId);
      }
      s.sessions.delete(id);
    }
  }
  for (const [id, analysis] of s.analyses) {
    if (analysis.expiresAt <= now) {
      s.analyses.delete(id);
    }
  }
  // Safety cap on total cached analyses in memory
  while (s.analyses.size > MAX_CACHED_ANALYSES) {
    const oldestKey = s.analyses.keys().next().value;
    if (!oldestKey) break;
    s.analyses.delete(oldestKey);
  }
}

function signSessionId(sessionId: string): string {
  const sig = createHmac("sha256", env("CLERK_SECRET_KEY")).update(sessionId).digest("base64url");
  return `${sessionId}.${sig}`;
}

function verifySessionToken(token: string | undefined): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const sessionId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!sessionId || !sig) return null;
  const expected = createHmac("sha256", env("CLERK_SECRET_KEY")).update(sessionId).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return sessionId;
}

export async function readGuestSession(): Promise<GuestSession | null> {
  pruneExpired();
  const jar = await cookies();
  const sessionId = verifySessionToken(jar.get(GUEST_SESSION_COOKIE)?.value);
  if (!sessionId) return null;
  const session = store().sessions.get(sessionId);
  if (!session || session.expiresAt <= Date.now()) return null;
  return session;
}

export async function getOrCreateGuestSession(): Promise<GuestSession> {
  const existing = await readGuestSession();
  if (existing) return existing;

  const now = Date.now();
  const session: GuestSession = {
    id: randomUUID(),
    createdAt: now,
    expiresAt: now + GUEST_SESSION_TTL_MS,
    analysisIds: [],
    explainedKeys: new Set(),
  };
  store().sessions.set(session.id, session);

  const jar = await cookies();
  jar.set(GUEST_SESSION_COOKIE, signSessionId(session.id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(GUEST_SESSION_TTL_MS / 1000),
  });
  return session;
}

export function getGuestAnalysis(analysisId: string, sessionId: string): GuestAnalysis | null {
  pruneExpired();
  const analysis = store().analyses.get(analysisId);
  if (!analysis || analysis.sessionId !== sessionId || analysis.expiresAt <= Date.now()) {
    return null;
  }
  return analysis;
}

export function getSessionGuestAnalyses(sessionId: string): GuestAnalysis[] {
  pruneExpired();
  const session = store().sessions.get(sessionId);
  if (!session) return [];
  const list: GuestAnalysis[] = [];
  for (const id of session.analysisIds) {
    const analysis = store().analyses.get(id);
    if (analysis && analysis.expiresAt > Date.now()) {
      list.push(analysis);
    }
  }
  return list;
}

export function createOrReuseGuestAnalysis(
  session: GuestSession,
  repository: Repository,
): { ok: true; analysis: GuestAnalysis; created: boolean } | { ok: false; reason: "limit_reached" } {
  pruneExpired();
  const analyses = getSessionGuestAnalyses(session.id);

  // Reuse an existing non-failed analysis for the same repository in this session
  const existing = analyses.find(
    (a) =>
      a.repository.owner === repository.owner &&
      a.repository.name === repository.name &&
      a.status !== "failed",
  );
  if (existing) {
    return { ok: true, analysis: existing, created: false };
  }

  const activeCount = analyses.filter((a) => a.status !== "failed").length;
  if (activeCount >= MAX_GUEST_ANALYSES) {
    return { ok: false, reason: "limit_reached" };
  }

  const nowIso = new Date().toISOString();
  const analysis: GuestAnalysis = {
    id: randomUUID(),
    sessionId: session.id,
    repository,
    createdAt: nowIso,
    startedAt: nowIso,
    finishedAt: null,
    expiresAt: session.expiresAt,
    status: "running",
    stage: "fetch",
    stageMessage: "Starting",
    commitSha: null,
    error: null,
    result: null,
    modelRoles: {},
    aiCache: new Map(),
    migratedTo: new Map(),
  };

  store().analyses.set(analysis.id, analysis);
  session.analysisIds.push(analysis.id);
  return { ok: true, analysis, created: true };
}

export function startGuestAnalysis(analysis: GuestAnalysis): Promise<void> {
  if (analysis.runPromise) return analysis.runPromise;
  const promise = (async () => {
    try {
      const { sha, result } = await executeParsePipeline(analysis.repository, {
        onStage: (stage, message) => {
          analysis.stage = stage;
          analysis.stageMessage = message;
        },
        onResolvedCommit: (resolvedSha, message) => {
          analysis.commitSha = resolvedSha;
          analysis.stageMessage = message;
        },
      });

      analysis.stage = "store";
      analysis.stageMessage = `Preparing ${formatCount(result.files.length, "file")} and ${formatCount(result.edges.length, "edge")}`;
      analysis.commitSha = sha;
      analysis.result = result;
      analysis.status = "complete";
      analysis.finishedAt = new Date().toISOString();
      analysis.stageMessage = `Mapped ${formatCount(result.files.length, "file")} and ${formatCount(result.edges.length, "edge")}`;
    } catch (error) {
      analysis.status = "failed";
      analysis.error = error instanceof Error ? error.message : String(error);
      analysis.finishedAt = new Date().toISOString();
    }
  })();

  analysis.runPromise = promise;
  return promise;
}

export function guestExplanationQuota(session: GuestSession, analysisId: string, targetKey: string): {
  allowed: boolean;
  alreadyCounted: boolean;
  remaining: number;
} {
  const key = `${analysisId}:${targetKey}`;
  const alreadyCounted = session.explainedKeys.has(key);
  const remaining = Math.max(0, MAX_GUEST_EXPLANATIONS - session.explainedKeys.size);
  if (alreadyCounted) {
    return { allowed: true, alreadyCounted: true, remaining };
  }
  return {
    allowed: session.explainedKeys.size < MAX_GUEST_EXPLANATIONS,
    alreadyCounted: false,
    remaining,
  };
}

export function consumeGuestExplanationQuota(session: GuestSession, analysisId: string, targetKey: string): number {
  session.explainedKeys.add(`${analysisId}:${targetKey}`);
  return Math.max(0, MAX_GUEST_EXPLANATIONS - session.explainedKeys.size);
}

export function remainingGuestExplanations(session: GuestSession): number {
  return Math.max(0, MAX_GUEST_EXPLANATIONS - session.explainedKeys.size);
}
