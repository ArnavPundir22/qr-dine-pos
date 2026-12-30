import { KitchenDisplayApp } from "@/components/staff/KitchenDisplayApp";
import { getStaffSessionFromCookies, isRoleAuthorized } from "@/lib/security/auth";

export const dynamic = "force-dynamic";

export default async function KitchenPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;
  const session = await getStaffSessionFromCookies(slug);
  const authed = isRoleAuthorized(session, slug, ["kitchen", "staff", "admin"]);
  return <KitchenDisplayApp slug={slug} initiallyAuthenticated={authed} />;
}
