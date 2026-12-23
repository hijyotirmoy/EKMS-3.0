"use client";

import React, { useEffect, useState, useMemo, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import { usePopup } from "@/context/PopupContext";
import { collection, onSnapshot, query, orderBy, limit } from "firebase/firestore";
import { auth, logsDb } from "@/lib/firebase";
import {
  MessageSquare,
  CheckCircle2,
  XCircle,
  Search,
  RefreshCw,
  Trash2,
  ShieldAlert,
  Loader2,
  Phone,
  Building2,
  Calendar,
  Send,
  X,
} from "lucide-react";

interface SmsReceiptDoc {
  id: string;
  tokenNo?: string;
  patientName?: string;
  phone?: string;
  dispensary?: string;
  date?: string;
  timeSlot?: string;
  startTime?: string;
  renderedMessage?: string;
  status?: "sent" | "failed";
  provider?: string;
  route?: string;
  messageId?: string;
  error?: string;
  sentBy?: string;
  sentByEmail?: string;
  sentAt?: string;
  timestamp?: number;
}

export default function SmsStatusPage() {
  const { userProfile, isAdmin, isMasterAdmin, loading: authLoading } = useAuth();
  const { toast, showConfirm } = usePopup();

  const hasAccess = Boolean(
    isAdmin ||
      isMasterAdmin ||
      userProfile?.role?.toLowerCase().includes("admin") ||
      userProfile?.role?.toLowerCase().includes("master")
  );

  const [logs, setLogs] = useState<SmsReceiptDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "sent" | "failed">("all");
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 30;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [clearing, setClearing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Appointment SMS Dashboard";
  }, []);

  const fetchLogs = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const res = await fetch("/api/sms/send", {
        cache: "no-store",
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.logs)) {
        setLogs(data.logs);
      }
    } catch (e) {
      console.warn("SMS logs fetch notice:", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!hasAccess) {
      setLoading(false);
      return;
    }

    fetchLogs();

    if (!logsDb) return;
    const q = query(collection(logsDb, "Appt sms"), orderBy("timestamp", "desc"), limit(500));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: SmsReceiptDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SmsReceiptDoc, "id">),
        }));
        setLogs(list);
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    return () => {
      try {
        unsub();
      } catch (_) {}
    };
  }, [hasAccess, fetchLogs]);

  const { totalCount, sentCount, failedCount } = useMemo(() => {
    let sent = 0;
    let failed = 0;
    for (const l of logs) {
      if (l.status === "sent") sent++;
      else if (l.status === "failed") failed++;
    }
    return { totalCount: logs.length, sentCount: sent, failedCount: failed };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    let list = logs;
    if (statusFilter !== "all") {
      list = list.filter((l) => l.status === statusFilter);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (l) =>
          (l.patientName || "").toLowerCase().includes(q) ||
          (l.phone || "").toLowerCase().includes(q) ||
          (l.tokenNo || "").toLowerCase().includes(q) ||
          (l.dispensary || "").toLowerCase().includes(q) ||
          (l.messageId || "").toLowerCase().includes(q) ||
          (l.renderedMessage || "").toLowerCase().includes(q) ||
          (l.sentBy || "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [logs, statusFilter, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / ITEMS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * ITEMS_PER_PAGE;
    return filteredLogs.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredLogs, safePage]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allFilteredSelected =
    filteredLogs.length > 0 && filteredLogs.every((l) => selectedIds.has(l.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredLogs.map((l) => l.id)));
    }
  };

  const handleDeleteSingle = async (id: string) => {
    if (!isMasterAdmin && !isAdmin) return;
    const confirmed = await showConfirm({
      title: "Delete this SMS receipt?",
      message: "This will permanently remove the selected SMS receipt.",
      isDestructive: true,
      confirmText: "Delete",
    });
    if (!confirmed) return;

    setDeletingId(id);
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const res = await fetch(`/api/sms/send?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      });
      if (res.ok) {
        setLogs((prev) => prev.filter((l) => l.id !== id));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        toast.success("SMS receipt deleted.");
      } else {
        toast.error("Failed to delete SMS receipt.");
      }
    } catch {
      toast.error("Error deleting SMS receipt.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteSelected = async () => {
    if ((!isMasterAdmin && !isAdmin) || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const confirmed = await showConfirm({
      title: `Delete ${ids.length} selected SMS receipt(s)?`,
      message: "This will permanently remove the selected SMS receipts from the dashboard.",
      isDestructive: true,
      confirmText: `Delete (${ids.length})`,
    });
    if (!confirmed) return;

    setClearing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const res = await fetch("/api/sms/send", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ ids }),
      });
      if (res.ok) {
        const idSet = new Set(ids);
        setLogs((prev) => prev.filter((l) => !idSet.has(l.id)));
        setSelectedIds(new Set());
        toast.success(`Deleted ${ids.length} SMS receipt(s).`);
      } else {
        toast.error("Failed to delete selected SMS receipts.");
      }
    } catch {
      toast.error("Error deleting selected SMS receipts.");
    } finally {
      setClearing(false);
    }
  };

  const handleBulkDeleteAll = async () => {
    if (!isMasterAdmin && !isAdmin) return;
    const confirmed = await showConfirm({
      title: "Bulk delete all SMS logs?",
      message: "This will permanently remove all SMS dispatch receipts from the SMS Dashboard.",
      isDestructive: true,
      confirmText: "Bulk Delete All",
    });
    if (!confirmed) return;

    setClearing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const res = await fetch("/api/sms/send", {
        method: "DELETE",
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      });
      if (res.ok) {
        setLogs([]);
        setSelectedIds(new Set());
        toast.success("All SMS logs deleted.");
      } else {
        toast.error("Failed to bulk delete SMS logs.");
      }
    } catch {
      toast.error("Error bulk deleting SMS logs.");
    } finally {
      setClearing(false);
    }
  };

  if (authLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="w-6 h-6 animate-spin text-teal-600" />
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="max-w-lg mx-auto mt-16 bg-white rounded-3xl border border-rose-200 p-8 text-center space-y-3 shadow-xs">
        <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-base font-bold text-slate-900">Restricted Access</h2>
        <p className="text-xs text-slate-500">
          Only Admins and Master Admins can view Booked Appointments &amp; SMS Status.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 pb-16 animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Appointment SMS Dashboard
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={handleDeleteSelected}
              disabled={clearing}
              className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white flex items-center gap-1.5 shadow-2xs transition cursor-pointer disabled:opacity-50"
            >
              {clearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>Delete Selected ({selectedIds.size})</span>
            </button>
          )}
          {logs.length > 0 && (
            <button
              type="button"
              onClick={handleBulkDeleteAll}
              disabled={clearing}
              className="px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 hover:bg-rose-100 text-xs font-bold text-rose-700 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              {clearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>Bulk Delete</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <button
          type="button"
          onClick={() => setStatusFilter("all")}
          className={`text-left rounded-2xl p-4 border transition cursor-pointer ${
            statusFilter === "all"
              ? "bg-white border-slate-900 ring-1 ring-slate-900/10 shadow-sm"
              : "bg-white border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total SMS Sent
            </span>
            <span className="p-1.5 rounded-lg bg-slate-100 text-slate-700">
              <Send className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">{totalCount}</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter("sent")}
          className={`text-left rounded-2xl p-4 border transition cursor-pointer ${
            statusFilter === "sent"
              ? "bg-emerald-50/50 border-emerald-600 ring-1 ring-emerald-600/20 shadow-sm"
              : "bg-white border-slate-200 hover:border-emerald-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
              Successful (SMS Sent)
            </span>
            <span className="p-1.5 rounded-lg bg-emerald-100 text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1.5">{sentCount}</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter("failed")}
          className={`text-left rounded-2xl p-4 border transition cursor-pointer ${
            statusFilter === "failed"
              ? "bg-rose-50/50 border-rose-600 ring-1 ring-rose-600/20 shadow-sm"
              : "bg-white border-slate-200 hover:border-rose-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
              Failed (SMS Failed)
            </span>
            <span className="p-1.5 rounded-lg bg-rose-100 text-rose-700">
              <XCircle className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-extrabold text-rose-700 mt-1.5">{failedCount}</div>
        </button>
      </div>

      {/* Main Receipts Card */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Toolbar */}
        <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by token, patient, phone, dispensary or receipt ID..."
              className="w-full pl-9 pr-8 py-2 text-xs bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-teal-500 font-medium"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {filteredLogs.length > 0 && (
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer select-none mr-1">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAll}
                  className="rounded border-slate-300 text-teal-600 focus:ring-teal-500 h-3.5 w-3.5"
                />
                <span>Select All</span>
              </label>
            )}
            {(
              [
                { id: "all", label: `All (${totalCount})` },
                { id: "sent", label: `SMS Sent (${sentCount})` },
                { id: "failed", label: `SMS Failed (${failedCount})` },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStatusFilter(pill.id)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition cursor-pointer ${
                  statusFilter === pill.id
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        {/* Receipts List */}
        {loading ? (
          <div className="p-16 text-center text-xs text-slate-400 space-y-2">
            <Loader2 className="w-6 h-6 animate-spin mx-auto text-teal-600" />
            <p>Loading SMS dispatch receipts...</p>
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="p-16 text-center text-xs text-slate-400 space-y-2">
            <MessageSquare className="w-8 h-8 mx-auto opacity-30" />
            <p>No SMS receipts found matching your filter.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {paginatedLogs.map((rec) => {
              const isSent = rec.status === "sent";
              const formattedTime = rec.timestamp
                ? new Date(rec.timestamp).toLocaleString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: true,
                  })
                : rec.sentAt || "";

              return (
                <div key={rec.id} className="p-5 hover:bg-slate-50/50 transition-colors space-y-3">
                  {/* Top Header Row */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(rec.id)}
                        onChange={() => toggleSelect(rec.id)}
                        className="mt-1 rounded border-slate-300 text-teal-600 focus:ring-teal-500 h-4 w-4 cursor-pointer shrink-0"
                        title="Select receipt"
                      />
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {rec.patientName || "Beneficiary"}
                          </span>
                          {rec.sentBy && (
                            <span className="text-[11px] text-slate-400 font-medium">
                              by {rec.sentBy}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-700">
                            <Phone className="w-3 h-3 text-slate-400" />
                            +91 {rec.phone || "—"}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3 h-3 text-slate-400" />
                            {rec.dispensary || "ESIS Dispensary"}
                          </span>
                          {(rec.date || rec.timeSlot) && (
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3 text-slate-400" />
                              {rec.date} {rec.startTime ? `• ${rec.startTime}` : rec.timeSlot ? `• ${rec.timeSlot}` : ""}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {rec.tokenNo && (
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono text-[11px] font-bold">
                          {rec.tokenNo}
                        </span>
                      )}
                      <span
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 ${
                          isSent
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-rose-50 text-rose-700 border-rose-200"
                        }`}
                      >
                        {isSent ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        {isSent ? "SMS Sent" : "SMS Failed"}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteSingle(rec.id)}
                        disabled={deletingId === rec.id}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer disabled:opacity-50"
                        title="Delete receipt"
                      >
                        {deletingId === rec.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Receipt Box */}
                  <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-slate-600">SMS Receipt</span>
                      <div className="flex items-center gap-3">
                        {formattedTime && (
                          <span className="text-slate-400 font-medium">{formattedTime}</span>
                        )}
                        <span
                          className={`font-mono font-bold ${
                            isSent ? "text-blue-700" : "text-rose-700"
                          }`}
                        >
                          {rec.messageId || "—"}
                        </span>
                      </div>
                    </div>

                    <p className="text-xs text-slate-700 leading-relaxed">
                      {rec.renderedMessage || "—"}
                    </p>

                    {!isSent && rec.error && (
                      <div className="pt-1 font-mono text-[11px] font-semibold text-rose-600 break-all">
                        {rec.error}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination Footer (30 per page) */}
        {filteredLogs.length > 0 && (
          <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500">
            <span>
              Showing{" "}
              <strong className="text-slate-800">
                {(safePage - 1) * ITEMS_PER_PAGE + 1} - {Math.min(safePage * ITEMS_PER_PAGE, filteredLogs.length)}
              </strong>{" "}
              of <strong className="text-slate-800">{filteredLogs.length}</strong> receipts
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition"
                >
                  Previous
                </button>
                <span className="px-2.5 py-1 font-bold text-slate-700">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
