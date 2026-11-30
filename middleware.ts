import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Server-Level Route Protection Middleware:
 * Intercepts incoming requests to /admin and all sub-routes at the Edge/Server before
 * any page HTML or JavaScript code is rendered or sent to the browser.
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Protect all /admin routes
  if (pathname.startsWith("/admin")) {
    const roleCookie = request.cookies.get("ekms_role")?.value;
    const role = roleCookie ? decodeURIComponent(roleCookie) : null;

    // Verify user has an authorized administrative role
    const isAuthorizedAdmin = role === "Admin" || role === "Master Admin";

    if (!isAuthorizedAdmin) {
      // Immediately redirect unauthorized visitor to home with authentication requirement query
      const redirectUrl = new URL("/", request.url);
      redirectUrl.searchParams.set("auth", "admin_required");
      return NextResponse.redirect(redirectUrl);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/admin/:path*",
  ],
};
