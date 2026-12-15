import { NextResponse } from "next/server";
import { getGuestAnalysis, readGuestSession } from "@/lib/guest/store";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await readGuestSession();
  if (!session) {
    return NextResponse.json({ error: "Guest session expired" }, { status: 404 });
  }

  const analysis = getGuestAnalysis(id, session.id);
  if (!analysis) {
    return NextResponse.json({ error: "Guest preview not found or expired" }, { status: 404 });
  }

  return NextResponse.json({
    status: analysis.status,
    stage: analysis.stage,
    message: analysis.status === "failed" ? analysis.error : analysis.stageMessage,
    commitSha: analysis.commitSha,
  });
}
