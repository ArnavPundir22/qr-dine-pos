import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { computeMinModifierDeltaMinor, toMinor } from "@/lib/domain/pricing";
import { DietTypeEnum } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { saveVenueTabUpdate } from "@/lib/sheets/venue-service";

const MenuArraySchema = z.array(
  z.object({
    itemId: z.string().trim().min(1).max(32),
    category: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240).default(""),
    price: z.number().nonnegative().finite(),
    dietType: DietTypeEnum.default("veg"),
    imageUrl: z.string().trim().max(500).default(""),
    available: z.boolean(),
    prepTimeMins: z.number().int().min(1).max(180).default(15),
    sortOrder: z.number().int().default(10),
    modifiers: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(32),
          name: z.string().trim().min(1).max(60),
          required: z.boolean(),
          maxSelect: z.number().int().min(1).max(10),
          options: z.array(
            z.object({
              id: z.string().trim().min(1).max(32),
              label: z.string().trim().min(1).max(60),
              delta: z.number().finite(),
            }),
          ),
        }),
      )
      .default([]),
    availabilityWindow: z.string().trim().max(20).default(""),
    translations: z
      .record(
        z.object({
          name: z.string().optional(),
          category: z.string().optional(),
          description: z.string().optional(),
        }),
      )
      .default({}),
  }).superRefine((item, ctx) => {
    if (toMinor(item.price) + computeMinModifierDeltaMinor(item.modifiers) < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Negative modifier discounts on "${item.name}" cannot make unit price below 0.`,
        path: ["modifiers"],
      });
    }
  }),
);

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = MenuArraySchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid menu list.", {
      details: parsed.error.flatten(),
    });
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const updated = await saveVenueTabUpdate(tenant, { menu: parsed.data });
  await getSSEHub().publish(`staff:${slug}`, "menu.synced", { loadedAt: updated.loadedAt });
  return NextResponse.json({ ok: true, menu: updated.menu });
}
