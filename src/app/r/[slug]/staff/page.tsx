import { StaffDashboardApp } from "@/components/staff/StaffDashboardApp";
import { getStaffSessionFromCookies, isRoleAuthorized } from "@/lib/security/auth";

export const dynamic = "force-dynamic";

export default async function StaffPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;
  const session = await getStaffSessionFromCookies(slug);
  const authed = isRoleAuthorized(session, slug, ["staff", "admin"]);
  return <StaffDashboardApp slug={slug} initiallyAuthenticated={authed} />;
}
