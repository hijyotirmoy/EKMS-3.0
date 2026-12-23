"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db, bookingDb, getBookingDb } from "@/lib/firebase";
import { Sparkles, RefreshCw, X, Rocket, CheckCircle2, ArrowRight } from "lucide-react";

export const APP_BUILD_VERSION = "3.0.3";

function cleanVersion(v: string | null | undefined): string {
  if (!v) return "";
  return String(v).replace(/^v/i, "").trim();
}

function isVersionNewer(remote: string, current: string): boolean {
  const r = cleanVersion(remote).split(".").map((n) => parseInt(n, 10) || 0);
  const c = cleanVersion(current).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(r.length, c.length); i++) {
    const rVal = r[i] || 0;
    const cVal = c[i] || 0;
    if (rVal > cVal) return true;
    if (rVal < cVal) return false;
  }
  return false;
}

export default function AppUpdateBanner() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [remoteVersion, setRemoteVersion] = useState<string>("");
  const [changelog, setChangelog] = useState<string>("");
  const [dismissed, setDismissed] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [remoteRefreshNotice, setRemoteRefreshNotice] = useState<{ reason: string; by: string } | null>(null);
  const pageLoadedAtRef = useRef<number>(Date.now());

  const handleUpdate = useCallback(async () => {
    setIsUpdating(true);
    try {
      if (typeof window !== "undefined") {
        const verToSave = cleanVersion(remoteVersion || APP_BUILD_VERSION);
        localStorage.setItem("ekms_applied_version", verToSave);
        sessionStorage.setItem("ekms_dismissed_update", verToSave);

        if ("caches" in window) {
          const names = await caches.keys();
          await Promise.all(names.map((n) => caches.delete(n)));
        }
        if ("serviceWorker" in navigator) {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map((r) => r.unregister()));
        }
        setTimeout(() => {
          window.location.reload();
        }, 600);
      }
    } catch (_) {
      window.location.reload();
    }
  }, [remoteVersion]);

  // Check version from dynamic API endpoint
  const checkVersion = useCallback(async () => {
    try {
      const res = await fetch("/api/version");
      if (res.ok) {
        const data = await res.json();
        const latestVer = cleanVersion(data.version);
        const currentVer = cleanVersion(APP_BUILD_VERSION);
        const appliedVer = typeof window !== "undefined" ? cleanVersion(localStorage.getItem("ekms_applied_version")) : "";
        const dismissedVer = typeof window !== "undefined" ? cleanVersion(sessionStorage.getItem("ekms_dismissed_update")) : "";

        // STRICTLY trigger ONLY if remote version is strictly newer than current build version
        // AND has not already been applied or dismissed in this browser session
        if (
          latestVer &&
          isVersionNewer(latestVer, currentVer) &&
          latestVer !== appliedVer &&
          latestVer !== dismissedVer
        ) {
          setRemoteVersion(latestVer);
          setChangelog("A new EKMS update has been released with latest improvements.");
          setUpdateAvailable(true);
        } else {
          setUpdateAvailable(false);
        }
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    let lastCheckedAt = Date.now();
    checkVersion();

    // Poll every 5 minutes only when tab is visible
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        lastCheckedAt = Date.now();
        checkVersion();
      }
    }, 300000);

    const onFocusOrVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        const now = Date.now();
        if (now - lastCheckedAt > 120000) {
          lastCheckedAt = now;
          checkVersion();
        }
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [checkVersion]);

  // Firestore system/app_version listener fallback
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, "system", "app_version"),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const latest = cleanVersion(data.latestVersion);
          const currentVer = cleanVersion(APP_BUILD_VERSION);
          const appliedVer = typeof window !== "undefined" ? cleanVersion(localStorage.getItem("ekms_applied_version")) : "";
          const dismissedVer = typeof window !== "undefined" ? cleanVersion(sessionStorage.getItem("ekms_dismissed_update")) : "";

          if (
            latest &&
            isVersionNewer(latest, currentVer) &&
            latest !== appliedVer &&
            latest !== dismissedVer
          ) {
            setRemoteVersion(latest);
            if (data.changelog) setChangelog(data.changelog);
            setUpdateAvailable(true);
          } else {
            setUpdateAvailable(false);
          }
        }
      },
      () => {}
    );

    return () => {
      try {
        if (typeof unsub === "function") unsub();
      } catch (_) {}
    };
  }, []);

  // Real-time Remote Hard Refresh listener pushed from Admin System Settings
  useEffect(() => {
    const targetDb = getBookingDb() || bookingDb;
    if (!targetDb) return;

    const unsub = onSnapshot(
      doc(targetDb, "system_sync", "remote_refresh"),
      async (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() || {};
        const refreshId = String(data.refreshId || "").trim();
        const triggeredAt = Number(data.triggeredAt || 0);
        if (!refreshId || !triggeredAt) return;

        // Only reload windows that were ALREADY open BEFORE the admin pushed the refresh
        if (triggeredAt <= pageLoadedAtRef.current) return;

        try {
          const lastApplied = localStorage.getItem("ekms_last_remote_refresh_id");
          if (lastApplied === refreshId) return;
          localStorage.setItem("ekms_last_remote_refresh_id", refreshId);
        } catch (_) {}

        setRemoteRefreshNotice({
          reason: String(data.reason || "System update pushed by Administrator."),
          by: String(data.triggeredBy || "Administrator"),
        });

        try {
          if (typeof window !== "undefined") {
            if ("caches" in window) {
              const names = await caches.keys();
              await Promise.all(names.map((n) => caches.delete(n)));
            }
            if ("serviceWorker" in navigator) {
              const regs = await navigator.serviceWorker.getRegistrations();
              await Promise.all(regs.map((r) => r.unregister()));
            }
          }
        } catch (_) {}

        setTimeout(() => {
          if (typeof window !== "undefined") {
            window.location.reload();
          }
        }, 1500);
      },
      () => {}
    );

    return () => {
      try {
        if (typeof unsub === "function") unsub();
      } catch (_) {}
    };
  }, []);

  if (remoteRefreshNotice) {
    return (
      <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-md animate-in fade-in duration-200">
        <div className="w-full max-w-sm bg-slate-900 border border-blue-500/40 rounded-3xl p-6 text-center text-white shadow-2xl space-y-3">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <RefreshCw className="w-6 h-6 animate-spin" />
          </div>
          <h3 className="text-base font-bold">Applying System Refresh...</h3>
          <p className="text-xs text-slate-300 leading-relaxed">{remoteRefreshNotice.reason}</p>
          <p className="text-[11px] text-slate-400">Pushed by {remoteRefreshNotice.by}</p>
        </div>
      </div>
    );
  }

  if (!updateAvailable || dismissed) return null;

  const handleDismiss = () => {
    setDismissed(true);
    if (typeof window !== "undefined") {
      const verToSave = cleanVersion(remoteVersion || APP_BUILD_VERSION);
      sessionStorage.setItem("ekms_dismissed_update", verToSave);
      localStorage.setItem("ekms_applied_version", verToSave);
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-md animate-in fade-in duration-300">
      <div className="relative w-full max-w-md bg-gradient-to-b from-slate-900 to-slate-950 border border-blue-500/30 rounded-3xl p-6 sm:p-7 shadow-[0_20px_60px_-15px_rgba(37,99,235,0.35)] text-white overflow-hidden animate-in zoom-in-95 duration-300">
        <div className="absolute -top-16 -right-16 w-36 h-36 bg-blue-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-16 -left-16 w-36 h-36 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none" />

        {/* Close Button */}
        <button
          onClick={handleDismiss}
          disabled={isUpdating}
          className="absolute top-4 right-4 p-2 text-slate-400 hover:text-white rounded-full bg-slate-800/60 hover:bg-slate-800 transition-colors cursor-pointer"
          title="Dismiss for now"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Icon & Version Header */}
        <div className="flex items-center gap-3 mb-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-blue-600 via-indigo-600 to-cyan-400 flex items-center justify-center shadow-lg shadow-blue-500/30 flex-shrink-0 animate-bounce">
            <Rocket className="w-6 h-6 text-white" />
          </div>
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-wide uppercase bg-blue-500/15 text-blue-400 border border-blue-500/30 mb-1">
              <Sparkles className="w-3 h-3" />
              New Update Deployed
            </div>
            <h3 className="text-lg font-bold text-white tracking-tight">
              System Update Available
            </h3>
          </div>
        </div>

        {/* Version comparison tag */}
        <div className="flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-800/70 border border-slate-700/60 text-xs text-slate-300 mb-4">
          <span className="text-slate-400">Current: <strong className="text-slate-200">v{APP_BUILD_VERSION}</strong></span>
          <ArrowRight className="w-3.5 h-3.5 text-blue-400" />
          <span className="text-blue-400 font-semibold">Latest: <strong className="text-white font-bold">{remoteVersion || "New Release"}</strong></span>
        </div>

        {/* Changelog details */}
        <div className="mb-6">
          <p className="text-xs text-slate-400 mb-1.5 font-medium uppercase tracking-wider">What&apos;s New:</p>
          <div className="p-3.5 rounded-xl bg-slate-800/40 border border-slate-800 text-xs text-slate-200 leading-relaxed max-h-32 overflow-y-auto">
            {changelog || "Latest system enhancements, live deletion sync, and deployment updates."}
          </div>
          <p className="text-[11px] text-slate-400 mt-2 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
            Click Update Now to load the latest build without losing your session.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3">
          <button
            onClick={handleUpdate}
            disabled={isUpdating}
            className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-semibold text-sm shadow-lg shadow-blue-600/30 flex items-center justify-center gap-2 transition-all transform active:scale-95 disabled:opacity-75 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isUpdating ? "animate-spin" : ""}`} />
            {isUpdating ? "Applying Update..." : "Update Now"}
          </button>
          <button
            onClick={handleDismiss}
            disabled={isUpdating}
            className="py-3 px-4 rounded-xl bg-slate-800/80 hover:bg-slate-800 text-slate-300 font-medium text-sm transition-colors cursor-pointer"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}
