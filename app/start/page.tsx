import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { safeRedirectPath } from "@/lib/auth-redirect";
import { Activate } from "./activate";

export default async function StartPage({
  searchParams,
}: {
  searchParams?: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const nextUrl = safeRedirectPath(params?.next) ?? "/dashboard";

  const { orgId } = await auth();
  if (orgId) redirect(nextUrl);

  return (
    <div className="flex flex-1 items-center justify-center">
      <Activate nextUrl={nextUrl} />
    </div>
  );
}
