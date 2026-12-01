"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { app } from "@/lib/firebase";

export const PAGE_TITLES: Record<string, string> = {
  "/": "Home",
  "/booking": "Booking",
  "/appointment": "Appointment",
  "/contact": "Contact Us",
  "/privacy": "Privacy Policy",
  "/terms": "Terms & Conditions",
  "/files": "Files",
  "/doubts": "Doubts",
  "/facility": "Facilities",
  "/facilities": "Facilities",
  "/onboarding": "Onboarding",
  "/quiz": "Quizzes",
  "/quizzes": "Quizzes",
  "/data": "Data",
  "/team": "Team",
  "/profile": "Profile",
  "/reports": "Reports",
  "/admin": "Overview",
  "/admin/overview": "Overview",
  "/admin/bookings": "Manage Bookings",
  "/admin/booking": "Manage Bookings",
  "/admin/files": "Manage Files",
  "/admin/doubts": "Manage Doubts",
  "/admin/facilities": "Manage Facilities",
  "/admin/facility": "Manage Facilities",
  "/admin/appointment": "Manage Appointment",
  "/admin/dispensary": "Manage Appointment",
  "/admin/qa": "Manage Q&A",
  "/admin/quiz": "Manage Quizzes",
  "/admin/onboarding": "Manage Onboarding",
  "/admin/announcements": "Announcements",
  "/admin/missing-content": "Missing Content",
  "/admin/notifications": "Notifications",
  "/admin/settings": "System Settings",
  "/admin/teams": "Manage Teams",
};

export function resolvePageTitle(pathname: string | null): string {
  if (!pathname) return "Home";
  const normalized = pathname.endsWith("/") && pathname.length > 1 ? pathname.slice(0, -1) : pathname;

  if (PAGE_TITLES[normalized]) {
    return PAGE_TITLES[normalized];
  }

  if (normalized.startsWith("/admin/reports")) {
    return "Reports";
  }

  const segments = normalized.split("/").filter(Boolean);
  if (segments.length > 0) {
    const last = segments[segments.length - 1];
    return last
      .replace(/[-_]/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  return "Home";
}

export default function PageTitleUpdater() {
  const pathname = usePathname();
  const analyticsRef = useRef<any>(null);

  useEffect(() => {
    const title = resolvePageTitle(pathname);
    if (title && typeof document !== "undefined") {
      document.title = title;
    }

    if (typeof window === "undefined") return;
    let cancelled = false;

    const trackPageView = async () => {
      try {
        const mod = await import("firebase/analytics");
        if (cancelled) return;
        if (!analyticsRef.current) {
          const supported = await mod.isSupported().catch(() => false);
          if (!supported || cancelled) return;
          analyticsRef.current = mod.getAnalytics(app);
        }
        if (analyticsRef.current) {
          mod.logEvent(analyticsRef.current, "page_view", {
            page_path: pathname || "/",
            page_title: title || "Home",
          });
        }
      } catch (_) {}
    };

    trackPageView();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  return null;
}
