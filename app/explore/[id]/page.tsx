import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { GuestAnalysisProgress } from "@/components/guest/guest-progress";
import { GuestWorkspace } from "@/components/guest/guest-workspace";
import { MAX_GUEST_EXPLANATIONS } from "@/lib/guest/constants";
import {
  getGuestAnalysis,
  readGuestSession,
  remainingGuestExplanations,
} from "@/lib/guest/store";
import { parseTheme, THEME_COOKIE } from "@/lib/theme";

export default async function GuestExplorePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { userId } = await auth();

  // If the visitor is already signed in, claim/persist this guest analysis
  // into their workspace database and return to the workspace view.
  if (userId) {
    redirect(`/explore/${id}/claim`);
  }

  const session = await readGuestSession();
  const analysis = session ? getGuestAnalysis(id, session.id) : null;

  if (!session || !analysis) {
    redirect("/");
  }

  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  if (analysis.status === "complete" && analysis.result && analysis.commitSha) {
    const result = analysis.result;
    return (
      <GuestWorkspace
        analysisId={analysis.id}
        expiresAt={analysis.expiresAt}
        repository={{
          owner: analysis.repository.owner,
          name: analysis.repository.name,
          projects: result.projects,
          skipped: result.coverage.files.skipped,
          unresolved: result.coverage.imports.total.unresolved,
        }}
        commitSha={analysis.commitSha}
        files={result.files}
        edges={result.edges}
        routes={result.routes}
        routeCoverage={result.coverage.routes}
        modelRoles={analysis.modelRoles}
        initialRemainingExplanations={remainingGuestExplanations(session)}
        maxExplanations={MAX_GUEST_EXPLANATIONS}
        initialTheme={theme}
      />
    );
  }

  return (
    <GuestAnalysisProgress
      analysisId={analysis.id}
      expiresAt={analysis.expiresAt}
      repository={analysis.repository}
      initialCommitSha={analysis.commitSha}
      initial={{
        status: analysis.status,
        stage: analysis.stage,
        message: analysis.status === "failed" ? analysis.error : analysis.stageMessage,
      }}
      initialTheme={theme}
    />
  );
}
