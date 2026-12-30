"use client";

import React, { useState, useEffect, useMemo } from "react";
import { useAuth } from "@/context/AuthContext";
import { usePopup } from "@/context/PopupContext";
import {
  collection,
  addDoc,
  updateDoc,
  doc,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
} from "firebase/firestore";
import { auth, getBookingDb } from "@/lib/firebase";
import { getCachedAppointments } from "@/lib/clientCache";
import { logUserActivity } from "@/lib/activityLogger";
import { useStaffDirectory } from "@/lib/useStaffDirectory";
import {
  ASSAM_DISTRICTS,
  BeneficiaryType,
  CARE_COORDINATION_STATUSES,
  CareCoordinationStatus,
  evaluateScreeningRisk,
  generateNextScreeningSerial,
  getScreeningDb,
  SCREENING_DOMAINS,
  SCREENING_QUESTIONS,
  ScreeningAnswerValue,
  ScreeningChannel,
  ScreeningRecord,
} from "@/lib/preventiveScreening";
import ScreeningAnswerSheetModal from "@/components/preventive/ScreeningAnswerSheetModal";
import { TriageResultPanel } from "@/components/triage/TriageResultPanel";
import {
  UserCheck,
  Users,
  FileText,
  Send,
  RotateCcw,
  Loader2,
  Search,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  X,
} from "lucide-react";

export default function PreventiveScreeningPage() {
  const { userProfile, isLoggedIn } = useAuth();
  const { toast } = usePopup();
  const { staffMap } = useStaffDirectory();

  const [activeTab, setActiveTab] = useState<"new" | "my" | "all">("new");
  const [activeDomainTab, setActiveDomainTab] = useState<"all" | "tb" | "anaemia" | "ncd">("all");

  // Beneficiary Intake State (nothing selected by default)
  const [beneficiaryType, setBeneficiaryType] = useState<BeneficiaryType | "">("");
  const [dependentRelation, setDependentRelation] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [ipNumber, setIpNumber] = useState("");
  const [district, setDistrict] = useState("");
  const [age, setAge] = useState("");
  const [sex, setSex] = useState<"Male" | "Female" | "Other" | "">("");
  const [channel, setChannel] = useState<ScreeningChannel | "">("");
  const [consentObtained, setConsentObtained] = useState(true);

  // Questions State (nothing selected by default)
  const [answers, setAnswers] = useState<Record<string, ScreeningAnswerValue>>({});
  const [otherSymptoms, setOtherSymptoms] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Answer Sheet Modal & Right-side Triage/Facility Panel State
  const [activeAnswerSheet, setActiveAnswerSheet] = useState<ScreeningRecord | null>(null);
  const [editingRecord, setEditingRecord] = useState<ScreeningRecord | null>(null);
  const [isEditMode, setIsEditMode] = useState(false);
  const [screeningResult, setScreeningResult] = useState<any>(null);
  const [screeningIntake, setScreeningIntake] = useState<any>(null);

  // History State
  const [myScreenings, setMyScreenings] = useState<ScreeningRecord[]>([]);
  const [allScreenings, setAllScreenings] = useState<ScreeningRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [agentFilter, setAgentFilter] = useState("all");
  const [bookedScreeningIds, setBookedScreeningIds] = useState<Set<string>>(new Set());
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "tomorrow" | "custom">("today");
  const [customDate, setCustomDate] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const HISTORY_PER_PAGE = 30;

  useEffect(() => {
    document.title = "Preventive Screening";
  }, []);

  // Track which screeningIds have an active booked appointment (for S vs S+B column)
  useEffect(() => {
    const bDb = getBookingDb();
    if (!bDb || !isLoggedIn) return;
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
  }, [isLoggedIn]);

  useEffect(() => {
    const numAge = Number(age);
    setAnswers((prev) => {
      const next = { ...prev };
      if (age.trim() !== "" && !Number.isNaN(numAge)) {
        next.ncd_age_30_plus = numAge >= 30 ? "yes" : "no";
      } else {
        delete next.ncd_age_30_plus;
      }
      return next;
    });
  }, [age]);

  useEffect(() => {
    const emailToQuery = (userProfile?.email || auth?.currentUser?.email || "").toLowerCase().trim();
    if (!isLoggedIn || !emailToQuery) return;
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;

    setLoadingHistory(true);
    // Single-field where without orderBy avoids requiring a Firestore composite index
    const q = query(
      collection(screeningDb, "preventive_screenings"),
      where("screenedByEmail", "==", emailToQuery)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ScreeningRecord[] = [];
        snap.forEach((d) => {
          list.push({ id: d.id, ...(d.data() as Omit<ScreeningRecord, "id">) });
        });
        list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setMyScreenings(list);
        setLoadingHistory(false);
      },
      (err) => {
        console.warn("My Answer Sheets listener error:", err);
        setLoadingHistory(false);
      }
    );

    return () => unsub();
  }, [isLoggedIn, userProfile?.email]);

  // Real-time listener for All Screenings
  useEffect(() => {
    if (!isLoggedIn) return;
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;

    setLoadingAll(true);
    const q = query(
      collection(screeningDb, "preventive_screenings"),
      orderBy("timestamp", "desc"),
      limit(500)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ScreeningRecord[] = [];
        snap.forEach((d) => {
          list.push({ id: d.id, ...(d.data() as Omit<ScreeningRecord, "id">) });
        });
        setAllScreenings(list);
        setLoadingAll(false);
      },
      () => {
        setLoadingAll(false);
      }
    );

    return () => unsub();
  }, [isLoggedIn]);

  const handleAgentStatusChange = async (rec: ScreeningRecord, newStatus: CareCoordinationStatus) => {
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;
    try {
      await updateDoc(doc(screeningDb, "preventive_screenings", rec.id), {
        careStatus: newStatus,
        updatedAt: new Date().toISOString(),
      });
      toast.success(`Updated ${rec.screeningId} status.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update status.");
    }
  };

  const liveEvaluation = useMemo(() => evaluateScreeningRisk(answers), [answers]);

  const answeredCount = useMemo(() => {
    return SCREENING_QUESTIONS.filter((q) => Boolean(answers[q.id])).length;
  }, [answers]);

  const handleSetAnswer = (qId: string, val: ScreeningAnswerValue) => {
    setAnswers((prev) => ({ ...prev, [qId]: val }));
  };

  const handleSetDomainAllNo = (domainKey: "tb" | "anaemia" | "ncd") => {
    setAnswers((prev) => {
      const next = { ...prev };
      SCREENING_QUESTIONS.filter((q) => q.domain === domainKey).forEach((q) => {
        if (q.id === "ncd_age_30_plus" && age.trim() !== "") {
          next[q.id] = Number(age) >= 30 ? "yes" : "no";
        } else {
          next[q.id] = "no";
        }
      });
      return next;
    });
  };

  const handleClearDomain = (domainKey: "tb" | "anaemia" | "ncd") => {
    setAnswers((prev) => {
      const next = { ...prev };
      SCREENING_QUESTIONS.filter((q) => q.domain === domainKey).forEach((q) => {
        delete next[q.id];
      });
      return next;
    });
  };

  const currentAgent = useMemo(
    () => ({
      name: userProfile?.name || userProfile?.email || "Agent",
      email: (userProfile?.email || auth?.currentUser?.email || "").toLowerCase().trim(),
      role: userProfile?.role || "Agent",
      isTestAccount: Boolean(userProfile?.isTestAccount),
    }),
    [userProfile]
  );

  const handleResetForm = () => {
    setEditingRecord(null);
    setIsEditMode(false);
    setBeneficiaryType("");
    setDependentRelation("");
    setName("");
    setPhone("");
    setIpNumber("");
    setDistrict("");
    setAge("");
    setSex("");
    setChannel("");
    setConsentObtained(true);
    setAnswers({});
    setOtherSymptoms("");
    setScreeningResult(null);
    setScreeningIntake(null);
  };

  const buildResultObj = (rec: ScreeningRecord) => {
    const flags = [
      rec.tbRiskFlagged ? `TB (${rec.tbFlagCount})` : null,
      rec.anaemiaRiskFlagged ? `Anaemia (${rec.anaemiaFlagCount})` : null,
      rec.ncdRiskFlagged ? `NCD (${rec.ncdFlagCount})` : null,
    ].filter(Boolean);
    const summaryShort = `${rec.screeningId} • ${
      rec.overallOutcome === "screen_positive" ? "Screen-Positive" : "Screen-Negative"
    }${flags.length ? ` (${flags.join(", ")})` : ""}`;
    const flaggedQuestions = SCREENING_QUESTIONS.filter(
      (q) => rec.answers?.[q.id] === q.riskAnswer
    ).map((q) => ({
      id: q.id,
      domain: q.domain,
      question: q.question,
      answer: rec.answers[q.id],
    }));
    const intakeObj = {
      caller_name: rec.name,
      phone: rec.phone,
      ip_number: rec.ipNumber,
      age: String(rec.age),
      sex: rec.sex,
      district: rec.district,
      call_type: "preventive_screening",
      isPreventiveScreening: true,
      hasScreeningSummary: true,
      screeningId: rec.screeningId,
      screeningData: {
        ...rec,
        flaggedQuestions,
      },
    };
    const cachedAppt = getCachedAppointments().find(
      (a: any) =>
        a &&
        a.status !== "cancelled" &&
        (a.screeningId === rec.screeningId ||
          a.case_ref === rec.screeningId ||
          a.caseRef === rec.screeningId)
    );
    setScreeningIntake(intakeObj);
    setScreeningResult((prev: any) => ({
      id: rec.screeningId,
      case_ref: rec.screeningId,
      case_id: rec.screeningId,
      isPreventiveScreening: true,
      hasScreeningSummary: true,
      screeningId: rec.screeningId,
      screeningSummaryShort: summaryShort,
      screeningData: intakeObj.screeningData,
      intake: intakeObj,
      booked_appointment:
        (prev?.case_ref === rec.screeningId ? prev?.booked_appointment : undefined) ||
        cachedAppt ||
        undefined,
      triage: {
        urgency_level: rec.overallOutcome === "screen_positive" ? "MODERATE" : "MILD",
        urgency_score: rec.overallOutcome === "screen_positive" ? 5 : 2,
      },
    }));

    // Also check Firestore dispensary_appointments in background so Modify Booking shows even after reload
    const bDb = getBookingDb();
    if (bDb && rec.screeningId && !cachedAppt) {
      getDocs(
        query(
          collection(bDb, "dispensary_appointments"),
          where("screeningId", "==", rec.screeningId),
          limit(5)
        )
      )
        .then((snap) => {
          const found = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) }))
            .find((a) => a.status !== "cancelled");
          if (found) {
            setScreeningResult((prev: any) =>
              prev && prev.case_ref === rec.screeningId && !prev.booked_appointment
                ? { ...prev, booked_appointment: found }
                : prev
            );
          }
        })
        .catch(() => {});
    }
  };

  const handleStartEdit = (rec: ScreeningRecord) => {
    setEditingRecord(rec);
    setIsEditMode(true);
    setBeneficiaryType(rec.beneficiaryType || "");
    setDependentRelation(rec.dependentRelation || "");
    setName(rec.name || "");
    setPhone(rec.phone || "");
    setIpNumber(rec.ipNumber || "");
    setDistrict(rec.district || "");
    setAge(rec.age !== undefined && rec.age !== null ? String(rec.age) : "");
    setSex(rec.sex || "");
    setChannel(rec.channel || "");
    setConsentObtained(rec.consentObtained !== false);
    setAnswers({ ...(rec.answers || {}) });
    setOtherSymptoms(rec.otherSymptoms || "");
    setActiveDomainTab("all");
    buildResultObj(rec);
    setActiveTab("new");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const cleanName = name.trim();
    const cleanPhone = phone.replace(/\D/g, "");
    const cleanIp = ipNumber.replace(/\D/g, "");
    const numAge = Number(age);

    if (!beneficiaryType) {
      toast.error("Please select Beneficiary Type (IP or Dependent).");
      return;
    }
    if (!cleanName) {
      toast.error("Please enter full name.");
      return;
    }
    if (cleanPhone.length !== 10) {
      toast.error("Please enter a valid 10-digit phone number.");
      return;
    }
    if (cleanIp.length < 10) {
      toast.error("Please enter a valid 10-digit IP number.");
      return;
    }
    if (!district) {
      toast.error("Please select a district.");
      return;
    }
    if (!age.trim() || Number.isNaN(numAge) || numAge < 0 || numAge > 120) {
      toast.error("Please enter a valid age.");
      return;
    }
    if (!sex) {
      toast.error("Please select sex.");
      return;
    }
    if (!channel) {
      toast.error("Please select a channel.");
      return;
    }

    const unanswered = SCREENING_QUESTIONS.filter((q) => !answers[q.id]);
    if (unanswered.length > 0) {
      toast.error(`Please answer all screening questions (${unanswered.length} remaining).`);
      return;
    }
    if (!consentObtained) {
      toast.error("Please confirm verbal consent.");
      return;
    }

    setSubmitting(true);
    try {
      const screeningDb = getScreeningDb();
      if (!screeningDb) throw new Error("Database not initialized.");

      const finalAnswers: Record<string, ScreeningAnswerValue> = { ...answers };
      if (sex !== "Female") {
        finalAnswers.an_female_risk = "na";
      }

      const evaluation = evaluateScreeningRisk(finalAnswers);
      const nowIso = new Date().toISOString();
      const agentEmail = (userProfile?.email || auth?.currentUser?.email || "").toLowerCase().trim();
      const agentPrefix = agentEmail.includes("@") ? agentEmail.split("@")[0] : agentEmail;
      const agentName =
        userProfile?.name ||
        staffMap[agentEmail] ||
        staffMap[agentPrefix] ||
        agentPrefix ||
        "Agent";

      if (editingRecord) {
        const updatePayload = {
          beneficiaryType,
          dependentRelation: "",
          name: cleanName,
          phone: cleanPhone,
          ipNumber: cleanIp,
          district: district.trim(),
          age: numAge,
          sex,
          channel,
          consentObtained,
          answers: finalAnswers,
          otherSymptoms: otherSymptoms.trim(),
          ...evaluation,
          updatedAt: nowIso,
        };

        await updateDoc(doc(screeningDb, "preventive_screenings", editingRecord.id), updatePayload);
        const updatedRecord: ScreeningRecord = { ...editingRecord, ...updatePayload };
        setMyScreenings((prev) =>
          prev.map((item) => (item.id === editingRecord.id ? updatedRecord : item))
        );

        logUserActivity(agentEmail, {
          desc: `Updated Preventive Screening ${editingRecord.screeningId} for ${cleanName}`,
          type: "triage",
        });

        toast.success(`Answer Sheet ${editingRecord.screeningId} updated.`);
        buildResultObj(updatedRecord);
        setEditingRecord(updatedRecord);
      } else {
        const screeningId = await generateNextScreeningSerial(screeningDb);
        const timestamp = Date.now();

        const payload: Omit<ScreeningRecord, "id"> = {
          screeningId,
          beneficiaryType,
          dependentRelation: "",
          name: cleanName,
          phone: cleanPhone,
          ipNumber: cleanIp,
          district: district.trim(),
          age: numAge,
          sex,
          channel,
          consentObtained,
          answers: finalAnswers,
          otherSymptoms: otherSymptoms.trim(),
          ...evaluation,
          careStatus: "screened",
          moRemarks: "",
          referredFacility: "",
          screenedByName: agentName,
          screenedByEmail: agentEmail,
          createdAt: nowIso,
          updatedAt: nowIso,
          timestamp,
        };

        const docRef = await addDoc(collection(screeningDb, "preventive_screenings"), payload);
        const createdRecord: ScreeningRecord = { id: docRef.id, ...payload };
        setMyScreenings((prev) => [createdRecord, ...prev.filter((r) => r.id !== docRef.id)]);

        logUserActivity(agentEmail, {
          desc: `Completed Preventive Screening ${screeningId} for ${cleanName} (${beneficiaryType})`,
          type: "triage",
        });

        toast.success(`Screening ${screeningId} saved! You can now book an appointment on the right.`);
        setIsEditMode(false);
        setEditingRecord(createdRecord);
        buildResultObj(createdRecord);
      }
    } catch (err: any) {
      toast.error(
        err?.code === "permission-denied"
          ? "Permission denied for preventive_screenings. Update Firestore rules."
          : err?.message || "Failed to submit screening."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const normalizeAgentName = (rec: ScreeningRecord) => {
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

  const activeListSource = activeTab === "all" ? allScreenings : myScreenings;
  const uniqueAgents = useMemo(() => {
    const map = new Map<string, string>();
    activeListSource.forEach((r) => {
      const display = normalizeAgentName(r);
      const key = display.toLowerCase();
      if (display && !map.has(key)) {
        map.set(key, display);
      }
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [activeListSource, staffMap]);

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

  const filteredHistory = useMemo(() => {
    let list = activeListSource;
    if (dateFilter === "today") {
      list = list.filter((r) => getRecordLocalDate(r) === todayDateStr);
    } else if (dateFilter === "tomorrow") {
      list = list.filter((r) => getRecordLocalDate(r) === tomorrowDateStr);
    } else if (dateFilter === "custom" && customDate) {
      list = list.filter((r) => getRecordLocalDate(r) === customDate);
    }
    if (agentFilter !== "all") {
      list = list.filter(
        (r) => normalizeAgentName(r).toLowerCase() === agentFilter.toLowerCase()
      );
    }
    if (!historySearch.trim()) return list;
    const q = historySearch.toLowerCase().trim();
    return list.filter(
      (r) =>
        r.screeningId?.toLowerCase().includes(q) ||
        r.name?.toLowerCase().includes(q) ||
        r.phone?.includes(q) ||
        r.ipNumber?.includes(q) ||
        r.district?.toLowerCase().includes(q) ||
        normalizeAgentName(r).toLowerCase().includes(q)
    );
  }, [activeListSource, dateFilter, customDate, todayDateStr, tomorrowDateStr, agentFilter, historySearch]);

  useEffect(() => {
    setHistoryPage(1);
  }, [historySearch, agentFilter, dateFilter, customDate, activeTab]);

  const totalHistoryPages = Math.max(1, Math.ceil(filteredHistory.length / HISTORY_PER_PAGE));
  const paginatedHistory = useMemo(() => {
    const start = (historyPage - 1) * HISTORY_PER_PAGE;
    return filteredHistory.slice(start, start + HISTORY_PER_PAGE);
  }, [filteredHistory, historyPage]);

  const visibleDomains = useMemo(
    () =>
      activeDomainTab === "all"
        ? SCREENING_DOMAINS
        : SCREENING_DOMAINS.filter((d) => d.key === activeDomainTab),
    [activeDomainTab]
  );

  return (
    <div className="w-full max-w-full space-y-6 pb-16 animate-in fade-in duration-200">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Preventive Screening
        </h1>

        <div className="inline-flex items-center bg-white border border-slate-200 rounded-xl p-1 shadow-xs self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab("new")}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "new"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            New Screening
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("my")}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "my"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            My Screening ({myScreenings.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("all")}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "all"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            All Screening ({allScreenings.length})
          </button>
        </div>
      </div>

      {activeTab === "new" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] w-full max-w-full items-start">
          {/* LEFT COLUMN: Beneficiary Details + Screening Questions */}
          <form onSubmit={handleSubmit} className="space-y-5 min-w-0">
          {isEditMode && editingRecord && (
            <div className="bg-blue-50 border border-blue-200 rounded-2xl px-4 py-3 flex items-center justify-between gap-3">
              <div className="text-xs font-bold text-blue-900">
                Editing Answer Sheet{" "}
                <span className="font-mono px-2 py-0.5 rounded bg-blue-600 text-white ml-1">
                  {editingRecord.screeningId}
                </span>
              </div>
              <button
                type="button"
                onClick={handleResetForm}
                className="text-xs font-bold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Cancel Edit
              </button>
            </div>
          )}
          {/* TOP: Beneficiary Details Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-sm font-bold text-slate-900">Beneficiary Details</h2>
              <button
                type="button"
                onClick={handleResetForm}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* 1. IP or Dependent */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Beneficiary Type *
                </label>
                <select
                  required
                  value={beneficiaryType}
                  onChange={(e) => setBeneficiaryType(e.target.value as BeneficiaryType | "")}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Type</option>
                  <option value="IP">IP</option>
                  <option value="Dependent">Dependent</option>
                </select>
              </div>

              {/* 2. Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Enter full name"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* 3. Phone No */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Phone Number *
                </label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="10-digit mobile number"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* 4. IP No */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  IP Number *
                </label>
                <input
                  type="text"
                  required
                  maxLength={17}
                  value={ipNumber}
                  onChange={(e) => setIpNumber(e.target.value.replace(/\D/g, ""))}
                  placeholder="10-digit ESIC IP number"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* 5. District */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  District *
                </label>
                <select
                  required
                  value={district}
                  onChange={(e) => setDistrict(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select District</option>
                  {ASSAM_DISTRICTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              {/* 6. Age */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Age *
                </label>
                <input
                  type="number"
                  required
                  min={0}
                  max={120}
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  placeholder="Years"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* 7. Sex */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Sex *
                </label>
                <select
                  required
                  value={sex}
                  onChange={(e) => setSex(e.target.value as "Male" | "Female" | "Other" | "")}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Sex</option>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              {/* Channel */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Channel *
                </label>
                <select
                  required
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as ScreeningChannel | "")}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Channel</option>
                  <option value="CCC Helpline">CCC Helpline</option>
                  <option value="ESIS Dispensary OPD">ESIS Dispensary OPD</option>
                  <option value="Workplace Outreach">Workplace Outreach</option>
                </select>
              </div>
            </div>
          </div>

          {/* BELOW: Screening Questions */}
          <div className="space-y-4">
            {/* Section Tabs & Answered Count */}
            <div className="bg-white border border-slate-200 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2 shadow-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { key: "all", label: "All Sections (24)" },
                  { key: "tb", label: `TB (${liveEvaluation.tbFlagCount})` },
                  { key: "anaemia", label: `Anaemia (${liveEvaluation.anaemiaFlagCount})` },
                  { key: "ncd", label: `NCD (${liveEvaluation.ncdFlagCount})` },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setActiveDomainTab(t.key as any)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                      activeDomainTab === t.key
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <span className="text-xs font-semibold text-slate-500 px-2">
                {answeredCount} / {SCREENING_QUESTIONS.length} answered
              </span>
            </div>

            {visibleDomains.map((domain) => {
              const qs = SCREENING_QUESTIONS.filter((q) => q.domain === domain.key);
              const hasAnySelected = qs.some((q) => {
                const val = answers[q.id];
                return val === "yes" || val === "no" || val === "na";
              });
              return (
                <div
                  key={domain.key}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs"
                >
                  <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{domain.title}</h3>
                    <button
                      type="button"
                      onClick={() =>
                        hasAnySelected
                          ? handleClearDomain(domain.key)
                          : handleSetDomainAllNo(domain.key)
                      }
                      className={`text-xs font-semibold px-3 py-1 rounded-lg border cursor-pointer transition ${
                        hasAnySelected
                          ? "bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {hasAnySelected ? "Clear" : "Mark All No"}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {qs.map((q, idx) => {
                      const currentVal = answers[q.id];

                      return (
                        <div
                          key={q.id}
                          className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/50 transition"
                        >
                          <span className="text-xs font-medium text-slate-800 leading-snug">
                            <span className="text-slate-400 font-semibold mr-1.5">{idx + 1}.</span>
                            {q.question}
                          </span>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleSetAnswer(q.id, "yes")}
                              className={`px-4 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                                currentVal === "yes"
                                  ? "bg-rose-600 text-white border-rose-600"
                                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                              }`}
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSetAnswer(q.id, "no")}
                              className={`px-4 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                                currentVal === "no"
                                  ? "bg-emerald-600 text-white border-emerald-600"
                                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                              }`}
                            >
                              No
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSetAnswer(q.id, "na")}
                              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                                currentVal === "na"
                                  ? "bg-slate-700 text-white border-slate-700"
                                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                              }`}
                            >
                              N/A
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* D. Any Other Symptoms */}
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
              <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">D. Any Other Symptoms</h3>
                {otherSymptoms.trim() && (
                  <button
                    type="button"
                    onClick={() => setOtherSymptoms("")}
                    className="text-xs font-semibold px-3 py-1 rounded-lg border bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100 cursor-pointer transition"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="p-4">
                <textarea
                  value={otherSymptoms}
                  onChange={(e) => setOtherSymptoms(e.target.value)}
                  rows={3}
                  placeholder="Type any other symptoms, complaints, or clinical notes reported by the beneficiary..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 resize-y"
                />
              </div>
            </div>

            {/* Bottom Submit Bar */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-700 font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={consentObtained}
                    onChange={(e) => setConsentObtained(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Verbal consent obtained</span>
                </label>

                <span
                  className={`font-bold px-2.5 py-0.5 rounded-full text-[11px] ${
                    liveEvaluation.overallOutcome === "screen_positive"
                      ? "bg-rose-100 text-rose-700"
                      : "bg-emerald-100 text-emerald-700"
                  }`}
                >
                  {liveEvaluation.overallOutcome === "screen_positive"
                    ? `Screen-Positive (${liveEvaluation.tbFlagCount + liveEvaluation.anaemiaFlagCount + liveEvaluation.ncdFlagCount} flagged)`
                    : "Screen-Negative"}
                </span>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : editingRecord || screeningResult ? (
                  <Edit3 className="w-4 h-4" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span>
                  {submitting
                    ? editingRecord || screeningResult
                      ? "Updating..."
                      : "Submitting..."
                    : editingRecord || screeningResult
                      ? "Modify Screening Answers"
                      : "Submit & Show Facilities"}
                </span>
              </button>
            </div>
          </div>
          </form>

          {/* RIGHT COLUMN: Screening Outcome & Available Facilities for Booking */}
          <div className="w-full min-w-0 space-y-4">
            {screeningResult?.screeningData && (
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      Screening Outcome
                    </span>
                    <span
                      className={`text-xs font-extrabold ${
                        screeningResult.screeningData.overallOutcome === "screen_positive"
                          ? "text-rose-600"
                          : "text-emerald-600"
                      }`}
                    >
                      {screeningResult.screeningData.overallOutcome === "screen_positive"
                        ? `SCREEN-POSITIVE (${screeningResult.screeningData.riskLevel})`
                        : "SCREEN-NEGATIVE"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveAnswerSheet(screeningResult.screeningData)}
                    className="text-xs font-bold px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 cursor-pointer transition"
                  >
                    View Answer Sheet
                  </button>
                </div>
                {(() => {
                  const SHORT_LABELS: Record<string, string> = {
                    tb_cough_2w: "Cough >2 wks",
                    tb_hemoptysis: "Blood in sputum",
                    tb_breathless: "Shortness of breath",
                    tb_chest_pain: "Chest pain",
                    tb_fever: "Fever",
                    tb_night_sweats: "Night sweats",
                    tb_weight_loss: "Weight loss",
                    tb_appetite_loss: "Loss of appetite",
                    tb_fatigue: "Fatigue",
                    tb_neck_swelling: "Neck swelling",
                    tb_history_contact: "Past TB / contact",
                    an_tiredness: "Tiredness / weakness",
                    an_palpitations: "Breathlessness / palpitations",
                    an_paleness: "Pale skin / eyelids",
                    an_female_risk: "Menstrual / maternal risk",
                    an_low_animal_diet: "Low animal-food diet",
                    ncd_age_30_plus: "Age ≥ 30 yrs",
                    ncd_tobacco: "Tobacco use",
                    ncd_alcohol: "Weekly alcohol",
                    ncd_physical_activity: "Low physical activity",
                    ncd_family_history: "Family history",
                    ncd_known_dx: "Known HTN / Diabetes",
                    ncd_on_meds: "On HTN/DM/Heart meds",
                    ncd_warning_signs: "Warning signs",
                  };
                  const sd = screeningResult.screeningData;
                  const flagged = Array.isArray(sd.flaggedQuestions) ? sd.flaggedQuestions : [];
                  const byDomain = (d: string) =>
                    flagged
                      .filter((f: any) => f.domain === d)
                      .map((f: any) => SHORT_LABELS[f.id] || f.question)
                      .join(", ");
                  const tbList = byDomain("tb");
                  const anList = byDomain("anaemia");
                  const ncdList = byDomain("ncd");

                  return (
                    <div className="space-y-0.5 text-[11px] text-slate-700 leading-snug">
                      <div>
                        <strong className="text-slate-900">TB:</strong>{" "}
                        {sd.tbRiskFlagged ? (
                          <span className="text-rose-700 font-medium">
                            Flagged ({sd.tbFlagCount}){tbList ? ` — ${tbList}` : ""}
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">No risk</span>
                        )}
                      </div>
                      <div>
                        <strong className="text-slate-900">Anaemia:</strong>{" "}
                        {sd.anaemiaRiskFlagged ? (
                          <span className="text-amber-800 font-medium">
                            Flagged ({sd.anaemiaFlagCount}){anList ? ` — ${anList}` : ""}
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">No risk</span>
                        )}
                      </div>
                      <div>
                        <strong className="text-slate-900">NCD:</strong>{" "}
                        {sd.ncdRiskFlagged ? (
                          <span className="text-blue-800 font-medium">
                            Flagged ({sd.ncdFlagCount}){ncdList ? ` — ${ncdList}` : ""}
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">Low risk</span>
                        )}
                      </div>
                      {sd.otherSymptoms && String(sd.otherSymptoms).trim() && (
                        <div>
                          <strong className="text-slate-900">Other Symptoms:</strong>{" "}
                          <span className="text-slate-700 font-medium">{sd.otherSymptoms}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {!screeningResult ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-xs min-h-[580px] flex flex-col items-center justify-center space-y-2.5">
                <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  Screening output appears here
                </h3>
                <p className="text-xs text-slate-500 max-w-xs leading-relaxed">
                  Fill beneficiary details and screening questions on the left, then submit to view the screening outcome and available facilities.
                </p>
              </div>
            ) : (
              <TriageResultPanel
                key={screeningResult?.case_ref || "none"}
                result={screeningResult}
                loading={false}
                callerIntake={screeningIntake || {}}
                currentAgent={currentAgent}
                isFreshTriage={!screeningResult?.booked_appointment}
                hideTopScreeningSummary={true}
                caseRef={screeningResult?.case_ref || ""}
                onUpdatePincode={() => {}}
                onUpdateLocation={() => {}}
                onRunTriageWithPincode={() => {}}
                onDirectiveChange={() => {}}
                onForwardSuccess={(statusData: any) => {
                  if (statusData) {
                    setScreeningResult((prev: any) =>
                      prev
                        ? {
                            ...prev,
                            is_forwarded: true,
                            forwarded_at: statusData?.timestamp || new Date().toISOString(),
                            dispatch_id: statusData?.dispatchId,
                            forwarded_to: statusData?.teamName,
                            forwarded_facility_name: statusData?.facilityName || statusData?.teamName,
                            forwarded_short_name: statusData?.shortName,
                            status: "forwarded",
                            dispatch_info: statusData,
                          }
                        : prev
                    );
                  }
                }}
                onStartScreening={() => {}}
                onAppointmentBooked={(bookingData: any) => {
                  if (bookingData) {
                    setScreeningResult((prev: any) =>
                      prev
                        ? {
                            ...prev,
                            is_fresh_triage: false,
                            booked_appointment: bookingData,
                          }
                        : prev
                    );
                  }
                }}
              />
            )}
          </div>
        </div>
      ) : (
        /* My Screening / All Screening Tab */
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-slate-900">
              {activeTab === "all" ? "All Preventive Screenings" : "My Screenings"}
            </h2>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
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
              <div className="relative flex-1 sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search ID, name, phone, IP..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
              >
                <option value="all">All Agents</option>
                {uniqueAgents.map((ag) => (
                  <option key={ag} value={ag}>
                    {ag}
                  </option>
                ))}
              </select>
              <span className="text-xs font-semibold text-slate-500 whitespace-nowrap px-1">
                Showing {filteredHistory.length} of {activeListSource.length}
              </span>
            </div>
          </div>

          {(activeTab === "all" ? loadingAll : loadingHistory) ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              <span>Loading screenings...</span>
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <FileText className="w-9 h-9 text-slate-300 mx-auto" />
              <p className="text-xs font-medium text-slate-500">No screenings submitted yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-bold uppercase text-slate-400">
                    <th className="py-2.5 px-3">ID</th>
                    <th className="py-2.5 px-3">Beneficiary</th>
                    <th className="py-2.5 px-3">District / Age / Sex</th>
                    <th className="py-2.5 px-3">Outcome</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Screened By</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {paginatedHistory.map((rec) => {
                    const statusMeta =
                      CARE_COORDINATION_STATUSES.find((s) => s.value === rec.careStatus) ||
                      CARE_COORDINATION_STATUSES[0];
                    return (
                      <tr key={rec.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                          <div>{rec.screeningId}</div>
                          <div className="text-[10px] font-sans font-normal text-slate-400">
                            {new Date(rec.timestamp).toLocaleString("en-IN", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900">
                            {rec.name}{" "}
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                              {rec.beneficiaryType}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {rec.phone} • IP: {rec.ipNumber}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-700">
                          <div className="font-medium">{rec.district}</div>
                          <div className="text-[11px] text-slate-500">
                            {rec.age} yrs • {rec.sex}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          {rec.overallOutcome === "screen_positive" ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                              <AlertTriangle className="w-3 h-3" />
                              Screen-Positive
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                              <CheckCircle2 className="w-3 h-3" />
                              Screen-Negative
                            </span>
                          )}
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
                              handleAgentStatusChange(rec, e.target.value as CareCoordinationStatus)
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
                          <div className="font-medium text-slate-800">{normalizeAgentName(rec)}</div>
                          <div className="text-[10px] text-slate-400">{rec.channel}</div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {activeTab === "my" && (
                              <button
                                type="button"
                                onClick={() => handleStartEdit(rec)}
                                className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold cursor-pointer transition inline-flex items-center gap-1"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                Edit
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setActiveAnswerSheet(rec)}
                              className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold cursor-pointer transition"
                            >
                              View Sheet
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {totalHistoryPages > 1 && (
                <div className="flex items-center justify-between pt-4 border-t border-slate-100 text-xs">
                  <span className="text-slate-500 font-medium">
                    Showing {(historyPage - 1) * HISTORY_PER_PAGE + 1}–
                    {Math.min(historyPage * HISTORY_PER_PAGE, filteredHistory.length)} of{" "}
                    {filteredHistory.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={historyPage <= 1}
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      Previous
                    </button>
                    <span className="font-bold text-slate-700">
                      Page {historyPage} of {totalHistoryPages}
                    </span>
                    <button
                      type="button"
                      disabled={historyPage >= totalHistoryPages}
                      onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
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
      )}

      <ScreeningAnswerSheetModal
        record={activeAnswerSheet}
        onClose={() => setActiveAnswerSheet(null)}
        onCopySuccess={() => toast.success("Answer Sheet copied.")}
      />
    </div>
  );
}
