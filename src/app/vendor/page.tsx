import { cookies } from "next/headers";
import { VendorConsoleApp } from "@/components/vendor/VendorConsoleApp";
import { VENDOR_COOKIE, verifyAccessToken } from "@/lib/security/auth";

export const dynamic = "force-dynamic";

export default async function VendorPage() {
  const jar = await cookies();
  const session = verifyAccessToken(jar.get(VENDOR_COOKIE)?.value);
  const authed = Boolean(session && session.sub === "vendor");
  return <VendorConsoleApp initiallyAuthenticated={authed} />;
}
