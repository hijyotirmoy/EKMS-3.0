"use client";

import React, { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { collection, query, where, getDocs, doc, getDoc, updateDoc, onSnapshot, limit } from "firebase/firestore";
import { sendPasswordResetEmail } from "firebase/auth";
import { auth, db, logsDb, getBookingDb, getOldBookingDb, getCasesSettingsDb } from "@/lib/firebase";
import { getScreeningDb } from "@/lib/preventiveScreening";
import { invalidateStaffDirectory } from "@/lib/useStaffDirectory";
import { usePopup } from "@/context/PopupContext";
import { getBase64Image, timeAgo } from "@/lib/utils";
import { logUserActivity } from "@/lib/activityLogger";
import { DailyActivityLog } from "@/lib/types";
import {
  User,
  Camera,
  Edit2,
  Calendar,
  Key,
  LogOut,
  Flame,
  ClipboardCheck,
  Star,
  CheckCircle2,
  HelpCircle,
  Clock,
  Cake,
  Shield,
  Crown,
  Headphones,
  Building2,
  Check,
  X,
  Activity,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";

function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTimeOnly(timestamp?: number): string {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  return date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

interface TimelineItem {
  type: string;
  desc: string;
  timestamp: number;
  icon: any;
  color: string;
}

export default function ProfilePage() {
  const { user, userProfile, updateProfileData, logout, isLoggedIn, openLoginModal } = useAuth();
  const { toast, showAlert } = usePopup();
  const router = useRouter();

  // Edit Modals
  const [nameModalOpen, setNameModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [dobModalOpen, setDobModalOpen] = useState(false);
  const [newDob, setNewDob] = useState("");
  const [dobSaving, setDobSaving] = useState(false);

  const [photoUploading, setPhotoUploading] = useState(false);

  // Daily Activity State & Date Filter
  const [dateFilter, setDateFilter] = useState(getTodayDateString());
  const [dailyActivity, setDailyActivity] = useState<DailyActivityLog | null>(null);
  const [activityLoading, setActivityLoading] = useState(true);

  // In-memory + SessionStorage cache for user activity to minimize Firebase reads to 0
  const activityCacheRef = React.useRef<Record<string, DailyActivityLog>>({});
  const lastFetchedDocIdRef = React.useRef<string>("");

  const fetchActivity = async (forceRefresh = false) => {
    if (!user?.email) return;
    const email = user.email.toLowerCase().trim();
    const docId = `${email}_${dateFilter}`;

    // 1. Check in-memory ref cache
    if (!forceRefresh && activityCacheRef.current[docId]) {
      setDailyActivity(activityCacheRef.current[docId]);
      setActivityLoading(false);
      return;
    }

    // 2. Check sessionStorage cache
    if (!forceRefresh && typeof window !== "undefined") {
      try {
        const stored = sessionStorage.getItem(`ekms_act_${docId}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          activityCacheRef.current[docId] = parsed;
          setDailyActivity(parsed);
          setActivityLoading(false);
          return;
        }
      } catch (e) {}
    }

    setActivityLoading(true);
    try {
      // Single read to daily_activity
      const dailySnap = await getDoc(doc(logsDb, "daily_activity", docId));
      let dailyData: DailyActivityLog | null = null;
      if (dailySnap.exists()) {
        dailyData = dailySnap.data() as DailyActivityLog;
      }

      // Only query userActivityLogs if dailyData has no timeline events or if forceRefresh
      let mergedEvents = dailyData?.timelineEvents ? [...dailyData.timelineEvents] : [];
      if (forceRefresh || mergedEvents.length === 0) {
        const qLogs = query(
          collection(logsDb, "userActivityLogs"),
          where("email", "==", email),
          where("date", "==", dateFilter),
          limit(30)
        );
        const logsSnap = await getDocs(qLogs);
        const eventTimes = new Set(mergedEvents.map((e) => e.time || (e as any).timestamp));

        logsSnap.forEach((d) => {
          const sl = d.data();
          if (sl.timestamp && !eventTimes.has(sl.timestamp)) {
            eventTimes.add(sl.timestamp);
            mergedEvents.push({
              time: sl.timestamp,
              desc: sl.desc,
              type: sl.type,
              color: sl.color,
              icon: sl.icon,
            });
          }
        });
      }

      mergedEvents.sort((a, b) => (a.time || 0) - (b.time || 0));

      const combined: DailyActivityLog = {
        id: docId,
        email,
        name: userProfile?.displayName || user.displayName || email.split("@")[0],
        date: dateFilter,
        loginTime: dailyData?.loginTime,
        firstLogin: dailyData?.firstLogin,
        lastActive: dailyData?.lastActive,
        logoutTime: dailyData?.logoutTime,
        totalSeconds: dailyData?.totalSeconds || 0,
        pageVisits: dailyData?.pageVisits || {},
        timelineEvents: mergedEvents,
      };

      activityCacheRef.current[docId] = combined;
      if (typeof window !== "undefined") {
        try {
          sessionStorage.setItem(`ekms_act_${docId}`, JSON.stringify(combined));
        } catch (e) {}
      }
      setDailyActivity(combined);
    } catch (err) {
      console.warn("Activity fetch error:", err);
    } finally {
      setActivityLoading(false);
    }
  };

  // 1. Fetch User's Daily Activity Log on date/email change only (Strictly deduped to prevent loops)
  useEffect(() => {
    if (!user?.email) return;
    const docId = `${user.email.toLowerCase().trim()}_${dateFilter}`;
    if (lastFetchedDocIdRef.current === docId) return;
    lastFetchedDocIdRef.current = docId;
    fetchActivity(false);
  }, [user?.email, dateFilter]);

  // 2. Profile Completion Percentage
  const { completionPct, missingItems } = useMemo(() => {
    let pct = 0;
    const missing: string[] = [];

    if (userProfile?.photoURL) {
      pct += 34;
    } else {
      missing.push("Profile Photo");
    }

    const defaultName = user?.email?.split("@")[0] || "";
    if (userProfile?.displayName && userProfile.displayName !== defaultName) {
      pct += 33;
    } else {
      missing.push("Full Name");
    }

    if (userProfile?.dob) {
      pct += 33;
    } else {
      missing.push("Date of Birth");
    }

    return { completionPct: Math.min(100, pct), missingItems: missing };
  }, [userProfile, user]);

  // 3. Handlers
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPhotoUploading(true);
    try {
      const dataUri = await getBase64Image(file, 600, 0.75);
      await updateProfileData({ photoURL: dataUri });

      logUserActivity(user?.email, {
        desc: "Updated profile photo / avatar",
        type: "profile",
      });

      // Silent backup to Drive script if endpoint exists
      const scriptUrl = process.env.NEXT_PUBLIC_GOOGLE_SCRIPT_URL;
      if (scriptUrl) {
        fetch(scriptUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            name: `profile_${user?.uid}_${file.name}`,
            type: file.type,
            base64: dataUri.split(",")[1],
          }),
        }).catch((err) => console.log("Drive silent backup sent", err));
      }

      toast.success("Profile photo updated successfully!");
    } catch (err: any) {
      console.error(err);
      toast.error("Failed to update photo.");
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    if (!cleanName) return;
    setNameSaving(true);
    try {
      await updateProfileData({ displayName: cleanName, name: cleanName });
      invalidateStaffDirectory();
      logUserActivity(user?.email, {
        desc: `Changed profile name to: "${cleanName}"`,
        type: "profile",
      });
      setNameModalOpen(false);
      toast.success("Name updated successfully! Syncing across all records...");

      // Background sync updated name across all Firestore databases (cases, appointments, screenings)
      const emailLower = (user?.email || "").toLowerCase().trim();
      if (emailLower) {
        void (async () => {
          try {
            const caseDbs = Array.from(new Set([getCasesSettingsDb(), db].filter(Boolean)));
            await Promise.allSettled(
              caseDbs.map(async (targetDb) => {
                const [s1, s2] = await Promise.all([
                  getDocs(query(collection(targetDb, "cases"), where("agent_email", "==", emailLower))),
                  getDocs(query(collection(targetDb, "cases"), where("intake.agent_email", "==", emailLower))),
                ]);
                const seen = new Set<string>();
                const ops: Promise<any>[] = [];
                [...s1.docs, ...s2.docs].forEach((d) => {
                  if (seen.has(d.id)) return;
                  seen.add(d.id);
                  ops.push(updateDoc(d.ref, { agent_name: cleanName }).catch(() => {}));
                });
                await Promise.allSettled(ops);
              })
            );

            const apptDbs = Array.from(new Set([getBookingDb(), getOldBookingDb(), db].filter(Boolean)));
            await Promise.allSettled(
              apptDbs.map(async (targetDb) => {
                const [a1, a2] = await Promise.all([
                  getDocs(query(collection(targetDb, "dispensary_appointments"), where("bookedByEmail", "==", emailLower))),
                  getDocs(query(collection(targetDb, "dispensary_appointments"), where("agentEmail", "==", emailLower))),
                ]);
                const seen = new Set<string>();
                const ops: Promise<any>[] = [];
                [...a1.docs, ...a2.docs].forEach((d) => {
                  if (seen.has(d.id)) return;
                  seen.add(d.id);
                  ops.push(updateDoc(d.ref, { bookedByName: cleanName, agentName: cleanName }).catch(() => {}));
                });
                await Promise.allSettled(ops);
              })
            );

            const sDb = getScreeningDb();
            if (sDb) {
              const scSnap = await getDocs(
                query(collection(sDb, "preventive_screenings"), where("screenedByEmail", "==", emailLower))
              );
              await Promise.allSettled(
                scSnap.docs.map((d) => updateDoc(d.ref, { screenedByName: cleanName }).catch(() => {}))
              );
            }
          } catch (syncErr) {
            console.warn("Profile name background sync notice:", syncErr);
          }
        })();
      }
    } catch (err) {
      toast.error("Failed to update name.");
    } finally {
      setNameSaving(false);
    }
  };

  const handleSaveDob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDob) return;
    setDobSaving(true);
    try {
      await updateProfileData({ dob: newDob });
      logUserActivity(user?.email, {
        desc: `Updated Date of Birth to: ${newDob}`,
        type: "profile",
      });
      setDobModalOpen(false);
      toast.success("Date of birth updated successfully!");
    } catch (err) {
      toast.error("Failed to update date of birth.");
    } finally {
      setDobSaving(false);
    }
  };

  const handlePasswordReset = async () => {
    if (!user?.email) return;
    try {
      await sendPasswordResetEmail(auth, user.email);
      showAlert({
        title: "Password Reset Sent",
        message: `A secure password reset link has been dispatched to ${user.email}. Please check your inbox or spam folder.`,
        type: "success",
      });
    } catch (err: any) {
      toast.error("Failed to send reset email: " + err.message);
    }
  };

  const handleSignOut = async () => {
    await logout();
    router.push("/");
  };

  if (!isLoggedIn || !user) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <div className="w-16 h-16 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center">
          <User className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-slate-800">Sign in to View Profile</h2>
        <p className="text-xs text-slate-500 max-w-sm">
          Access your personal learning streak, certifications, and operational settings.
        </p>
        <button
          onClick={openLoginModal}
          className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-sm"
        >
          Sign In Now
        </button>
      </div>
    );
  }

  const role = userProfile?.role || "Agent";
  const streak = userProfile?.streak || 1;
  const quizzesTaken = userProfile?.quizCompleted?.length || 0;
  const avgScore = userProfile?.avgScore || 0;

  return (
    <div className="w-full space-y-8 animate-in fade-in duration-200">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Agent Command Center</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* ----------------------------------------------------
            LEFT COLUMN: IDENTITY & SECURITY CARDS (5 COLS)
            ---------------------------------------------------- */}
        <div className="lg:col-span-5 space-y-6">
          {/* Identity Card */}
          <div className="bg-white border border-slate-200 rounded-3xl overflow-hidden shadow-xs">
            <div className="p-8 text-center bg-gradient-to-b from-slate-50 to-white border-b border-slate-100 space-y-4">
              {/* Photo Upload Avatar */}
              <div className="relative w-28 h-28 mx-auto group">
                <div className="w-full h-full rounded-full bg-blue-600 text-white text-3xl font-extrabold flex items-center justify-center overflow-hidden border-4 border-white shadow-md">
                  {userProfile?.photoURL ? (
                    <img src={userProfile.photoURL} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                    (userProfile?.displayName || user.email || "A").charAt(0).toUpperCase()
                  )}
                </div>
                <label
                  htmlFor="profilePhotoInput"
                  className="absolute bottom-0 right-0 p-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-full shadow-md cursor-pointer transition-transform hover:scale-105"
                  title="Upload New Photo"
                >
                  <Camera className="w-4 h-4 text-blue-600" />
                  <input
                    id="profilePhotoInput"
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Name & Role */}
              <div>
                <button
                  onClick={() => {
                    setNewName(userProfile?.displayName || "");
                    setNameModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 text-xl font-bold text-slate-900 hover:text-blue-600 transition-colors"
                >
                  <span>{userProfile?.displayName || user.email?.split("@")[0]}</span>
                  <Edit2 className="w-3.5 h-3.5 text-slate-400" />
                </button>
                <div className="text-xs text-slate-400 mt-0.5">{user.email}</div>
              </div>

              <div>
                <span
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
                    role === "Master Admin"
                      ? "bg-rose-50 text-rose-700 border border-rose-200"
                      : role === "Admin"
                      ? "bg-purple-50 text-purple-700 border border-purple-200"
                      : role === "Dispensary" || role === "Dispensary Staff"
                      ? "bg-teal-50 text-teal-700 border border-teal-200"
                      : "bg-blue-50 text-blue-700 border border-blue-200"
                  }`}
                >
                  {role === "Master Admin" ? (
                    <Crown className="w-3.5 h-3.5" />
                  ) : role === "Admin" ? (
                    <Shield className="w-3.5 h-3.5" />
                  ) : role === "Dispensary" || role === "Dispensary Staff" ? (
                    <Building2 className="w-3.5 h-3.5" />
                  ) : (
                    <Headphones className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {role === "Dispensary Staff" || role === "Dispensary"
                      ? userProfile?.dispensaryRole
                        ? `Dispensary ${userProfile.dispensaryRole}`
                        : "Dispensary Staff"
                      : role}
                  </span>
                </span>
                {(role === "Dispensary Staff" || role === "Dispensary") && userProfile?.dispensaryName && (
                  <div className="mt-1 text-xs text-teal-700 font-medium flex items-center justify-center gap-1">
                    <Building2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                    <span>{userProfile.dispensaryName}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Profile Completion Bar */}
            <div className="p-6 border-b border-slate-100 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-slate-700">Profile Completion</span>
                <span className={completionPct === 100 ? "text-emerald-600" : "text-blue-600"}>
                  {completionPct}%
                </span>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                  style={{ width: `${completionPct}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400">
                {completionPct === 100
                  ? "Your profile is 100% complete!"
                  : `Add ${missingItems.join(", ")} to reach 100%.`}
              </p>
            </div>

            {/* Identity Details list */}
            <div className="divide-y divide-slate-100 text-xs">
              <div className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-2.5 text-slate-600">
                  <User className="w-4 h-4 text-blue-600" />
                  <span className="font-semibold">Agent ID</span>
                </div>
                <span className="font-mono font-bold text-slate-800">
                  {userProfile?.agentId || `#${user.uid.substring(0, 6).toUpperCase()}`}
                </span>
              </div>

              <div
                onClick={() => {
                  setNewDob(userProfile?.dob || "");
                  setDobModalOpen(true);
                }}
                className="p-4 flex items-center justify-between hover:bg-slate-50 cursor-pointer transition-colors group"
              >
                <div className="flex items-center gap-2.5 text-slate-600">
                  <Cake className="w-4 h-4 text-amber-500" />
                  <span className="font-semibold">Date of Birth</span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-800 font-medium group-hover:text-blue-600">
                  <span>
                    {userProfile?.dob
                      ? new Date(userProfile.dob).toLocaleDateString("en-US", {
                          year: "numeric",
                          month: "long",
                          day: "numeric",
                        })
                      : "Not Set"}
                  </span>
                  <Edit2 className="w-3 h-3 text-slate-400 group-hover:text-blue-600" />
                </div>
              </div>
            </div>
          </div>

          {/* Security Card */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs space-y-4">
            <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
              <Shield className="w-4 h-4 text-blue-600" />
              <span>Security & Account</span>
            </h3>

            {userProfile?.mustChangePassword && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="text-xs font-bold text-amber-900">Default Password Detected</h4>
                  <p className="text-[11px] text-amber-700 leading-relaxed">
                    You are currently using the default system password. Please send yourself a password reset email below to choose a private password.
                  </p>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <button
                onClick={handlePasswordReset}
                className="w-full flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100 rounded-xl text-xs font-semibold text-slate-700 transition-colors"
              >
                <div className="flex items-center gap-2.5">
                  <Key className="w-4 h-4 text-blue-600" />
                  <span>Send Password Reset Email</span>
                </div>
              </button>

              <button
                onClick={handleSignOut}
                className="w-full flex items-center justify-between p-3.5 bg-rose-50 hover:bg-rose-100 rounded-xl text-xs font-semibold text-rose-700 transition-colors"
              >
                <div className="flex items-center gap-2.5">
                  <LogOut className="w-4 h-4 text-rose-600" />
                  <span>Sign Out of Account</span>
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* ----------------------------------------------------
            RIGHT COLUMN: STREAKS, PERFORMANCE & TIMELINE (7 COLS)
            ---------------------------------------------------- */}
        <div className="lg:col-span-7 space-y-6">
          {/* Learning Streak Banner */}
          <div className="bg-gradient-to-r from-orange-500 to-amber-500 rounded-3xl p-6 sm:p-8 text-white shadow-md flex items-center justify-between">
            <div className="space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-widest bg-white/20 px-3 py-1 rounded-full">
                Learning Streak
              </span>
              <h2 className="text-2xl sm:text-3xl font-black flex items-center gap-2">
                <Flame className="w-7 h-7 fill-white text-white" />
                <span>{streak} Day Active Streak!</span>
              </h2>
              <p className="text-xs text-orange-100">
                You&apos;ve actively accessed training resources and portal operations daily.
              </p>
            </div>
            <div className="text-5xl font-black opacity-30 select-none hidden sm:block">🔥</div>
          </div>

          {/* Daily Activity & Audit Trail Box matching overview page */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Activity className="w-5 h-5 text-blue-600" />
                <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                  My Daily Activity & Audit Trail
                </h3>
                <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-100">
                  {(dailyActivity?.timelineEvents || []).length} Actions
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-700 shadow-xs">
                  <Calendar className="w-3.5 h-3.5 text-blue-600" />
                  <input
                    type="date"
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                    className="bg-transparent outline-none cursor-pointer text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => fetchActivity(true)}
                  disabled={activityLoading}
                  className="p-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-xl transition-all disabled:opacity-50 cursor-pointer"
                  title="Refresh Activity"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${activityLoading ? "animate-spin text-blue-600" : ""}`} />
                </button>
              </div>
            </div>

            <div className="max-h-[480px] overflow-y-auto space-y-2.5 pr-2 scrollbar-thin scrollbar-thumb-slate-200">
              {activityLoading ? (
                <div className="text-center py-16 text-slate-400 text-xs">
                  <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  Loading activity trail...
                </div>
              ) : (!dailyActivity?.timelineEvents || dailyActivity.timelineEvents.length === 0) ? (
                <div className="text-center py-16 text-slate-400 text-xs italic">
                  No activity events recorded for {dateFilter}.
                </div>
              ) : (
                [...(dailyActivity.timelineEvents)]
                  .reverse()
                  .map((evt, idx) => {
                    const timeStr = formatTimeOnly(evt.time);
                    const typeTag =
                      evt.type === "delete" || evt.icon === "Trash2"
                        ? "DELETED"
                        : evt.type === "add" || evt.icon === "PlusCircle"
                        ? "ADDED"
                        : evt.type === "edit" || evt.icon === "Edit"
                        ? "EDITED"
                        : evt.type === "report" || evt.color === "rose"
                        ? "REPORT"
                        : evt.type === "doubt" || evt.color === "amber"
                        ? "DOUBT"
                        : evt.type === "quiz" || evt.color === "purple"
                        ? "QUIZ"
                        : evt.type === "course" || evt.color === "emerald"
                        ? "COURSE"
                        : evt.type === "booking" || evt.color === "teal"
                        ? "BOOKING"
                        : evt.type === "facility"
                        ? "FACILITY"
                        : evt.type === "download"
                        ? "DOWNLOAD"
                        : evt.type === "profile"
                        ? "PROFILE"
                        : evt.type === "settings"
                        ? "SETTINGS"
                        : "ACTIVITY";

                    const colorStyles =
                      typeTag === "DELETED"
                        ? "bg-rose-50 text-rose-700 border-rose-200"
                        : typeTag === "ADDED"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : typeTag === "EDITED"
                        ? "bg-blue-50 text-blue-700 border-blue-200"
                        : typeTag === "REPORT"
                        ? "bg-rose-50 text-rose-700 border-rose-200"
                        : typeTag === "DOUBT"
                        ? "bg-amber-50 text-amber-700 border-amber-200"
                        : typeTag === "QUIZ"
                        ? "bg-purple-50 text-purple-700 border-purple-200"
                        : typeTag === "COURSE"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : typeTag === "BOOKING"
                        ? "bg-teal-50 text-teal-700 border-teal-200"
                        : typeTag === "FACILITY"
                        ? "bg-amber-50 text-amber-700 border-amber-200"
                        : typeTag === "DOWNLOAD"
                        ? "bg-teal-50 text-teal-700 border-teal-200"
                        : typeTag === "PROFILE"
                        ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                        : typeTag === "SETTINGS"
                        ? "bg-slate-100 text-slate-700 border-slate-300"
                        : "bg-slate-50 text-slate-700 border-slate-200";

                    return (
                      <div
                        key={idx}
                        className="flex items-start justify-between gap-3 p-3.5 bg-slate-50/70 border border-slate-200 rounded-2xl text-xs hover:bg-slate-50 transition-colors"
                      >
                        <div className="flex items-start gap-2.5 flex-1 min-w-0">
                          <span
                            className={`px-2.5 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-wider border shrink-0 ${colorStyles}`}
                          >
                            {typeTag}
                          </span>
                          <p className="text-slate-800 font-medium break-words leading-relaxed flex-1 pt-0.5">
                            {evt.desc}
                          </p>
                        </div>
                        <div className="text-[10px] font-semibold text-slate-400 shrink-0 whitespace-nowrap pt-1">
                          {timeStr}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* --- EDIT NAME MODAL --- */}
      {nameModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white max-w-sm w-full rounded-2xl shadow-2xl p-6 space-y-4 border border-slate-100">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">Change Display Name</h3>
              <button onClick={() => setNameModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveName} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Ramesh Chandra"
                  required
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNameModalOpen(false)}
                  className="px-3 py-1.5 border border-slate-200 text-xs font-semibold rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={nameSaving}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg shadow-sm"
                >
                  {nameSaving ? "Saving..." : "Save Name"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- EDIT DOB MODAL --- */}
      {dobModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white max-w-sm w-full rounded-2xl shadow-2xl p-6 space-y-4 border border-slate-100">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">Update Date of Birth</h3>
              <button onClick={() => setDobModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDob} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                  Date of Birth
                </label>
                <input
                  type="date"
                  value={newDob}
                  onChange={(e) => setNewDob(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDobModalOpen(false)}
                  className="px-3 py-1.5 border border-slate-200 text-xs font-semibold rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={dobSaving}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg shadow-sm"
                >
                  {dobSaving ? "Saving..." : "Save Date of Birth"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
