import { AdminStudioApp } from "@/components/admin/AdminStudioApp";
import { getStaffSessionFromCookies, isRoleAuthorized } from "@/lib/security/auth";

export const dynamic = "force-dynamic";

export default async function AdminPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;
  const session = await getStaffSessionFromCookies(slug);
  const authed = isRoleAuthorized(session, slug, ["admin"]);
  return <AdminStudioApp slug={slug} initiallyAuthenticated={authed} />;
}
