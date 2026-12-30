"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  SCREENING_DOMAINS,
  SCREENING_QUESTIONS,
  ScreeningAnswerValue,
  ScreeningRecord,
  evaluateScreeningRisk,
} from "@/lib/preventiveScreening";
import { useStaffDirectory } from "@/lib/useStaffDirectory";
import {
  X,
  CheckCircle2,
  AlertTriangle,
  User,
  Phone,
  CreditCard,
  MapPin,
  CalendarClock,
  Edit3,
  Save,
  Loader2,
} from "lucide-react";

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

interface Props {
  record: ScreeningRecord | null;
  onClose: () => void;
  onCopySuccess?: () => void;
  allowEditAnswers?: boolean;
  onSaveAnswers?: (
    record: ScreeningRecord,
    updatedAnswers: Record<string, ScreeningAnswerValue>
  ) => Promise<void>;
}

export default function ScreeningAnswerSheetModal({
  record,
  onClose,
  allowEditAnswers = false,
  onSaveAnswers,
}: Props) {
  const { staffMap } = useStaffDirectory();
  const [isEditingAnswers, setIsEditingAnswers] = useState(false);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, ScreeningAnswerValue>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (record) {
      setDraftAnswers({ ...(record.answers || {}) });
      setIsEditingAnswers(false);
    }
  }, [record]);

  const activeAnswers = useMemo(
    () => (isEditingAnswers ? draftAnswers : record?.answers || {}),
    [isEditingAnswers, draftAnswers, record?.answers]
  );

  const activeEvaluation = useMemo(() => {
    if (!record) return null;
    if (!isEditingAnswers) {
      return {
        tbRiskFlagged: record.tbRiskFlagged,
        anaemiaRiskFlagged: record.anaemiaRiskFlagged,
        ncdRiskFlagged: record.ncdRiskFlagged,
        tbFlagCount: record.tbFlagCount,
        anaemiaFlagCount: record.anaemiaFlagCount,
        ncdFlagCount: record.ncdFlagCount,
        urgentEscalation: record.urgentEscalation,
        overallOutcome: record.overallOutcome,
        riskLevel: record.riskLevel,
      };
    }
    return evaluateScreeningRisk(draftAnswers);
  }, [record, isEditingAnswers, draftAnswers]);

  const domainFlagText = useMemo(() => {
    const byDomain = (d: "tb" | "anaemia" | "ncd") =>
      SCREENING_QUESTIONS.filter(
        (q) => q.domain === d && activeAnswers[q.id] === q.riskAnswer
      )
        .map((q) => SHORT_LABELS[q.id] || q.question)
        .join(", ");
    return {
      tb: byDomain("tb"),
      anaemia: byDomain("anaemia"),
      ncd: byDomain("ncd"),
    };
  }, [activeAnswers]);

  if (!record || !activeEvaluation) return null;

  const isPositive = activeEvaluation.overallOutcome === "screen_positive";

  const handleSave = async () => {
    if (!onSaveAnswers) return;
    setSaving(true);
    try {
      await onSaveAnswers(record, draftAnswers);
      setIsEditingAnswers(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white border border-slate-200 rounded-3xl shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Clean Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 ${
                isPositive
                  ? "bg-rose-50 text-rose-600 border-rose-200"
                  : "bg-emerald-50 text-emerald-600 border-emerald-200"
              }`}
            >
              {isPositive ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <CheckCircle2 className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                Preventive Screening Answer Sheet
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                {new Date(record.timestamp || Date.now()).toLocaleString("en-IN")} •{" "}
                {record.channel} • Screened by{" "}
                <span className="font-semibold text-slate-700">
                  {(() => {
                    const email = (record.screenedByEmail || "").toLowerCase().trim();
                    const emailPrefix = email.includes("@") ? email.split("@")[0] : email;
                    const rawName = (record.screenedByName || "").trim();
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
                  })()}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="text-right">
              <span className="text-[10px] font-bold uppercase text-slate-400 block leading-none">
                Screening ID
              </span>
              <span className="text-xs font-mono font-extrabold text-slate-900 tracking-wide">
                {record.screeningId}
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer transition"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
          {/* Improved Beneficiary Details Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 bg-slate-50/80 border border-slate-200 rounded-2xl p-4">
            <div className="flex items-start gap-2.5 col-span-2 lg:col-span-2">
              <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                <User className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Beneficiary • {record.beneficiaryType}
                </span>
                <span className="text-sm font-bold text-slate-900 block truncate">
                  {record.name}
                </span>
                <span className="text-xs text-slate-600 font-medium">
                  {record.age} yrs • {record.sex}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2">
              <Phone className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Phone
                </span>
                <span className="text-xs font-mono font-bold text-slate-900 block mt-0.5">
                  {record.phone}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2">
              <CreditCard className="w-4 h-4 text-indigo-600 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  IP No & District
                </span>
                <span className="text-xs font-mono font-bold text-slate-900 block mt-0.5">
                  {record.ipNumber || "N/A"}
                </span>
                <span className="text-[11px] text-slate-600 flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                  <span className="truncate">{record.district}</span>
                </span>
              </div>
            </div>

            <div className="flex flex-col justify-center lg:items-end col-span-2 lg:col-span-1 border-t lg:border-t-0 pt-2 lg:pt-0 border-slate-200">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                Outcome
              </span>
              <span
                className={`text-xs font-extrabold tracking-wide ${
                  isPositive ? "text-rose-600" : "text-emerald-600"
                }`}
              >
                {isPositive
                  ? `SCREEN-POSITIVE (${activeEvaluation.riskLevel})`
                  : "SCREEN-NEGATIVE"}
              </span>
            </div>
          </div>

          {/* Flat 3-Line Screening Summary (matching Case Summary modal) */}
          <div className="space-y-2 border-b border-slate-200 pb-4">
            <ul className="space-y-1.5 text-xs">
              <li className="flex items-baseline gap-2">
                <span className="font-bold text-slate-800 shrink-0">• TB (NTEP):</span>
                <span
                  className={`font-semibold ${
                    activeEvaluation.tbRiskFlagged ? "text-rose-600" : "text-emerald-700"
                  }`}
                >
                  {activeEvaluation.tbRiskFlagged
                    ? `Risk-Flagged (${activeEvaluation.tbFlagCount})${domainFlagText.tb ? ` — ${domainFlagText.tb}` : ""}`
                    : "No Risk"}
                </span>
              </li>

              <li className="flex items-baseline gap-2">
                <span className="font-bold text-slate-800 shrink-0">• Anaemia:</span>
                <span
                  className={`font-semibold ${
                    activeEvaluation.anaemiaRiskFlagged ? "text-amber-700" : "text-emerald-700"
                  }`}
                >
                  {activeEvaluation.anaemiaRiskFlagged
                    ? `Risk-Flagged (${activeEvaluation.anaemiaFlagCount})${domainFlagText.anaemia ? ` — ${domainFlagText.anaemia}` : ""}`
                    : "No Risk"}
                </span>
              </li>

              <li className="flex items-baseline gap-2">
                <span className="font-bold text-slate-800 shrink-0">• NCD (NP-NCD):</span>
                <span
                  className={`font-semibold ${
                    activeEvaluation.ncdRiskFlagged ? "text-blue-700" : "text-emerald-700"
                  }`}
                >
                  {activeEvaluation.ncdRiskFlagged
                    ? `Risk-Flagged (${activeEvaluation.ncdFlagCount})${domainFlagText.ncd ? ` — ${domainFlagText.ncd}` : ""}`
                    : "Low Risk"}
                </span>
              </li>

              {record.otherSymptoms && String(record.otherSymptoms).trim() && (
                <li className="flex items-baseline gap-2">
                  <span className="font-bold text-slate-800 shrink-0">• Other Symptoms:</span>
                  <span className="font-semibold text-slate-700">{record.otherSymptoms}</span>
                </li>
              )}
            </ul>
          </div>

          {/* Question-by-Question Answer Sheet (2-column grid matching Screening Summary) */}
          <div className="space-y-3">
            {SCREENING_DOMAINS.map((domain) => {
              const qs = SCREENING_QUESTIONS.filter((q) => q.domain === domain.key);
              return (
                <div
                  key={domain.key}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden"
                >
                  <div className="px-4 py-2 bg-slate-50 border-b border-slate-200">
                    <h3 className="text-xs font-bold text-slate-900">{domain.title}</h3>
                  </div>
                  <div
                    className={
                      isEditingAnswers
                        ? "divide-y divide-slate-100"
                        : "grid grid-cols-1 md:grid-cols-2 md:gap-x-4 p-2"
                    }
                  >
                    {qs.map((q, idx) => {
                      const ans =
                        (isEditingAnswers ? draftAnswers[q.id] : record.answers?.[q.id]) || "no";
                      return (
                        <div
                          key={q.id}
                          className={
                            isEditingAnswers
                              ? "px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
                              : "px-2.5 py-2 flex items-center justify-between gap-2.5 border-b border-slate-100 last:border-b-0"
                          }
                        >
                          <span className="text-[11px] text-slate-700 font-medium leading-snug">
                            <span className="text-slate-400 font-semibold mr-1">{idx + 1}.</span>
                            {q.question}
                          </span>

                          {isEditingAnswers ? (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftAnswers((prev) => ({ ...prev, [q.id]: "yes" }))
                                }
                                className={`px-3 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition ${
                                  ans === "yes"
                                    ? "bg-rose-600 text-white border-rose-600"
                                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                }`}
                              >
                                Yes
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftAnswers((prev) => ({ ...prev, [q.id]: "no" }))
                                }
                                className={`px-3 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition ${
                                  ans === "no"
                                    ? "bg-emerald-600 text-white border-emerald-600"
                                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                }`}
                              >
                                No
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftAnswers((prev) => ({ ...prev, [q.id]: "na" }))
                                }
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition ${
                                  ans === "na"
                                    ? "bg-slate-700 text-white border-slate-700"
                                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                }`}
                              >
                                N/A
                              </button>
                            </div>
                          ) : (
                            <span
                              className={`shrink-0 min-w-[40px] text-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                                ans === "yes"
                                  ? "bg-rose-600 text-white"
                                  : ans === "no"
                                    ? "bg-emerald-600 text-white"
                                    : "bg-slate-500 text-white"
                              }`}
                            >
                              {ans === "na" ? "N/A" : ans.toUpperCase()}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {record.otherSymptoms && String(record.otherSymptoms).trim() && (
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200">
                  <h4 className="text-xs font-bold text-slate-900">D. Any Other Symptoms</h4>
                </div>
                <div className="p-3.5 text-xs text-slate-700 whitespace-pre-wrap">
                  {record.otherSymptoms}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              Screening identifies possible risks only; diagnosis must be confirmed by an authorised Medical Officer.
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            {allowEditAnswers && !isEditingAnswers && (
              <button
                type="button"
                onClick={() => setIsEditingAnswers(true)}
                className="px-4 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold cursor-pointer transition flex items-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Answers
              </button>
            )}

            {allowEditAnswers && isEditingAnswers && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDraftAnswers({ ...(record.answers || {}) });
                    setIsEditingAnswers(false);
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{saving ? "Saving..." : "Save Answers"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer transition"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
