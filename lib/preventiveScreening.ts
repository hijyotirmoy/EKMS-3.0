import { doc, runTransaction } from "firebase/firestore";
import { db, getScreeningFirestoreDb } from "@/lib/firebase";

export type BeneficiaryType = "IP" | "Dependent";
export type ScreeningAnswerValue = "yes" | "no" | "na";
export type ScreeningChannel = "CCC Helpline" | "ESIS Dispensary OPD" | "Workplace Outreach";

export type CareCoordinationStatus =
  | "screened"
  | "mo_reviewed"
  | "referral_initiated"
  | "referral_completed"
  | "diagnostic_documented"
  | "treatment_linked"
  | "ccc_followup_completed"
  | "closed";

export interface ScreeningQuestionDef {
  id: string;
  domain: "tb" | "anaemia" | "ncd";
  question: string;
  /** Which answer indicates a risk flag ("yes" for symptoms, "no" for protective physical activity) */
  riskAnswer: "yes" | "no";
  /** Urgent escalation flag (e.g. hemoptysis, chest pain, non-healing ulcer) */
  isUrgent?: boolean;
  /** Only applicable for Female beneficiaries */
  femaleOnly?: boolean;
}

export interface ScreeningRecord {
  id: string;
  screeningId: string;
  beneficiaryType: BeneficiaryType;
  dependentRelation?: string;
  name: string;
  phone: string;
  ipNumber: string;
  district: string;
  age: number;
  sex: "Male" | "Female" | "Other";
  channel: ScreeningChannel;
  consentObtained: boolean;
  answers: Record<string, ScreeningAnswerValue>;
  otherSymptoms?: string;
  tbRiskFlagged: boolean;
  anaemiaRiskFlagged: boolean;
  ncdRiskFlagged: boolean;
  tbFlagCount: number;
  anaemiaFlagCount: number;
  ncdFlagCount: number;
  urgentEscalation: boolean;
  overallOutcome: "screen_positive" | "screen_negative";
  riskLevel: "HIGH" | "MODERATE" | "LOW";
  recommendedPathway: string;
  careStatus: CareCoordinationStatus;
  moRemarks?: string;
  referredFacility?: string;
  screenedByName: string;
  screenedByEmail: string;
  createdAt: string;
  updatedAt?: string;
  timestamp: number;
}

export const ASSAM_DISTRICTS: string[] = [
  "Baksa",
  "Barpeta",
  "Biswanath",
  "Bongaigaon",
  "Cachar",
  "Charaideo",
  "Chirang",
  "Darrang",
  "Dhemaji",
  "Dhubri",
  "Dibrugarh",
  "Dima Hasao",
  "Goalpara",
  "Golaghat",
  "Hailakandi",
  "Hojai",
  "Jorhat",
  "Kamrup",
  "Kamrup Metro",
  "Karbi Anglong",
  "Karimganj",
  "Kokrajhar",
  "Lakhimpur",
  "Majuli",
  "Morigaon",
  "Nagaon",
  "Nalbari",
  "Sivasagar",
  "Sonitpur",
  "South Salmara-Mankachar",
  "Tamulpur",
  "Tinsukia",
  "Udalguri",
  "West Karbi Anglong",
];

export const SCREENING_DOMAINS: {
  key: "tb" | "anaemia" | "ncd";
  title: string;
  subtitle: string;
  badgeColor: string;
}[] = [
  {
    key: "tb",
    title: "A. TB Symptom & Risk Enquiry",
    subtitle: "NTEP-aligned presumptive tuberculosis screening",
    badgeColor: "rose",
  },
  {
    key: "anaemia",
    title: "B. Anaemia Symptom & Risk Enquiry",
    subtitle: "Anemia Mukt Bharat-aligned symptom & dietary screening",
    badgeColor: "amber",
  },
  {
    key: "ncd",
    title: "C. NCD Risk Enquiry",
    subtitle: "NP-NCD / CBAC-aligned hypertension, diabetes & warning signs",
    badgeColor: "blue",
  },
];

export const SCREENING_QUESTIONS: ScreeningQuestionDef[] = [
  // A. TB Symptom & Risk Enquiry
  { id: "tb_cough_2w", domain: "tb", question: "Cough lasting more than 2 weeks?", riskAnswer: "yes", isUrgent: true },
  { id: "tb_hemoptysis", domain: "tb", question: "Blood in sputum / coughing up blood?", riskAnswer: "yes", isUrgent: true },
  { id: "tb_breathless", domain: "tb", question: "Shortness of breath?", riskAnswer: "yes", isUrgent: true },
  { id: "tb_chest_pain", domain: "tb", question: "Chest pain?", riskAnswer: "yes", isUrgent: true },
  { id: "tb_fever", domain: "tb", question: "Fever (persistent or evening rise)?", riskAnswer: "yes" },
  { id: "tb_night_sweats", domain: "tb", question: "Night sweats?", riskAnswer: "yes" },
  { id: "tb_weight_loss", domain: "tb", question: "Unexplained weight loss (or poor weight gain in child < 5 yrs)?", riskAnswer: "yes" },
  { id: "tb_appetite_loss", domain: "tb", question: "Loss of appetite?", riskAnswer: "yes" },
  { id: "tb_fatigue", domain: "tb", question: "Persistent fatigue or tiredness?", riskAnswer: "yes" },
  { id: "tb_neck_swelling", domain: "tb", question: "Neck swelling or other extrapulmonary lump/swelling?", riskAnswer: "yes" },
  { id: "tb_history_contact", domain: "tb", question: "Past TB, currently on TB treatment, or household TB contact?", riskAnswer: "yes" },

  // B. Anaemia Symptom & Risk Enquiry
  { id: "an_tiredness", domain: "anaemia", question: "Do you often feel unusually tired, weak, or low in energy?", riskAnswer: "yes" },
  { id: "an_palpitations", domain: "anaemia", question: "Breathlessness during routine activities or palpitations?", riskAnswer: "yes" },
  { id: "an_paleness", domain: "anaemia", question: "Has anyone noticed your skin or eyelids turning pale?", riskAnswer: "yes" },
  {
    id: "an_female_risk",
    domain: "anaemia",
    question: "Heavy/prolonged menstrual bleeding, pregnant, recently delivered, or breastfeeding?",
    riskAnswer: "yes",
    femaleOnly: true,
  },
  {
    id: "an_low_animal_diet",
    domain: "anaemia",
    question: "Consumed animal-source foods (Meat / Milk / Eggs) on fewer than 3 days in the past week?",
    riskAnswer: "yes",
  },

  // C. NCD Risk Enquiry
  { id: "ncd_age_30_plus", domain: "ncd", question: "Is the beneficiary 30 years of age or older?", riskAnswer: "yes" },
  { id: "ncd_tobacco", domain: "ncd", question: "Currently smoke or use smokeless tobacco (gutkha / khaini)?", riskAnswer: "yes" },
  { id: "ncd_alcohol", domain: "ncd", question: "Consume alcohol at least once weekly?", riskAnswer: "yes" },
  { id: "ncd_physical_activity", domain: "ncd", question: "Undertake at least 150 minutes of physical activity per week?", riskAnswer: "no" },
  { id: "ncd_family_history", domain: "ncd", question: "Parent or sibling with hypertension, diabetes, or heart disease?", riskAnswer: "yes" },
  { id: "ncd_known_dx", domain: "ncd", question: "Ever diagnosed with hypertension or diabetes by a doctor?", riskAnswer: "yes" },
  { id: "ncd_on_meds", domain: "ncd", question: "Currently taking medication for hypertension, diabetes, or heart disease?", riskAnswer: "yes" },
  {
    id: "ncd_warning_signs",
    domain: "ncd",
    question: "Any non-healing mouth ulcer (>2 wks), breast lump/discharge, or persistent breathlessness?",
    riskAnswer: "yes",
    isUrgent: true,
  },
];

export const CARE_COORDINATION_STATUSES: {
  value: CareCoordinationStatus;
  label: string;
  badgeClass: string;
}[] = [
  { value: "screened", label: "Screened", badgeClass: "bg-slate-100 text-slate-700 border-slate-200" },
  { value: "mo_reviewed", label: "MO Reviewed", badgeClass: "bg-blue-50 text-blue-700 border-blue-200" },
  { value: "referral_initiated", label: "Referral Initiated", badgeClass: "bg-amber-50 text-amber-800 border-amber-200" },
  { value: "referral_completed", label: "Referral Completed", badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  { value: "diagnostic_documented", label: "Diagnostic Documented", badgeClass: "bg-purple-50 text-purple-700 border-purple-200" },
  { value: "treatment_linked", label: "Treatment Linked", badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  { value: "ccc_followup_completed", label: "CCC Follow-up Done", badgeClass: "bg-teal-50 text-teal-700 border-teal-200" },
  { value: "closed", label: "Closed", badgeClass: "bg-slate-200 text-slate-800 border-slate-300" },
];

export function evaluateScreeningRisk(answers: Record<string, ScreeningAnswerValue>) {
  let tbFlagCount = 0;
  let anaemiaFlagCount = 0;
  let ncdFlagCount = 0;
  let urgentEscalation = false;

  for (const q of SCREENING_QUESTIONS) {
    const ans = answers[q.id];
    if (!ans || ans === "na") continue;
    if (ans === q.riskAnswer) {
      if (q.domain === "tb") tbFlagCount++;
      if (q.domain === "anaemia") anaemiaFlagCount++;
      if (q.domain === "ncd") ncdFlagCount++;
      if (q.isUrgent) urgentEscalation = true;
    }
  }

  const tbRiskFlagged = tbFlagCount > 0;
  // For NCD, age >= 30 alone is a baseline demographic item; flag NCD if >= 2 risk items or known dx/warning signs
  const ncdClinicalFlag =
    answers.ncd_known_dx === "yes" ||
    answers.ncd_on_meds === "yes" ||
    answers.ncd_warning_signs === "yes" ||
    ncdFlagCount >= 2;
  const anaemiaRiskFlagged = anaemiaFlagCount > 0;

  const overallOutcome: "screen_positive" | "screen_negative" =
    tbRiskFlagged || anaemiaRiskFlagged || ncdClinicalFlag ? "screen_positive" : "screen_negative";

  const riskLevel: "HIGH" | "MODERATE" | "LOW" = urgentEscalation || tbRiskFlagged
    ? "HIGH"
    : overallOutcome === "screen_positive"
      ? "MODERATE"
      : "LOW";

  const pathways: string[] = [];
  if (tbRiskFlagged) {
    pathways.push("Refer to designated NTEP TB Unit / ESIS Medical Officer for sputum/NAAT & chest X-ray");
  }
  if (anaemiaRiskFlagged) {
    pathways.push("Refer to ESIS Dispensary Medical Officer for Haemoglobin (Hb) testing & Anemia Mukt Bharat care");
  }
  if (ncdClinicalFlag) {
    pathways.push("Schedule ESIS Dispensary OPD for BP, blood glucose check & Medical Officer NCD evaluation");
  }
  if (pathways.length === 0) {
    pathways.push("Routine preventive health counselling & periodic follow-up as per ESIS protocol");
  }

  return {
    tbRiskFlagged,
    anaemiaRiskFlagged,
    ncdRiskFlagged: ncdClinicalFlag,
    tbFlagCount,
    anaemiaFlagCount,
    ncdFlagCount,
    urgentEscalation,
    overallOutcome,
    riskLevel,
    recommendedPathway: pathways.join(" • "),
  };
}

export function formatScreeningSerial(seq: number): string {
  const safeSeq = Math.max(1, Math.floor(seq));
  const blockIndex = Math.floor((safeSeq - 1) / 99999);
  const numPart = ((safeSeq - 1) % 99999) + 1;
  const codeIndex = Math.min(675, 1 + blockIndex); // 1 = AB, 675 = ZZ
  const firstChar = String.fromCharCode(65 + Math.floor(codeIndex / 26));
  const secondChar = String.fromCharCode(65 + (codeIndex % 26));
  return `${firstChar}${secondChar}${String(numPart).padStart(5, "0")}`;
}

export async function generateNextScreeningSerial(screeningDb: any): Promise<string> {
  try {
    const counterRef = doc(screeningDb, "counters", "preventive_screening_seq");
    const nextSeq = await runTransaction(screeningDb, async (tx) => {
      const snap = await tx.get(counterRef);
      const current = snap.exists() ? Number(snap.data()?.lastSeq || 0) : 0;
      const next = current + 1;
      tx.set(counterRef, { lastSeq: next, updatedAt: Date.now() }, { merge: true });
      return next;
    });
    return formatScreeningSerial(nextSeq);
  } catch (_) {
    // Fallback if counter transaction is unavailable
    const rand = Math.floor(1 + Math.random() * 99999);
    return formatScreeningSerial(rand);
  }
}

export function getScreeningDb() {
  return getScreeningFirestoreDb() || db;
}

export function isPreventiveScreeningEnabled(): boolean {
  return true;
}
