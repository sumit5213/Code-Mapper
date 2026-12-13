import { SignUp } from "@clerk/nextjs";
import { authUrlWithRedirect, safeRedirectPath } from "@/lib/auth-redirect";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams?: Promise<{ redirect_url?: string }>;
}) {
  const params = await searchParams;
  const redirectUrl = safeRedirectPath(params?.redirect_url) ?? "/dashboard";
  const signInUrl = authUrlWithRedirect("sign-in", safeRedirectPath(params?.redirect_url));

  return (
    <div className="flex flex-1 items-center justify-center">
      <SignUp fallbackRedirectUrl={redirectUrl} signInUrl={signInUrl} />
    </div>
  );
}
