import { runMigrationsForTenant } from "@/lib/migrations/runner";
import { listTenants } from "@/lib/sheets/tenant-resolver";

try {
  process.loadEnvFile?.();
} catch {
  // .env optional when vars are already injected
}

async function main() {
  const tenants = await listTenants(true);
  console.log(`Checking migrations for ${tenants.length} tenant(s)...`);

  for (const t of tenants) {
    if (t.status !== "active") continue;
    const res = await runMigrationsForTenant(t);
    console.log(
      `[${res.slug}] schema=${res.currentVersion} applied=${res.applied.length > 0 ? res.applied.join(",") : "none"}`,
    );
  }
}

main().catch((err) => {
  console.error("Migration runner failed:", err);
  process.exit(1);
});
