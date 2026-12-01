import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { doc, getDoc, getDocs, setDoc, runTransaction, collection, query, orderBy, limit } from "firebase/firestore";
import { getActiveBookingDb, getOldBookingDb, getCasesSettingsDb } from "@/lib/firebase";
import { isDbQuotaExhausted, markDbQuotaExhausted, isQuotaOrRateLimitError, isPermissionError } from "@/lib/atomicBooking";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SEQUENCE_FILE = path.join(process.cwd(), "data", "booking_sequence.json");
const RECORDS_FILE = path.join(process.cwd(), "data", "google_sheets_records.json");

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key",
  };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function getMaxSeqFromLocalRecords(): number {
  try {
    if (fs.existsSync(RECORDS_FILE)) {
      const content = fs.readFileSync(RECORDS_FILE, "utf8");
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        let max = 0;
        for (const item of list) {
          const t = String(item.booking_ref_id || item.reference_id || item.tokenNo || "").trim();
          const m = t.match(/^ESI-(\d{4,6})-(DISP|HOSP)$/i);
          if (m) {
            const num = parseInt(m[1], 10);
            if (num > max && num < 200000) max = num;
          }
        }
        return max;
      }
    }
  } catch (_) {}
  return 0;
}

function getStoredFileSeq(): number {
  try {
    if (fs.existsSync(SEQUENCE_FILE)) {
      const data = JSON.parse(fs.readFileSync(SEQUENCE_FILE, "utf8"));
      if (typeof data.lastSeq === "number" && !isNaN(data.lastSeq) && data.lastSeq < 200000) {
        return data.lastSeq;
      }
    }
  } catch (_) {}
  return 0;
}

function saveStoredFileSeq(seq: number, token: string) {
  try {
    const dir = path.dirname(SEQUENCE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      SEQUENCE_FILE,
      JSON.stringify({ lastSeq: seq, lastToken: token, updatedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
  } catch (_) {
    // Vercel serverless filesystem is read-only; Firestore transaction is authoritative
  }
}

/**
 * Scan the 20 most recent appointments in Firestore so a cold container never
 * issues a sequence number lower than existing live appointments.
 */
async function getRecentFirestoreHighWater(primaryDb: any): Promise<number> {
  try {
    const snap = await Promise.race([
      getDocs(query(collection(primaryDb, "dispensary_appointments"), orderBy("createdAt", "desc"), limit(20))),
      new Promise<any>((_, reject) => setTimeout(() => reject(new Error("timeout")), 800)),
    ]).catch(() => null);

    let max = 0;
    if (snap?.forEach) {
      snap.forEach((d: any) => {
        const data = d.data ? d.data() : {};
        const tok = String(data.tokenNo || data.referenceNo || d.id || "").trim();
        const m = tok.match(/^ESI-(\d{4,6})-(DISP|HOSP)$/i);
        if (m) {
          const n = parseInt(m[1], 10);
          if (n > max && n < 200000) max = n;
        }
      });
    }
    return max;
  } catch (_) {
    return 0;
  }
}

let inMemoryLastSeq = 0;
let sequenceMutex = Promise.resolve();

export async function GET(request: NextRequest) {
  return handleGenerateToken(request);
}

export async function POST(request: NextRequest) {
  return handleGenerateToken(request);
}

async function handleGenerateToken(request: NextRequest): Promise<NextResponse> {
  return new Promise<NextResponse>((resolve) => {
    sequenceMutex = sequenceMutex
      .then(() => processTokenRequest(request))
      .then(resolve)
      .catch((err) => {
        console.error("Token generation mutex error:", err);
        resolve(
          NextResponse.json(
            { success: false, error: err?.message || "Token generation failed" },
            { status: 500, headers: corsHeaders() }
          )
        );
      });
  });
}

async function processTokenRequest(request: NextRequest): Promise<NextResponse> {
  let prefix = "ESI";
  let suffix = "DISP";
  let isPreview = false;

  try {
    const url = new URL(request.url);
    const qPrefix = url.searchParams.get("prefix");
    const qSuffix = url.searchParams.get("suffix");
    if (url.searchParams.get("preview") === "true" || url.searchParams.get("peek") === "true") {
      isPreview = true;
    }
    if (qPrefix) prefix = qPrefix.toUpperCase().trim();
    if (qSuffix) suffix = qSuffix.toUpperCase().trim();

    if (request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (body?.prefix) prefix = String(body.prefix).toUpperCase().trim();
      if (body?.suffix) suffix = String(body.suffix).toUpperCase().trim();
      if (body?.facilityType === "ESIC_HOSPITAL" || body?.isHospital) suffix = "HOSP";
      if (body?.preview || body?.peek) isPreview = true;
    }
  } catch (_) {}

  const fileSeq = getStoredFileSeq();
  const recordsMaxSeq = getMaxSeqFromLocalRecords();
  let floorHighest = Math.max(inMemoryLastSeq, fileSeq, recordsMaxSeq, 0);

  const candidateDbs = [getActiveBookingDb(), getOldBookingDb(), getCasesSettingsDb()].filter(Boolean);
  const primaryDb = candidateDbs.find((d) => !isDbQuotaExhausted(d)) || candidateDbs[0];

  // Preview / Peek mode: read-only check
  if (isPreview) {
    let previewHighest = floorHighest;
    if (primaryDb) {
      try {
        const [counterSnap, recentHigh] = await Promise.all([
          getDoc(doc(primaryDb, "counters", "bookingSequence")).catch((e: any) => {
            if (isQuotaOrRateLimitError(e)) markDbQuotaExhausted(primaryDb);
            return null;
          }),
          getRecentFirestoreHighWater(primaryDb),
        ]);
        const cSeq = counterSnap?.exists() ? Number(counterSnap.data()?.lastSeq || 0) : 0;
        if (cSeq > previewHighest && cSeq < 200000) previewHighest = cSeq;
        if (recentHigh > previewHighest && recentHigh < 200000) previewHighest = recentHigh;
      } catch (_) {}
    }
    const nextSeq = previewHighest + 1;
    const tokenNo = `${prefix}-${String(nextSeq).padStart(6, "0")}-${suffix}`;
    return NextResponse.json(
      {
        success: true,
        tokenNo,
        seq: nextSeq,
        docId: tokenNo.replace(/[^a-zA-Z0-9_-]/g, "_"),
        preview: true,
      },
      { status: 200, headers: corsHeaders() }
    );
  }

  // Atomic mode: run an awaited Firestore Transaction with { maxAttempts: 1 } and instant failover
  // so a quota-exhausted primary DB never causes a 5x backoff delay or duplicate tokens.
  let nextSeq = 0;
  let tokenNo = "";
  let docId = "";

  for (const targetDb of candidateDbs) {
    if (!targetDb || isDbQuotaExhausted(targetDb)) continue;
    try {
      // Seed floor with recent high-water mark from Firestore in case counter ever lagged behind
      const recentHigh = await getRecentFirestoreHighWater(targetDb);
      if (recentHigh > floorHighest && recentHigh < 200000) {
        floorHighest = recentHigh;
      }

      const counterRef = doc(targetDb, "counters", "bookingSequence");
      const txResult = await runTransaction(
        targetDb,
        async (transaction) => {
          const counterSnap = await transaction.get(counterRef);
          let counterLast = 0;
          if (counterSnap.exists()) {
            const val = Number(counterSnap.data()?.lastSeq);
            if (!isNaN(val) && val > 0 && val < 200000) {
              counterLast = val;
            }
          }

          let candidateSeq = Math.max(counterLast, floorHighest) + 1;
          let candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
          let candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");

          // Verify the appointment document does not already exist (all reads before writes!)
          let checks = 0;
          while (checks < 10) {
            const apptRef = doc(targetDb, "dispensary_appointments", candidateDocId);
            const apptSnap = await transaction.get(apptRef);
            if (!apptSnap.exists()) {
              break;
            }
            checks++;
            candidateSeq++;
            candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
            candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");
          }

          transaction.set(
            counterRef,
            {
              lastSeq: candidateSeq,
              lastAssignedToken: candidateToken,
              updatedAt: Date.now(),
            },
            { merge: true }
          );

          return { seq: candidateSeq, tokenNo: candidateToken, docId: candidateDocId };
        },
        { maxAttempts: 1 }
      );

      nextSeq = txResult.seq;
      tokenNo = txResult.tokenNo;
      docId = txResult.docId;
      break;
    } catch (txErr: any) {
      if (isQuotaOrRateLimitError(txErr) || isPermissionError(txErr)) {
        markDbQuotaExhausted(targetDb);
      }
      console.warn("Atomic next-token transaction warning:", txErr?.message || txErr);
    }
  }

  // Fallback if Firestore transaction failed (offline / extreme outage)
  if (!tokenNo) {
    nextSeq = floorHighest + 1;
    tokenNo = `${prefix}-${String(nextSeq).padStart(6, "0")}-${suffix}`;
    docId = tokenNo.replace(/[^a-zA-Z0-9_-]/g, "_");
  }

  inMemoryLastSeq = Math.max(inMemoryLastSeq, nextSeq);
  saveStoredFileSeq(nextSeq, tokenNo);

  // Sync secondary backup counter safely (best effort, awaited with short timeout)
  try {
    const backupDb = getOldBookingDb();
    if (backupDb) {
      await Promise.race([
        setDoc(
          doc(backupDb, "counters", "bookingSequence"),
          { lastSeq: nextSeq, lastAssignedToken: tokenNo, updatedAt: Date.now() },
          { merge: true }
        ),
        new Promise((res) => setTimeout(res, 250)),
      ]).catch(() => {});
    }
  } catch (_) {}

  return NextResponse.json(
    {
      success: true,
      tokenNo,
      seq: nextSeq,
      docId,
    },
    { status: 200, headers: corsHeaders() }
  );
}
