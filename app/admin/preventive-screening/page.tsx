"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { usePopup } from "@/context/PopupContext";
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
} from "firebase/firestore";
import { logUserActivity } from "@/lib/activityLogger";
import { getBookingDb } from "@/lib/firebase";
import { useStaffDirectory } from "@/lib/useStaffDirectory";
import {
  ASSAM_DISTRICTS,
  CARE_COORDINATION_STATUSES,
  CareCoordinationStatus,
  evaluateScreeningRisk,
  getScreeningDb,
  ScreeningAnswerValue,
  ScreeningRecord,
} from "@/lib/preventiveScreening";
import ScreeningAnswerSheetModal from "@/components/preventive/ScreeningAnswerSheetModal";
import {
  ShieldAlert,
  Search,
  Download,
  Trash2,
  Eye,
  Edit3,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Activity,
  Link2,
  X,
  Save,
} from "lucide-react";

export default function AdminPreventiveScreeningPage() {
  const { userProfile, isMasterAdmin, loading: authLoading, openLoginModal } = useAuth();
  const { toast, showConfirm } = usePopup();
  const { staffMap } = useStaffDirectory();

  const getScreenedByName = (rec: ScreeningRecord) => {
    const email = (rec.screenedByEmail || "").toLowerCase().trim();
    const emailPrefix = email.includes("@") ? email.split("@")[0] : email;
    const rawName = (rec.screenedByName || "").trim();
    const rawLower = rawName.toLowerCase();
    const rawPrefix = rawLower.includes("@") ? rawLower.split("@")[0] : rawLower;

    const mapped =
      (email && staffMap[email]) ||
      (emailPrefix && staffMap[emailPrefix]) ||
      (rawLower && staffMap[rawLower]) ||
      (rawPrefix && staffMap[rawPrefix]);
    if (mapped) return mapped;

    const fallback = rawName || email || "Agent";
    return fallback.includes("@") ? fallback.split("@")[0] : fallback;
  };

  const [records, setRecords] = useState<ScreeningRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "IP" | "Dependent">("all");
  const [outcomeFilter, setOutcomeFilter] = useState<"all" | "screen_positive" | "screen_negative">("all");
  const [domainFilter, setDomainFilter] = useState<"all" | "tb" | "anaemia" | "ncd">("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [districtFilter, setDistrictFilter] = useState<string>("all");
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "tomorrow" | "custom">("today");
  const [customDate, setCustomDate] = useState("");

  // Selection, Pagination & Modals
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 30;
  const [viewRecord, setViewRecord] = useState<ScreeningRecord | null>(null);
  const [editRecord, setEditRecord] = useState<ScreeningRecord | null>(null);
  const [editStatus, setEditStatus] = useState<CareCoordinationStatus>("screened");
  const [editFacility, setEditFacility] = useState("");
  const [editRemarks, setEditRemarks] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [bookedScreeningIds, setBookedScreeningIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    document.title = "Manage Preventive Screening";
  }, []);

  // Track which screeningIds have an active booked appointment (for S vs S+B column)
  useEffect(() => {
    if (!isMasterAdmin) return;
    const bDb = getBookingDb();
    if (!bDb) return;
    const q = query(
      collection(bDb, "dispensary_appointments"),
      orderBy("createdAt", "desc"),
      limit(500)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const ids = new Set<string>();
        snap.forEach((d) => {
          const data = d.data() as any;
          if (data.status === "cancelled") return;
          [data.screeningId, data.case_ref, data.caseRef].forEach((val) => {
            if (val && String(val).trim()) {
              ids.add(String(val).trim().toUpperCase());
            }
          });
        });
        setBookedScreeningIds(ids);
      },
      () => {}
    );
    return () => unsub();
  }, [isMasterAdmin]);

  useEffect(() => {
    if (!isMasterAdmin) {
      setLoading(false);
      return;
    }
    const screeningDb = getScreeningDb();
    if (!screeningDb) {
      setLoading(false);
      return;
    }

    const q = query(
      collection(screeningDb, "preventive_screenings"),
      orderBy("timestamp", "desc"),
      limit(1000)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ScreeningRecord[] = [];
        snap.forEach((d) => {
          list.push({ id: d.id, ...(d.data() as Omit<ScreeningRecord, "id">) });
        });
        setRecords(list);
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    return () => unsub();
  }, [isMasterAdmin]);

  const kpis = useMemo(() => {
    let positive = 0;
    let tb = 0;
    let anaemia = 0;
    let ncd = 0;
    let linked = 0;

    records.forEach((r) => {
      if (r.overallOutcome === "screen_positive") positive++;
      if (r.tbRiskFlagged) tb++;
      if (r.anaemiaRiskFlagged) anaemia++;
      if (r.ncdRiskFlagged) ncd++;
      if (
        r.careStatus === "referral_completed" ||
        r.careStatus === "diagnostic_documented" ||
        r.careStatus === "treatment_linked" ||
        r.careStatus === "closed"
      ) {
        linked++;
      }
    });

    return { total: records.length, positive, tb, anaemia, ncd, linked };
  }, [records]);

  const getLocalDateStr = (offsetDays = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const todayDateStr = useMemo(() => getLocalDateStr(0), []);
  const tomorrowDateStr = useMemo(() => getLocalDateStr(1), []);

  const getRecordLocalDate = (rec: ScreeningRecord) => {
    const raw = rec.createdAt || rec.timestamp;
    if (!raw) return "";
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const filteredRecords = useMemo(() => {
    return records.filter((r) => {
      if (dateFilter === "today" && getRecordLocalDate(r) !== todayDateStr) return false;
      if (dateFilter === "tomorrow" && getRecordLocalDate(r) !== tomorrowDateStr) return false;
      if (dateFilter === "custom" && customDate && getRecordLocalDate(r) !== customDate) return false;
      if (typeFilter !== "all" && r.beneficiaryType !== typeFilter) return false;
      if (outcomeFilter !== "all" && r.overallOutcome !== outcomeFilter) return false;
      if (domainFilter === "tb" && !r.tbRiskFlagged) return false;
      if (domainFilter === "anaemia" && !r.anaemiaRiskFlagged) return false;
      if (domainFilter === "ncd" && !r.ncdRiskFlagged) return false;
      if (statusFilter !== "all" && r.careStatus !== statusFilter) return false;
      if (districtFilter !== "all" && r.district !== districtFilter) return false;

      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase().trim();
        const match =
          r.screeningId?.toLowerCase().includes(q) ||
          r.name?.toLowerCase().includes(q) ||
          r.phone?.includes(q) ||
          r.ipNumber?.includes(q) ||
          r.district?.toLowerCase().includes(q) ||
          r.screenedByName?.toLowerCase().includes(q) ||
          r.screenedByEmail?.toLowerCase().includes(q) ||
          getScreenedByName(r).toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [records, dateFilter, customDate, todayDateStr, tomorrowDateStr, typeFilter, outcomeFilter, domainFilter, statusFilter, districtFilter, searchTerm, staffMap]);

  useEffect(() => {
    setCurrentPage(1);
  }, [dateFilter, customDate, typeFilter, outcomeFilter, domainFilter, statusFilter, districtFilter, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / ITEMS_PER_PAGE));
  const paginatedRecords = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredRecords.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredRecords, currentPage]);

  const handleQuickStatusChange = async (record: ScreeningRecord, newStatus: CareCoordinationStatus) => {
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;
    try {
      await updateDoc(doc(screeningDb, "preventive_screenings", record.id), {
        careStatus: newStatus,
        updatedAt: new Date().toISOString(),
      });
      toast.success(`Updated ${record.screeningId}.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update status.");
    }
  };

  const openEditModal = (record: ScreeningRecord) => {
    setEditRecord(record);
    setEditStatus(record.careStatus || "screened");
    setEditFacility(record.referredFacility || "");
    setEditRemarks(record.moRemarks || "");
  };

  const handleSaveCoordination = async () => {
    if (!editRecord) return;
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;

    setSavingEdit(true);
    try {
      await updateDoc(doc(screeningDb, "preventive_screenings", editRecord.id), {
        careStatus: editStatus,
        referredFacility: editFacility.trim(),
        moRemarks: editRemarks.trim(),
        updatedAt: new Date().toISOString(),
      });
      logUserActivity(userProfile?.email, {
        desc: `Updated preventive screening ${editRecord.screeningId} (${editStatus})`,
        type: "triage",
      });
      toast.success("Saved.");
      setEditRecord(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to save.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteRecord = async (record: ScreeningRecord) => {
    const confirmed = await showConfirm({
      title: "Delete Screening Record",
      message: `Delete screening ${record.screeningId} for ${record.name}?`,
      confirmText: "Delete",
      isDestructive: true,
    });
    if (!confirmed) return;

    const screeningDb = getScreeningDb();
    if (!screeningDb) return;
    try {
      await deleteDoc(doc(screeningDb, "preventive_screenings", record.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(record.id);
        return next;
      });
      toast.success(`Deleted ${record.screeningId}.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete.");
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    const confirmed = await showConfirm({
      title: "Bulk Delete Screenings",
      message: `Delete ${selectedIds.size} selected screening record(s)?`,
      confirmText: "Delete Selected",
      isDestructive: true,
    });
    if (!confirmed) return;

    const screeningDb = getScreeningDb();
    if (!screeningDb) return;
    try {
      await Promise.all(
        Array.from(selectedIds).map((id) =>
          deleteDoc(doc(screeningDb, "preventive_screenings", id))
        )
      );
      toast.success(`Deleted ${selectedIds.size} record(s).`);
      setSelectedIds(new Set());
    } catch (err: any) {
      toast.error(err?.message || "Bulk delete failed.");
    }
  };

  const handleSaveAnswersFromAdmin = async (
    record: ScreeningRecord,
    updatedAnswers: Record<string, ScreeningAnswerValue>
  ) => {
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;
    try {
      const evaluation = evaluateScreeningRisk(updatedAnswers);
      const nowIso = new Date().toISOString();
      const updatePayload = {
        answers: updatedAnswers,
        ...evaluation,
        updatedAt: nowIso,
      };
      await updateDoc(doc(screeningDb, "preventive_screenings", record.id), updatePayload);
      const updatedRecord: ScreeningRecord = { ...record, ...updatePayload };
      setViewRecord(updatedRecord);
      logUserActivity(userProfile?.email, {
        desc: `Master Admin updated Answer Sheet ${record.screeningId}`,
        type: "triage",
      });
      toast.success(`Updated answers for ${record.screeningId}.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update answers.");
    }
  };

  const handleExportCsv = () => {
    if (filteredRecords.length === 0) {
      toast.info("No records to export.");
      return;
    }
    const headers = [
      "Screening ID",
      "Date",
      "Type",
      "Relation",
      "Name",
      "Phone",
      "IP Number",
      "District",
      "Age",
      "Sex",
      "Channel",
      "Outcome",
      "Risk Level",
      "TB Flagged",
      "Anaemia Flagged",
      "NCD Flagged",
      "Care Status",
      "Referred Facility",
      "Remarks",
      "Screened By",
    ];
    const escapeCsv = (val: any) => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const rows = filteredRecords.map((r) => [
      r.screeningId,
      new Date(r.timestamp).toLocaleString("en-IN"),
      r.beneficiaryType,
      r.dependentRelation || "",
      r.name,
      r.phone,
      r.ipNumber,
      r.district,
      r.age,
      r.sex,
      r.channel,
      r.overallOutcome,
      r.riskLevel,
      r.tbRiskFlagged ? "Yes" : "No",
      r.anaemiaRiskFlagged ? "Yes" : "No",
      r.ncdRiskFlagged ? "Yes" : "No",
      r.careStatus,
      r.referredFacility || "",
      r.moRemarks || "",
      getScreenedByName(r),
    ]);
    const csv = [headers.map(escapeCsv).join(","), ...rows.map((r) => r.map(escapeCsv).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `preventive_screenings_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (authLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
        <span>Loading...</span>
      </div>
    );
  }

  if (!isMasterAdmin) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl border border-rose-200 flex items-center justify-center mb-4">
          <ShieldAlert className="w-7 h-7" />
        </div>
        <h2 className="text-lg font-bold text-slate-900 mb-2">Master Admin Access Required</h2>
        <button
          type="button"
          onClick={openLoginModal}
          className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-full space-y-6 pb-16 animate-in fade-in duration-200">
      {/* Clean Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Manage Preventive Screening
        </h1>

        <div className="flex items-center gap-2">
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={handleBulkDelete}
              className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete ({selectedIds.size})</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* KPI Cards (matching /appointment style) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => setOutcomeFilter("all")}
          className={`text-left bg-white border rounded-2xl p-4 flex items-center justify-between transition cursor-pointer ${
            outcomeFilter === "all" ? "border-emerald-500 ring-1 ring-emerald-500" : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div>
            <span className="text-xs font-semibold text-slate-500 block">Total Screened</span>
            <span className="text-2xl font-black text-slate-900 mt-0.5 block">{kpis.total}</span>
          </div>
          <Activity className="w-5 h-5 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setOutcomeFilter("screen_positive")}
          className={`text-left bg-white border rounded-2xl p-4 flex items-center justify-between transition cursor-pointer ${
            outcomeFilter === "screen_positive" ? "border-rose-500 ring-1 ring-rose-500" : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div>
            <span className="text-xs font-semibold text-slate-500 block">Screen-Positive</span>
            <span className="text-2xl font-black text-rose-600 mt-0.5 block">{kpis.positive}</span>
          </div>
          <AlertTriangle className="w-5 h-5 text-rose-400" />
        </button>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500 block">TB / Anaemia / NCD</span>
            <span className="text-2xl font-black text-slate-900 mt-0.5 block">
              {kpis.tb} <span className="text-slate-300 font-normal">/</span> {kpis.anaemia}{" "}
              <span className="text-slate-300 font-normal">/</span> {kpis.ncd}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500 block">Referral / Linked</span>
            <span className="text-2xl font-black text-emerald-600 mt-0.5 block">{kpis.linked}</span>
          </div>
          <Link2 className="w-5 h-5 text-emerald-500" />
        </div>
      </div>

      {/* Compact Single-Row Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3 flex flex-wrap items-center gap-2.5 shadow-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search ID, name, phone, IP..."
            className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as any)}
          className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
        >
          <option value="all">All Types</option>
          <option value="IP">IP</option>
          <option value="Dependent">Dependent</option>
        </select>

        <select
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value as any)}
          className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
        >
          <option value="all">All Domains</option>
          <option value="tb">TB Flagged</option>
          <option value="anaemia">Anaemia Flagged</option>
          <option value="ncd">NCD Flagged</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
        >
          <option value="all">All Statuses</option>
          {CARE_COORDINATION_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>

        <select
          value={districtFilter}
          onChange={(e) => setDistrictFilter(e.target.value)}
          className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
        >
          <option value="all">All Districts</option>
          {ASSAM_DISTRICTS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        {/* Date Filter: All Dates, Today (default), Tomorrow, Custom Pick Date */}
        <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-xl border border-slate-200 text-xs shadow-2xs">
          <button
            type="button"
            onClick={() => {
              setDateFilter("all");
              setCustomDate("");
            }}
            className={`px-3 py-1 rounded-lg font-bold transition cursor-pointer text-xs ${
              dateFilter === "all"
                ? "bg-white text-blue-600 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            All Dates
          </button>
          <button
            type="button"
            onClick={() => {
              setDateFilter("today");
              setCustomDate("");
            }}
            className={`px-3 py-1 rounded-lg font-bold transition cursor-pointer text-xs ${
              dateFilter === "today"
                ? "bg-white text-blue-600 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => {
              setDateFilter("tomorrow");
              setCustomDate("");
            }}
            className={`px-3 py-1 rounded-lg font-bold transition cursor-pointer text-xs ${
              dateFilter === "tomorrow"
                ? "bg-white text-blue-600 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Tomorrow
          </button>
          <div className="relative flex items-center">
            <input
              type="date"
              value={customDate}
              onClick={(e) => {
                try {
                  (e.target as any).showPicker?.();
                } catch (err: any) {}
              }}
              onChange={(e) => {
                const val = e.target.value;
                setCustomDate(val);
                setDateFilter(val ? "custom" : "all");
              }}
              className={`px-2 py-1 text-xs rounded-lg border outline-none cursor-pointer transition ${
                dateFilter === "custom"
                  ? "bg-white text-blue-600 border-blue-400 font-bold shadow-2xs"
                  : "bg-transparent text-slate-600 border-transparent hover:text-slate-900"
              }`}
              title="Pick specific date"
            />
          </div>
        </div>

        <span className="text-xs font-semibold text-slate-500 ml-auto px-2">
          Showing {filteredRecords.length} of {records.length}
        </span>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-14 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
            <span>Loading screenings...</span>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-14 text-center text-xs font-medium text-slate-500">
            No preventive screening records found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                  <th className="py-3 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={selectedIds.size > 0 && selectedIds.size === filteredRecords.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(new Set(filteredRecords.map((r) => r.id)));
                        } else {
                          setSelectedIds(new Set());
                        }
                      }}
                    />
                  </th>
                  <th className="py-3 px-3">ID</th>
                  <th className="py-3 px-3">Beneficiary</th>
                  <th className="py-3 px-3">District / Age / Sex</th>
                  <th className="py-3 px-3">Risk</th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Care Status</th>
                  <th className="py-3 px-3">Screened By</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {paginatedRecords.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(rec.id)}
                        onChange={(e) => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(rec.id);
                            else next.delete(rec.id);
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td className="py-3 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                      <div>{rec.screeningId}</div>
                      <div className="text-[10px] font-sans font-normal text-slate-400">
                        {new Date(rec.timestamp).toLocaleString("en-IN")}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-bold text-slate-900">
                        {rec.name}{" "}
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {rec.beneficiaryType}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {rec.phone} • IP: {rec.ipNumber}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-slate-800">{rec.district}</div>
                      <div className="text-[11px] text-slate-500">
                        {rec.age} yrs • {rec.sex}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      {rec.overallOutcome === "screen_positive" ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                          <AlertTriangle className="w-3 h-3" />
                          Positive
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                          <CheckCircle2 className="w-3 h-3" />
                          Negative
                        </span>
                      )}
                      <div className="flex items-center gap-1 mt-1 flex-wrap">
                        {rec.tbRiskFlagged && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                            TB ({rec.tbFlagCount})
                          </span>
                        )}
                        {rec.anaemiaRiskFlagged && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                            Anaemia ({rec.anaemiaFlagCount})
                          </span>
                        )}
                        {rec.ncdRiskFlagged && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                            NCD ({rec.ncdFlagCount})
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {(() => {
                        const sid = (rec.screeningId || "").trim().toUpperCase();
                        const isBooked = Boolean(
                          (sid && bookedScreeningIds.has(sid)) ||
                            (rec.referredFacility && rec.referredFacility.trim())
                        );
                        return isBooked ? (
                          <span
                            title="Screening + Booking"
                            className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-indigo-100 text-indigo-700 border border-indigo-200"
                          >
                            S+B
                          </span>
                        ) : (
                          <span
                            title="Only Screening"
                            className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200"
                          >
                            S
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-3 px-3">
                      <select
                        value={rec.careStatus || "screened"}
                        onChange={(e) =>
                          handleQuickStatusChange(rec, e.target.value as CareCoordinationStatus)
                        }
                        className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 cursor-pointer"
                      >
                        {CARE_COORDINATION_STATUSES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-3 text-[11px] text-slate-600">
                      <div className="font-medium text-slate-800">
                        {getScreenedByName(rec)}
                      </div>
                      <div className="text-[10px] text-slate-400">{rec.channel}</div>
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setViewRecord(rec)}
                          title="View Answer Sheet"
                          className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(rec)}
                          title="Edit Care Coordination"
                          className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRecord(rec)}
                          title="Delete"
                          className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50/50 text-xs">
                <span className="text-slate-500 font-medium">
                  Showing {(currentPage - 1) * ITEMS_PER_PAGE + 1}–
                  {Math.min(currentPage * ITEMS_PER_PAGE, filteredRecords.length)} of{" "}
                  {filteredRecords.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Previous
                  </button>
                  <span className="font-bold text-slate-700">
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <ScreeningAnswerSheetModal
        record={viewRecord}
        onClose={() => setViewRecord(null)}
        allowEditAnswers={true}
        onSaveAnswers={handleSaveAnswersFromAdmin}
      />

      {editRecord && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-lg w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Care Coordination — {editRecord.screeningId}
              </h3>
              <button
                type="button"
                onClick={() => setEditRecord(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Care Status
                </label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as CareCoordinationStatus)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800"
                >
                  {CARE_COORDINATION_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Referred Facility
                </label>
                <input
                  type="text"
                  value={editFacility}
                  onChange={(e) => setEditFacility(e.target.value)}
                  placeholder="ESIS Dispensary / TB Unit"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Remarks
                </label>
                <textarea
                  rows={3}
                  value={editRemarks}
                  onChange={(e) => setEditRemarks(e.target.value)}
                  placeholder="MO review / follow-up notes..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditRecord(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={handleSaveCoordination}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingEdit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>Save</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
