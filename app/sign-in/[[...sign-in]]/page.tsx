import { SignIn } from "@clerk/nextjs";
import { authUrlWithRedirect, safeRedirectPath } from "@/lib/auth-redirect";

export default async function SignInPage({
  searchParams,
}: {
  searchParams?: Promise<{ redirect_url?: string }>;
}) {
  const params = await searchParams;
  const redirectUrl = safeRedirectPath(params?.redirect_url) ?? "/dashboard";
  const signUpUrl = authUrlWithRedirect("sign-up", safeRedirectPath(params?.redirect_url));

  return (
    <div className="flex flex-1 items-center justify-center">
      <SignIn fallbackRedirectUrl={redirectUrl} signUpUrl={signUpUrl} />
    </div>
  );
}
