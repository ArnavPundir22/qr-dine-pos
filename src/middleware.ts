import { NextResponse, type NextRequest } from "next/server";
import { getPublicOrigin } from "@/lib/http";

export function middleware(req: NextRequest) {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const httpsEnforced =
    process.env.FORCE_HTTPS === "true" ||
    (process.env.APP_ORIGIN ?? "").startsWith("https://");

  if (httpsEnforced && proto === "http") {
    const publicBase = getPublicOrigin(req);
    const httpsUrl = new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, publicBase);
    httpsUrl.protocol = "https:";
    return NextResponse.redirect(httpsUrl, 301);
  }

  const res = NextResponse.next();
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://js.stripe.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' https: data:",
      "connect-src 'self' https://api.razorpay.com https://api.stripe.com",
      "frame-src https://api.razorpay.com https://js.stripe.com",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; "),
  );

  if (httpsEnforced || proto === "https") {
    res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
