"use client";

import React, { useEffect, useState } from "react";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import {
  getScreeningDb,
  SCREENING_DOMAINS,
  SCREENING_QUESTIONS,
} from "@/lib/preventiveScreening";
import { HeartPulse, Loader2 } from "lucide-react";

export function extractScreeningIdFromAppointment(app: any): string {
  if (!app) return "";
  if (app.screeningId && String(app.screeningId).trim()) {
    return String(app.screeningId).trim();
  }
  if (app.screeningData?.screeningId) {
    return String(app.screeningData.screeningId).trim();
  }
  const combined = `${app.purpose || ""} ${app.chiefComplaint || ""} ${app.chief_complaint || ""} ${app.reason || ""} ${app.summary || ""} ${app.clinicalSummary || ""} ${app.case_ref || ""} ${app.caseRef || ""}`;
  const m =
    combined.match(/\[Preventive Screening\]\s*([A-Z]{2}\d{5}|PS-[\w-]+)/i) ||
    combined.match(/\b([A-Z]{2}\d{5})\b/);
  return m ? m[1].toUpperCase() : "";
}

export function isScreeningOnlyAppointment(app: any): boolean {
  if (!app) return false;
  if (app.isPreventiveScreening === true) return true;
  const dept = String(app.department || "").toLowerCase().trim();
  const apptType = String(app.appointmentType || "").toLowerCase().trim();
  const callType = String(app.callType || app.call_type || "").toLowerCase().trim();
  if (
    dept === "preventive screening" ||
    apptType === "preventive screening" ||
    callType === "preventive_screening"
  ) {
    return true;
  }
  const cc = String(app.chiefComplaint || app.chief_complaint || "").toLowerCase();
  const purp = String(app.purpose || "").toLowerCase();
  const reason = String(app.reason || app.summary || "").toLowerCase().trim();
  if (
    cc.includes("[preventive screening]") ||
    purp.includes("[preventive screening]") ||
    reason.includes("[preventive screening]")
  ) {
    return true;
  }
  if (/^(?:[a-z]{2}\d{5}\s*[•\-]\s*)?screen-(?:positive|negative)/i.test(reason)) {
    return true;
  }
  return false;
}

export function hasAppointmentScreening(app: any): boolean {
  if (!app) return false;
  return Boolean(
    app.hasScreeningSummary ||
      app.screeningData ||
      extractScreeningIdFromAppointment(app) ||
      isScreeningOnlyAppointment(app)
  );
}

interface ScreeningSummaryBlockProps {
  appointment: any;
  sectionNumber?: string;
  compact?: boolean;
  compactLabel?: string;
}

export default function ScreeningSummaryBlock({
  appointment,
  sectionNumber = "2",
  compact = false,
  compactLabel = "• Chief Complaint:",
}: ScreeningSummaryBlockProps) {
  const sId = extractScreeningIdFromAppointment(appointment);
  const [fetchedData, setFetchedData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const sd = fetchedData
    ? { ...(appointment?.screeningData || {}), ...fetchedData }
    : appointment?.screeningData;

  useEffect(() => {
    const hasFullAnswers = Boolean(appointment?.screeningData?.answers);
    if (hasFullAnswers || !sId) {
      setFetchedData(null);
      return;
    }
    let cancelled = false;
    const screeningDb = getScreeningDb();
    if (!screeningDb) return;

    setLoading(true);
    getDocs(
      query(
        collection(screeningDb, "preventive_screenings"),
        where("screeningId", "==", sId),
        limit(1)
      )
    )
      .then((snap) => {
        if (cancelled) return;
        if (!snap.empty) {
          const docData = snap.docs[0].data();
          const flaggedQuestions = SCREENING_QUESTIONS.filter(
            (q) => docData.answers?.[q.id] === q.riskAnswer
          ).map((q) => ({
            id: q.id,
            domain: q.domain,
            question: q.question,
            answer: docData.answers[q.id],
          }));
          setFetchedData({
            ...docData,
            flaggedQuestions,
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [appointment?.screeningData, sId]);

  if (!hasAppointmentScreening(appointment)) return null;

  const isPos = sd?.overallOutcome === "screen_positive";

  // Compact mode for Past Calls & Visits history cards
  if (compact) {
    const outcomeText = sd?.overallOutcome
      ? isPos
        ? `SCREEN-POSITIVE (${sd.riskLevel || "RISK"})`
        : "SCREEN-NEGATIVE"
      : "";
    return (
      <div className="flex flex-wrap items-baseline gap-1.5 text-xs pt-0.5">
        <span className="font-bold text-slate-800">{compactLabel}</span>
        <span className="font-semibold text-slate-900">
          Preventive Screening{outcomeText ? ", " : ""}
        </span>
        {outcomeText && (
          <span className={`font-extrabold ${isPos ? "text-rose-600" : "text-emerald-600"}`}>
            {outcomeText}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3 pt-2 text-left">
      <div className="pb-1.5 border-b border-emerald-500/25 flex items-center justify-between gap-2 flex-wrap">
        <h4 className="text-base font-bold tracking-tight flex items-center gap-2 text-emerald-900">
          <HeartPulse className="h-4 w-4 text-emerald-600" />
          <span>{sectionNumber}. Screening Summary</span>
        </h4>
        {sd?.overallOutcome && (
          <span
            className={`text-xs font-extrabold tracking-wide ${
              isPos ? "text-rose-600" : "text-emerald-600"
            }`}
          >
            {isPos ? `SCREEN-POSITIVE (${sd.riskLevel || "RISK"})` : "SCREEN-NEGATIVE"}
          </span>
        )}
      </div>

      {loading ? (
        <div className="py-3 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
          <span>Loading screening details...</span>
        </div>
      ) : sd?.overallOutcome ? (() => {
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
        <div className="space-y-3 text-xs">
          <ul className="space-y-1.5 text-xs">
            <li className="flex items-baseline gap-2">
              <span className="font-bold text-slate-800 shrink-0">• TB (NTEP):</span>
              <span
                className={`font-semibold ${
                  sd.tbRiskFlagged ? "text-rose-600" : "text-emerald-700"
                }`}
              >
                {sd.tbRiskFlagged
                  ? `Risk-Flagged (${sd.tbFlagCount})${tbList ? ` — ${tbList}` : ""}`
                  : "No Risk"}
              </span>
            </li>

            <li className="flex items-baseline gap-2">
              <span className="font-bold text-slate-800 shrink-0">• Anaemia:</span>
              <span
                className={`font-semibold ${
                  sd.anaemiaRiskFlagged ? "text-amber-700" : "text-emerald-700"
                }`}
              >
                {sd.anaemiaRiskFlagged
                  ? `Risk-Flagged (${sd.anaemiaFlagCount})${anList ? ` — ${anList}` : ""}`
                  : "No Risk"}
              </span>
            </li>

            <li className="flex items-baseline gap-2">
              <span className="font-bold text-slate-800 shrink-0">• NCD (NP-NCD):</span>
              <span
                className={`font-semibold ${
                  sd.ncdRiskFlagged ? "text-blue-700" : "text-emerald-700"
                }`}
              >
                {sd.ncdRiskFlagged
                  ? `Risk-Flagged (${sd.ncdFlagCount})${ncdList ? ` — ${ncdList}` : ""}`
                  : "Low Risk"}
              </span>
            </li>

            {sd.otherSymptoms && String(sd.otherSymptoms).trim() && (
              <li className="flex items-baseline gap-2">
                <span className="font-bold text-slate-800 shrink-0">• Other Symptoms:</span>
                <span className="font-semibold text-slate-700">{sd.otherSymptoms}</span>
              </li>
            )}
          </ul>

          {/* Full Question-by-Question Answers */}
          {sd.answers && (
            <div className="space-y-3 pt-1">
              {SCREENING_DOMAINS.map((domain) => {
                const qs = SCREENING_QUESTIONS.filter((q) => q.domain === domain.key);
                return (
                  <div
                    key={domain.key}
                    className="rounded-xl border border-slate-200 bg-white overflow-hidden"
                  >
                    <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200">
                      <h5 className="text-xs font-bold text-slate-900">{domain.title}</h5>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-x-4 divide-slate-100 p-2">
                      {qs.map((q, idx) => {
                        const ans = sd.answers?.[q.id] || "na";
                        return (
                          <div
                            key={q.id}
                            className="px-2.5 py-2 flex items-center justify-between gap-2.5 border-b border-slate-100 last:border-b-0"
                          >
                            <span className="text-[11px] font-medium text-slate-700 leading-snug">
                              <span className="text-slate-400 font-semibold mr-1">{idx + 1}.</span>
                              {q.question}
                            </span>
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
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {sd.otherSymptoms && String(sd.otherSymptoms).trim() && (
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200">
                    <h5 className="text-xs font-bold text-slate-900">D. Any Other Symptoms</h5>
                  </div>
                  <div className="p-3 text-xs text-slate-700 whitespace-pre-wrap">
                    {sd.otherSymptoms}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        );
      })() : (
        <p className="text-xs text-slate-600">
          Preventive screening reference <strong>{sId || "Attached"}</strong>.
        </p>
      )}
    </div>
  );
}
