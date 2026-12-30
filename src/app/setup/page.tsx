import { SetupWizardApp } from "@/components/SetupWizardApp";
import { isGoogleSheetsConfigured } from "@/lib/sheets/pool";
import { listTenants } from "@/lib/sheets/tenant-resolver";
import { isDemoTenant } from "@/lib/sheets/venue-service";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const all = await listTenants(true);
  const realTenants = all.filter((t) => !isDemoTenant(t));
  return (
    <SetupWizardApp
      firstRunAvailable={realTenants.length === 0}
      sheetsConfigured={isGoogleSheetsConfigured()}
    />
  );
}
