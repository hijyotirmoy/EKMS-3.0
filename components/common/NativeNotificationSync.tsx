"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { collection, query, orderBy, limit, onSnapshot } from "firebase/firestore";
import { logsDb } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { AppNotification } from "@/lib/types";
import { NOTIFICATIONS_PAUSED } from "@/lib/notificationService";

export default function NativeNotificationSync() {
  const { user, userProfile, isAdmin } = useAuth();
  const router = useRouter();
  const userEmail = (user?.email || "").toLowerCase().trim();
  const hasRequestedPermission = useRef(false);
  const isFirstLoad = useRef(true);

  useEffect(() => {
    if (NOTIFICATIONS_PAUSED || typeof window === "undefined") return;

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  // Real-time Firestore notification listener for role-based & user-based push
  useEffect(() => {
    if (!userEmail) return;

    const getNotifiedMap = (): Record<string, number> => {
      try {
        const raw = localStorage.getItem(`ekms_native_notified_${userEmail}`);
        return raw ? JSON.parse(raw) : {};
      } catch (e) {
        return {};
      }
    };

    const saveNotifiedMap = (map: Record<string, number>) => {
      try {
        localStorage.setItem(`ekms_native_notified_${userEmail}`, JSON.stringify(map));
      } catch (e) {}
    };

    const q = query(
      collection(logsDb, "notifications"),
      orderBy("createdAt", "desc"),
      limit(25)
    );

    const unsubscribe = onSnapshot(
      q,
      async (snapshot) => {
        try {
          const notifiedMap = getNotifiedMap();
          let hasNewNotification = false;

          const userRole = (userProfile?.role || (user ? "Agent" : "guest")).toLowerCase().trim();
          const isUserAdmin = isAdmin || userRole.includes("admin") || userRole.includes("master");

          for (const docChange of snapshot.docChanges()) {
            if (docChange.type === "added" || docChange.type === "modified") {
              const item = { id: docChange.doc.id, ...docChange.doc.data() } as AppNotification;

              // Check if already notified
              if (notifiedMap[item.id]) continue;

              // Filter out action notifications completely for all users
              if (
                item.type === "dispensary_opd" ||
                item.type === "booking" ||
                (item.title && /booking|appointment/i.test(item.title)) ||
                (item.link && item.link.includes("/booking"))
              ) {
                notifiedMap[item.id] = Date.now();
                continue;
              }

              // Personalized and Role-based filtering
              const target = (item.targetEmail || "all").toLowerCase().trim();
              const isDirectlyForMe = target !== "all" && target === userEmail;

              const notifRole = (item.targetRole || "all").toLowerCase().trim();
              const isRoleAdmin = notifRole === "admin" || notifRole === "master_admin" || notifRole === "admins";
              const isRoleAgent = notifRole === "agent" || notifRole === "agents";

              if (isRoleAdmin && !isUserAdmin) continue;
              if (isRoleAgent && isUserAdmin && !isDirectlyForMe) continue;
              if (target !== "all" && target !== userEmail) continue;

              // Don't notify own birthday
              if (item.type === "birthday" && item.celebrantEmail?.toLowerCase().trim() === userEmail) {
                continue;
              }

              // On the very first snapshot load, only alert if created within the last 15 minutes
              const createdAt = item.createdAt || Date.now();
              const fifteenMinsAgo = Date.now() - 15 * 60 * 1000;

              if (isFirstLoad.current && createdAt < fifteenMinsAgo) {
                notifiedMap[item.id] = Date.now();
                continue;
              }

              const notifTitle = item.title || "EKMS Notification";
              const notifBody = item.message || "You have a new update in EKMS.";

              if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
                // Browser notification
                try {
                  const n = new Notification(notifTitle, {
                    body: notifBody,
                    icon: "/ekms-logo.png",
                  });
                  n.onclick = () => {
                    window.focus();
                    if (item.link) router.push(item.link);
                    else window.dispatchEvent(new CustomEvent("ekms-open-notification-drawer"));
                  };
                } catch (e) {}
              }

              notifiedMap[item.id] = Date.now();
              hasNewNotification = true;
            }
          }

          isFirstLoad.current = false;

          if (hasNewNotification) {
            saveNotifiedMap(notifiedMap);
          }
        } catch (e) {
          console.warn("Native notification dispatch error:", e);
        }
      },
      (err) => console.warn("Native notification snapshot listener warning:", err)
    );

    return () => {
      unsubscribe();
    };
  }, [userEmail, userProfile, isAdmin, user, router]);

  // Real-Time Cross-App Sync with EKMS Triage (BroadcastChannel & localStorage)
  useEffect(() => {
    if (NOTIFICATIONS_PAUSED || typeof window === "undefined") return;

    let ch: BroadcastChannel | null = null;
    try {
      if (typeof window.BroadcastChannel !== "undefined") {
        ch = new BroadcastChannel("ekms_triage_sync_v1");
        ch.onmessage = (event) => {
          if (event && event.data) {
            const payload = event.data.payload || event.data;
            const ip =
              payload?.ip_number ||
              payload?.ipNumber ||
              payload?.ipNo ||
              payload?.intake?.ip_number;
            if (ip && ip !== "N/A" && ip !== ".") {
              // Dispatch to window so any active page can react instantly
              window.dispatchEvent(
                new CustomEvent("ekms_triage_ip_received", { detail: { ...payload, ip } })
              );
            }
          }
        };
      }
    } catch (e) {
      console.warn("Triage BroadcastChannel sync warning:", e);
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key === "ekms_triage_active_ip" && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          window.dispatchEvent(
            new CustomEvent("ekms_triage_ip_received", { detail: parsed })
          );
        } catch (_) {}
      }
    };
    window.addEventListener("storage", handleStorage);

    return () => {
      if (ch) {
        try {
          ch.close();
        } catch (_) {}
      }
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  return null;
}
