import type { StaffRole } from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import { randomHex } from "./crypto";

export async function createOneTimeResetLink(slug: string, role: StaffRole): Promise<{
  token: string;
  urlPath: string;
  expiresAt: string;
}> {
  const token = randomHex(24);
  const expiresAtMs = Date.now() + 15 * 60 * 1000;
  await getStore().saveResetToken(token, {
    slug,
    role,
    expiresAt: expiresAtMs,
  });
  return {
    token,
    urlPath: `/r/${slug}/reset?token=${token}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export async function consumeOneTimeResetToken(token: string, expectedSlug?: string) {
  return getStore().consumeResetToken(token, expectedSlug);
}
