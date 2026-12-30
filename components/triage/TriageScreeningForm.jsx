"use client";

import React, { useEffect, useMemo, useState } from "react";
import { collection, addDoc, doc, updateDoc } from "firebase/firestore";
import { usePopup } from "@/context/PopupContext";
import { auth } from "@/lib/firebase";
import { logUserActivity } from "@/lib/activityLogger";
import { useStaffDirectory } from "@/lib/useStaffDirectory";
import {
  evaluateScreeningRisk,
  generateNextScreeningSerial,
  getScreeningDb,
  SCREENING_DOMAINS,
  SCREENING_QUESTIONS,
} from "@/lib/preventiveScreening";
import {
  UserCheck,
  Users,
  Send,
  Edit3,
  Loader2,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

export default function TriageScreeningForm({
  form,
  currentAgent,
  hasClinicalTriage = false,
  onScreeningSaved,
}) {
  const { toast } = usePopup();
  const { staffMap } = useStaffDirectory();

  const [beneficiaryType, setBeneficiaryType] = useState("");
  const [answers, setAnswers] = useState({});
  const [otherSymptoms, setOtherSymptoms] = useState("");
  const [consentObtained, setConsentObtained] = useState(true);
  const [activeDomainTab, setActiveDomainTab] = useState("all");
  const [submitting, setSubmitting] = useState(false);
  const [savedRecord, setSavedRecord] = useState(null);

  // Sync Age >= 30 automatically when Caller Intake age changes
  useEffect(() => {
    const rawAge = String(form?.age || "").trim();
    const numAge = Number(rawAge);
    setAnswers((prev) => {
      const next = { ...prev };
      if (rawAge !== "" && !Number.isNaN(numAge)) {
        next.ncd_age_30_plus = numAge >= 30 ? "yes" : "no";
      } else {
        delete next.ncd_age_30_plus;
      }
      return next;
    });
  }, [form?.age]);

  const liveEvaluation = useMemo(() => evaluateScreeningRisk(answers), [answers]);

  const answeredCount = useMemo(
    () => SCREENING_QUESTIONS.filter((q) => Boolean(answers[q.id])).length,
    [answers]
  );

  const visibleDomains = useMemo(
    () =>
      activeDomainTab === "all"
        ? SCREENING_DOMAINS
        : SCREENING_DOMAINS.filter((d) => d.key === activeDomainTab),
    [activeDomainTab]
  );

  const handleSetDomainAllNo = (domainKey) => {
    const rawAge = String(form?.age || "").trim();
    const numAge = Number(rawAge);
    setAnswers((prev) => {
      const next = { ...prev };
      SCREENING_QUESTIONS.filter((q) => q.domain === domainKey).forEach((q) => {
        if (q.id === "ncd_age_30_plus" && rawAge !== "" && !Number.isNaN(numAge)) {
          next[q.id] = numAge >= 30 ? "yes" : "no";
        } else {
          next[q.id] = "no";
        }
      });
      return next;
    });
  };

  const handleClearDomain = (domainKey) => {
    setAnswers((prev) => {
      const next = { ...prev };
      SCREENING_QUESTIONS.filter((q) => q.domain === domainKey).forEach((q) => {
        delete next[q.id];
      });
      return next;
    });
  };

  const handleSaveScreening = async () => {
    const cleanName = String(form?.caller_name || "").trim();
    const cleanPhone = String(form?.phone || "").replace(/\D/g, "");
    const cleanIp = String(form?.ip_number || "").replace(/\D/g, "");
    const cleanDistrict = String(form?.district || "").trim();
    const rawAge = String(form?.age || "").trim();
    const numAge = Number(rawAge);
    const cleanSex = String(form?.sex || "").trim();

    if (!beneficiaryType) {
      toast.error("Please select Beneficiary Type (IP or Dependent).");
      return;
    }
    if (!cleanName) {
      toast.error("Please enter Caller Name above.");
      return;
    }
    if (!cleanPhone || cleanPhone.length !== 10) {
      toast.error("Please enter a valid 10-digit Phone number above.");
      return;
    }
    if (!cleanDistrict) {
      toast.error("Please enter District above.");
      return;
    }
    if (!rawAge || Number.isNaN(numAge) || numAge < 0 || numAge > 120) {
      toast.error("Please enter Age above.");
      return;
    }
    if (!cleanSex) {
      toast.error("Please select Sex above.");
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

      const evaluation = evaluateScreeningRisk(answers);
      const nowIso = new Date().toISOString();
      const agentEmail = (currentAgent?.email || auth?.currentUser?.email || "").toLowerCase().trim();
      const agentPrefix = agentEmail.includes("@") ? agentEmail.split("@")[0] : agentEmail;
      const rawCurrentName = (currentAgent?.displayName || currentAgent?.name || "").trim();
      const resolvedFromMap =
        (agentEmail && staffMap[agentEmail]) ||
        (agentPrefix && staffMap[agentPrefix]) ||
        (rawCurrentName && staffMap[rawCurrentName.toLowerCase()]);
      const agentName =
        resolvedFromMap ||
        (rawCurrentName && !rawCurrentName.includes("@") ? rawCurrentName : "") ||
        agentPrefix ||
        "Agent";

      if (savedRecord?.id) {
        const updatePayload = {
          beneficiaryType,
          name: cleanName,
          phone: cleanPhone,
          ipNumber: cleanIp,
          district: cleanDistrict,
          age: numAge,
          sex: cleanSex,
          consentObtained: true,
          answers,
          otherSymptoms: otherSymptoms.trim(),
          ...evaluation,
          updatedAt: nowIso,
        };
        await updateDoc(doc(screeningDb, "preventive_screenings", savedRecord.id), updatePayload);
        const updatedRecord = { ...savedRecord, ...updatePayload };
        logUserActivity(agentEmail, {
          desc: `Updated Preventive Screening ${savedRecord.screeningId} via Triage for ${cleanName}`,
          type: "triage",
        });
        setSavedRecord(updatedRecord);
        toast.success(`Screening ${savedRecord.screeningId} answers updated!`);
        onScreeningSaved?.(updatedRecord);
      } else {
        const screeningId = await generateNextScreeningSerial(screeningDb);
        const timestamp = Date.now();

        const payload = {
          screeningId,
          beneficiaryType,
          dependentRelation: "",
          name: cleanName,
          phone: cleanPhone,
          ipNumber: cleanIp,
          district: cleanDistrict,
          age: numAge,
          sex: cleanSex,
          channel: "CCC Helpline",
          consentObtained: true,
          answers,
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
        const record = { id: docRef.id, ...payload };

        logUserActivity(agentEmail, {
          desc: `Completed Preventive Screening ${screeningId} via Triage (CCC Helpline) for ${cleanName}`,
          type: "triage",
        });

        setSavedRecord(record);
        toast.success(
          hasClinicalTriage
            ? `Screening ${screeningId} attached to Case Summary! Book appointment on the right.`
            : `Screening ${screeningId} saved! You can now book a Doctor-only OPD appointment on the right.`
        );
        onScreeningSaved?.(record);
      }
    } catch (err) {
      toast.error(err?.message || "Failed to save screening.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Beneficiary Type + Section Filter */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-700">Beneficiary Type *:</span>
            <button
              type="button"
              onClick={() => setBeneficiaryType("IP")}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                beneficiaryType === "IP"
                  ? "bg-emerald-600 text-white border-emerald-600"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              IP
            </button>
            <button
              type="button"
              onClick={() => setBeneficiaryType("Dependent")}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                beneficiaryType === "Dependent"
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Dependent
            </button>
          </div>

          <span className="text-xs font-semibold text-slate-500">
            {answeredCount} / {SCREENING_QUESTIONS.length} answered
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          {[
            { key: "all", label: "All (24)" },
            { key: "tb", label: `TB (${liveEvaluation.tbFlagCount})` },
            { key: "anaemia", label: `Anaemia (${liveEvaluation.anaemiaFlagCount})` },
            { key: "ncd", label: `NCD (${liveEvaluation.ncdFlagCount})` },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setActiveDomainTab(t.key)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeDomainTab === t.key
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Questions */}
      {visibleDomains.map((domain) => {
        const qs = SCREENING_QUESTIONS.filter((q) => q.domain === domain.key);
        const hasAnySelected = qs.some((q) => {
          const v = answers[q.id];
          return v === "yes" || v === "no" || v === "na";
        });

        return (
          <div
            key={domain.key}
            className="bg-white border border-slate-200 rounded-2xl overflow-hidden"
          >
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900">{domain.title}</h3>
              <button
                type="button"
                onClick={() =>
                  hasAnySelected ? handleClearDomain(domain.key) : handleSetDomainAllNo(domain.key)
                }
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition ${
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
                    className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/50"
                  >
                    <span className="text-xs font-medium text-slate-800 leading-snug">
                      <span className="text-slate-400 font-semibold mr-1.5">{idx + 1}.</span>
                      {q.question}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: "yes" }))}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          currentVal === "yes"
                            ? "bg-rose-600 text-white border-rose-600"
                            : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: "no" }))}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          currentVal === "no"
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        No
                      </button>
                      <button
                        type="button"
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: "na" }))}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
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
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-slate-900">D. Any Other Symptoms</h3>
          {otherSymptoms.trim() && (
            <button
              type="button"
              onClick={() => setOtherSymptoms("")}
              className="text-xs font-semibold px-2.5 py-1 rounded-lg border bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100 cursor-pointer transition"
            >
              Clear
            </button>
          )}
        </div>
        <div className="p-3.5">
          <textarea
            value={otherSymptoms}
            onChange={(e) => setOtherSymptoms(e.target.value)}
            rows={2}
            placeholder="Type any other symptoms or notes reported by the beneficiary..."
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 resize-y"
          />
        </div>
      </div>

      {/* Bottom Submit & Book Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-slate-700 font-medium cursor-pointer select-none">
          <input
            type="checkbox"
            checked={consentObtained}
            onChange={(e) => setConsentObtained(e.target.checked)}
            className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
          />
          <span>Verbal consent obtained</span>
        </label>

        <button
          type="button"
          disabled={submitting}
          onClick={handleSaveScreening}
          className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
        >
          {submitting ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : savedRecord ? (
            <Edit3 className="w-4 h-4" />
          ) : (
            <Send className="w-4 h-4" />
          )}
          <span>
            {submitting
              ? savedRecord
                ? "Updating..."
                : "Saving..."
              : savedRecord
                ? "Modify Screening Answers"
                : hasClinicalTriage
                  ? "Save Screening & Attach to Case"
                  : "Submit & Book Appointment"}
          </span>
        </button>
      </div>
    </div>
  );
}
