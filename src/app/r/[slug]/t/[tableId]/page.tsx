import { CustomerOrderApp } from "@/components/customer/CustomerOrderApp";
import type { BootstrapPayload } from "@/components/customer/types";
import { isWithinAvailabilityWindow } from "@/lib/domain/pricing";
import { verifyTableQr } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export const dynamic = "force-dynamic";

export default async function CustomerTablePage(props: {
  params: Promise<{ slug: string; tableId: string }>;
  searchParams: Promise<{ sig?: string; locale?: string }>;
}) {
  const { slug, tableId } = await props.params;
  const search = await props.searchParams;
  const sig = (search.sig ?? "").trim();

  let initialData: BootstrapPayload | null = null;
  let initialError = "";

  const tenant = await resolveTenant(slug);
  if (!tenant) {
    initialError = "Restaurant not found.";
  } else if (tenant.status !== "active") {
    initialError = "Ordering is temporarily unavailable for this venue.";
  } else {
    const snapshot = await getVenueSnapshot(slug);
    if (!snapshot) {
      initialError = "Venue configuration unavailable.";
    } else {
      const table = snapshot.tables.find((t) => t.tableId === tableId);
      if (!table || !table.active) {
        initialError = "This table or room QR is currently inactive.";
      } else if (
        !verifyTableQr(snapshot.config.qrSecret, tenant.slug, table.tableId, table.qrVersion, sig)
      ) {
        initialError = "Invalid or rotated QR code. Please scan the card on your table again.";
      } else if (table.type === "room" && !snapshot.config.roomServiceEnabled) {
        initialError = "In-room ordering is currently paused.";
      } else {
        const locale = search.locale?.trim() || snapshot.config.defaultLocale;
        initialData = {
          venue: {
            slug: tenant.slug,
            name: snapshot.config.restaurantName,
            tagline: snapshot.config.tagline,
            logoUrl: snapshot.config.logoUrl,
            brandColor: snapshot.config.brandColor,
            currencySymbol: snapshot.config.currencySymbol,
            currencyCode: snapshot.config.currencyCode,
            taxPercent: snapshot.config.taxPercent,
            serviceChargePercent: snapshot.config.serviceChargePercent,
            isOpen: snapshot.config.isOpen,
            waiterCooldownSec: snapshot.config.waiterCooldownSec,
            paymentMode: snapshot.config.paymentMode,
            payBeforeKitchen: snapshot.config.payBeforeKitchen,
            paymentProvider: snapshot.config.paymentProvider,
            paymentKeyId: snapshot.config.paymentKeyId,
            upiVpa: snapshot.config.upiVpa,
            upiQrUrl: snapshot.config.upiQrUrl ?? "",
            groupTableView: false,
            defaultLocale: snapshot.config.defaultLocale,
            supportedLocales: snapshot.config.supportedLocales,
            activeLocale: locale,
          },
          table: {
            tableId: table.tableId,
            label: table.label,
            zone: table.zone,
            type: table.type,
          },
          menu: snapshot.menu.map((item) => {
            const tr = item.translations[locale];
            const windowActive = isWithinAvailabilityWindow(
              item.availabilityWindow,
              snapshot.config.timezone,
            );
            return {
              itemId: item.itemId,
              category: tr?.category || item.category,
              name: tr?.name || item.name,
              description: tr?.description || item.description,
              price: item.price,
              dietType: item.dietType,
              imageUrl: item.imageUrl,
              available: item.available && windowActive,
              unavailableReason: !item.available
                ? "Sold out"
                : !windowActive
                  ? `Available ${item.availabilityWindow}`
                  : "",
              prepTimeMins: item.prepTimeMins,
              sortOrder: item.sortOrder,
              modifiers: item.modifiers,
            };
          }),
          couponsCount: snapshot.coupons.filter((c) => c.active).length,
        };
      }
    }
  }

  return (
    <CustomerOrderApp
      slug={slug}
      tableId={tableId}
      sig={sig}
      initialData={initialData}
      initialError={initialError}
    />
  );
}
