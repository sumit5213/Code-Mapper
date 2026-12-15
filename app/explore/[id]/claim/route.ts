import { auth } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { authUrlWithRedirect } from "@/lib/auth-redirect";
import { migrateGuestSessionToOrg } from "@/lib/guest/migrate";
import { GUEST_RETURN_COOKIE, readGuestSession } from "@/lib/guest/store";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { userId, orgId } = await auth();
  const currentPath = `${req.nextUrl.pathname}${req.nextUrl.search}`;

  if (!userId) {
    return NextResponse.redirect(new URL(authUrlWithRedirect("sign-in", currentPath), req.url));
  }

  if (!orgId) {
    return NextResponse.redirect(new URL(`/start?next=${encodeURIComponent(currentPath)}`, req.url));
  }

  const session = await readGuestSession();
  if (!session) {
    const res = NextResponse.redirect(new URL("/dashboard", req.url));
    res.cookies.delete(GUEST_RETURN_COOKIE);
    return res;
  }

  const { targetAnalysisId } = await migrateGuestSessionToOrg(session.id, orgId, id);
  if (!targetAnalysisId) {
    const res = NextResponse.redirect(new URL("/dashboard", req.url));
    res.cookies.delete(GUEST_RETURN_COOKIE);
    return res;
  }

  const nextParams = new URLSearchParams();
  const select = req.nextUrl.searchParams.get("select");
  const tab = req.nextUrl.searchParams.get("tab");
  const autoExplain = req.nextUrl.searchParams.get("autoExplain");
  if (select) nextParams.set("select", select);
  if (tab === "structure" || tab === "explanation") nextParams.set("tab", tab);
  if (autoExplain === "1") nextParams.set("autoExplain", "1");

  const query = nextParams.toString();
  const destination = `/analyses/${targetAnalysisId}${query ? `?${query}` : ""}`;
  const res = NextResponse.redirect(new URL(destination, req.url));
  res.cookies.delete(GUEST_RETURN_COOKIE);
  return res;
}
