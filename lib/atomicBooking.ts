import { doc, setDoc, runTransaction, getDocs, collection, query, orderBy, limit } from "firebase/firestore";
import { ALL_OPD_TIME_SLOTS, isSlotInPast, isLunchSlot, areSlotsMatching } from "./slotTiming";
import { caseIdToGlobalIndex, globalIndexToCaseId, generateNextCaseRef } from "./caseId";
import { bookingDb, getBookingDb, getOldBookingDb, getCasesSettingsDb } from "./firebase";

// ------------------------------------------------------------------------------
// Per-Database Quota / Permission Circuit Breaker (Prevents 429 retry storms)
// ------------------------------------------------------------------------------
const QUOTA_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
const PERMISSION_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const exhaustedDbUntil = new Map<string, number>();

export function getDbProjectKey(db: any): string {
  if (!db) return "";
  return String(db?.app?.options?.projectId || db?.app?.name || "");
}

export function isQuotaOrRateLimitError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "resource-exhausted" ||
    code.includes("resource-exhausted") ||
    msg.includes("resource-exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("429") ||
    msg.includes("too many requests")
  );
}

export function isPermissionError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "permission-denied" ||
    code.includes("permission-denied") ||
    msg.includes("missing or insufficient permissions")
  );
}

export function isDbQuotaExhausted(db: any): boolean {
  const key = getDbProjectKey(db);
  if (!key) return false;
  const now = Date.now();
  const memUntil = exhaustedDbUntil.get(key) || 0;
  if (memUntil > now) return true;
  if (typeof window !== "undefined") {
    try {
      const raw = sessionStorage.getItem(`ekms_db_cooldown_${key}`);
      if (raw) {
        const until = Number(raw);
        if (!isNaN(until) && until > now) {
          exhaustedDbUntil.set(key, until);
          return true;
        }
        sessionStorage.removeItem(`ekms_db_cooldown_${key}`);
      }
    } catch (_) {}
  }
  return false;
}

export function markDbQuotaExhausted(db: any, ttlMs: number = QUOTA_COOLDOWN_MS): void {
  const key = getDbProjectKey(db);
  if (!key) return;
  const until = Date.now() + ttlMs;
  exhaustedDbUntil.set(key, until);
  if (typeof window !== "undefined") {
    try {
      sessionStorage.setItem(`ekms_db_cooldown_${key}`, String(until));
    } catch (_) {}
  }
}

/**
 * Normalize a facility name + date + slot into a deterministic Firestore doc ID
 * for `slot_locks`. Ensures "ESIS Dispensary, Amingaon" and "ESIS Dispensary Amingaon"
 * map to the exact same lock document.
 */
export function buildSlotLockId(facilityName: string, dateStr: string, timeSlot: string): string {
  const cleanFac = String(facilityName || "dispensary")
    .toLowerCase()
    .replace(/\besis\b/g, "")
    .replace(/\besic\b/g, "")
    .replace(/\bdispensary\b/g, "")
    .replace(/[^a-z0-9]/g, "");

  const cleanDate = String(dateStr || "").replace(/[^0-9-]/g, "");

  const startPart = String(timeSlot || "")
    .toLowerCase()
    .split("-")[0]
    .replace(/\b0(\d):/g, "$1:")
    .replace(/[^a-z0-9]/g, "");

  return `${cleanFac || "fac"}__${cleanDate}__${startPart || "slot"}`;
}

/**
 * Normalize a facility name + date + patient identifier (10-digit phone, IP number, or caseRef)
 * into a deterministic Firestore doc ID for `patient_booking_locks`.
 * Prevents a single patient/case from getting booked twice into two different slots at the same time.
 */
export function buildPatientBookingLockId(
  facilityName: string,
  dateStr: string,
  patientIdentifier?: string
): string {
  const cleanId = String(patientIdentifier || "").trim();
  if (!cleanId || cleanId === "N/A" || cleanId === "0") return "";
  const digits = cleanId.replace(/\D/g, "");
  const patientKey =
    digits.length >= 10
      ? digits.slice(-10)
      : cleanId.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!patientKey || patientKey.length < 4) return "";

  const cleanFac = String(facilityName || "dispensary")
    .toLowerCase()
    .replace(/\besis\b/g, "")
    .replace(/\besic\b/g, "")
    .replace(/\bdispensary\b/g, "")
    .replace(/[^a-z0-9]/g, "");
  const cleanDate = String(dateStr || "").replace(/[^0-9-]/g, "");
  if (!cleanDate) return "";

  return `${cleanFac || "fac"}__${cleanDate}__${patientKey}`;
}

export interface AtomicBookingParams {
  db: any;
  fallbackDbs?: any[];
  prefix?: string;
  suffix?: string;
  requestedDate: string;
  requestedSlot: string;
  facilityName: string;
  minFloorSeq?: number;
  autoBumpSlot?: boolean;
  skipSlotLock?: boolean;
  patientLockKey?: string;
  buildRecord: (resolved: {
    tokenNo: string;
    docId: string;
    seq: number;
    timeSlot: string;
  }) => Record<string, any>;
}

export interface AtomicBookingResult {
  committed: boolean;
  tokenNo: string;
  docId: string;
  seq: number;
  timeSlot: string;
  slotWasBumped: boolean;
  committedDb?: string;
  record?: Record<string, any>;
  errorCode?: string;
  errorMessage?: string;
}

async function runAtomicTransactionOnSingleDb(params: {
  targetDb: any;
  prefix: string;
  suffix: string;
  requestedDate: string;
  requestedSlot: string;
  facilityName: string;
  minFloorSeq: number;
  slotCandidates: string[];
  autoBumpSlot: boolean;
  skipSlotLock: boolean;
  patientLockKey?: string;
  maxSdkAttempts: number;
  buildRecord: AtomicBookingParams["buildRecord"];
}): Promise<AtomicBookingResult & { shouldFailover?: boolean }> {
  const {
    targetDb,
    prefix,
    suffix,
    requestedDate,
    requestedSlot,
    facilityName,
    minFloorSeq,
    slotCandidates,
    autoBumpSlot,
    skipSlotLock,
    patientLockKey,
    maxSdkAttempts,
    buildRecord,
  } = params;

  const targetKey = getDbProjectKey(targetDb);

  // Only do a quick high-water scan when caller had no local sequence floor
  let dynamicFloor = minFloorSeq;
  if (dynamicFloor <= 0) {
    try {
      const recentSnap = await Promise.race([
        getDocs(query(collection(targetDb, "dispensary_appointments"), orderBy("createdAt", "desc"), limit(5))),
        new Promise<any>((_, reject) => setTimeout(() => reject(new Error("timeout")), 350)),
      ]).catch((e: any) => {
        if (isQuotaOrRateLimitError(e)) markDbQuotaExhausted(targetDb);
        return null;
      });
      if (recentSnap?.forEach) {
        recentSnap.forEach((d: any) => {
          const dat = d.data ? d.data() : {};
          const tok = String(dat.tokenNo || dat.referenceNo || d.id || "").trim();
          const m = tok.match(/^ESI-(\d{4,6})-(DISP|HOSP)$/i);
          if (m) {
            const num = parseInt(m[1], 10);
            if (num > dynamicFloor && num < 200000) dynamicFloor = num;
          }
        });
      }
    } catch (_) {}
  }

  // Re-check circuit breaker in case the floor scan just tripped it
  if (isDbQuotaExhausted(targetDb)) {
    return {
      committed: false,
      tokenNo: "",
      docId: "",
      seq: 0,
      timeSlot: requestedSlot,
      slotWasBumped: false,
      errorCode: "resource-exhausted",
      errorMessage: `Database ${targetKey} quota cooled down`,
      shouldFailover: true,
    };
  }

  const maxOuterRetries = 12;
  for (let attempt = 0; attempt < maxOuterRetries; attempt++) {
    try {
      const txResult = await runTransaction(
        targetDb,
        async (transaction) => {
          const counterRef = doc(targetDb, "counters", "bookingSequence");

          // Pre-prepare speculative token & top 1 slot lock ref for ONE minimal parallel round-trip
          // (2-3 doc reads instead of 5, saving ~40% of Firestore daily quota)
          const specSeq = dynamicFloor > 0 ? dynamicFloor + 1 : 0;
          const specToken = specSeq > 0 ? `${prefix}-${String(specSeq).padStart(6, "0")}-${suffix}` : "";
          const specDocId = specToken ? specToken.replace(/[^a-zA-Z0-9_-]/g, "_") : "";

          const useLocks = Boolean(!skipSlotLock && facilityName && requestedDate && slotCandidates.length > 0);
          const firstLockRef = useLocks
            ? doc(targetDb, "slot_locks", buildSlotLockId(facilityName, requestedDate, slotCandidates[0]))
            : null;
          const patientLockRef = patientLockKey
            ? doc(targetDb, "patient_booking_locks", patientLockKey)
            : null;

          const readPromises: Promise<any>[] = [transaction.get(counterRef)];
          if (specDocId) {
            readPromises.push(transaction.get(doc(targetDb, "dispensary_appointments", specDocId)));
          }
          if (firstLockRef) {
            readPromises.push(transaction.get(firstLockRef));
          }
          if (patientLockRef) {
            readPromises.push(transaction.get(patientLockRef));
          }

          const snaps = await Promise.all(readPromises);
          let cursor = 0;
          const counterSnap = snaps[cursor++];
          const specApptSnap = specDocId ? snaps[cursor++] : null;
          const firstLockSnap = firstLockRef ? snaps[cursor++] : null;
          const patientLockSnap = patientLockRef ? snaps[cursor++] : null;

          // 0. Prevent duplicate booking for the exact same patient + facility + date
          if (patientLockSnap && patientLockSnap.exists()) {
            const pLock = patientLockSnap.data() || {};
            if (pLock.status !== "cancelled") {
              const existingTok = String(pLock.tokenNo || pLock.docId || "").trim();
              if (existingTok) {
                const existingApptSnap = await transaction.get(doc(targetDb, "dispensary_appointments", existingTok));
                const existingStatus = String(existingApptSnap.data()?.status || "").toLowerCase();
                if (existingApptSnap.exists() && existingStatus !== "cancelled") {
                  const err: any = new Error(
                    `Patient already has an active appointment (${existingTok} at ${pLock.timeSlot || existingApptSnap.data()?.timeSlot || ""}).`
                  );
                  err.code = "DUPLICATE_PATIENT_BOOKING";
                  err.existingTokenNo = existingTok;
                  err.existingSlot = pLock.timeSlot || existingApptSnap.data()?.timeSlot || "";
                  throw err;
                }
              }
            }
          }

          // 1A. Resolve exact unused token sequence
          let counterLast = 0;
          if (counterSnap.exists()) {
            const val = Number(counterSnap.data()?.lastSeq);
            if (!isNaN(val) && val > 0 && val < 200000) {
              counterLast = val;
            }
          }

          let candidateSeq = Math.max(counterLast, dynamicFloor) + 1;
          let candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
          let candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");

          // Use speculative snap if it matches, otherwise run fast existence checks
          let tokenChecks = 0;
          if (specDocId && candidateDocId === specDocId && specApptSnap) {
            if (specApptSnap.exists()) {
              tokenChecks = 1;
              candidateSeq++;
              candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
              candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");
            } else {
              tokenChecks = -1; // Verified free in Batch 1!
            }
          }

          let foundFreeToken = tokenChecks < 0;
          while (!foundFreeToken && tokenChecks < 40) {
            const apptCheckRef = doc(targetDb, "dispensary_appointments", candidateDocId);
            const apptCheckSnap = await transaction.get(apptCheckRef);
            if (!apptCheckSnap.exists()) {
              foundFreeToken = true;
              break;
            }
            tokenChecks++;
            candidateSeq++;
            candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
            candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");
          }

          if (!foundFreeToken) {
            const err: any = new Error("Token collision check limit reached without finding unused doc.");
            err.code = "aborted";
            throw err;
          }

          // 1B. Resolve exact slot lock (starting with pre-fetched Batch 1 snap for slot[0])
          let chosenSlot = requestedSlot;
          let chosenLockRef: any = null;
          let slotWasBumped = false;

          if (useLocks) {
            let foundFreeSlot = false;

            const checkLockEntry = async (
              slotCand: string,
              lockRef: any,
              lockSnap: any,
              idx: number
            ): Promise<boolean> => {
              if (!lockSnap.exists()) {
                chosenSlot = slotCand;
                chosenLockRef = lockRef;
                slotWasBumped = idx > 0;
                foundFreeSlot = true;
                return true;
              }
              const lockData = lockSnap.data() || {};
              if (lockData.status === "cancelled") {
                chosenSlot = slotCand;
                chosenLockRef = lockRef;
                slotWasBumped = idx > 0;
                foundFreeSlot = true;
                return true;
              }
              const linkedToken = String(lockData.tokenNo || lockData.docId || "").trim();
              if (linkedToken) {
                const linkedSnap = await transaction.get(doc(targetDb, "dispensary_appointments", linkedToken));
                const linkedStatus = String(linkedSnap.data()?.status || "").toLowerCase();
                if (!linkedSnap.exists() || linkedStatus === "cancelled") {
                  chosenSlot = slotCand;
                  chosenLockRef = lockRef;
                  slotWasBumped = idx > 0;
                  foundFreeSlot = true;
                  return true;
                }
              }
              return false;
            };

            // Fast check for slot[0] (already prefetched in Batch 1)
            if (firstLockRef && firstLockSnap) {
              await checkLockEntry(slotCandidates[0], firstLockRef, firstLockSnap, 0);
            }

            if (!foundFreeSlot && !autoBumpSlot) {
              const err: any = new Error(`Slot ${slotCandidates[0]} was just booked by another agent.`);
              err.code = "SLOT_ALREADY_BOOKED";
              throw err;
            }

            // Batch-read remaining slot_locks in parallel chunks of 10 so busy facilities (40+ booked slots) finish in ~300ms
            const CHUNK_SIZE = 10;
            for (let start = 1; start < slotCandidates.length && !foundFreeSlot; start += CHUNK_SIZE) {
              const chunk = slotCandidates.slice(start, start + CHUNK_SIZE);
              const lockRefs = chunk.map((slotCand) =>
                doc(targetDb, "slot_locks", buildSlotLockId(facilityName, requestedDate, slotCand))
              );
              const lockSnaps = await Promise.all(lockRefs.map((ref) => transaction.get(ref)));

              // First pass: check free or cancelled locks without extra reads
              for (let j = 0; j < chunk.length; j++) {
                const snap = lockSnaps[j];
                if (!snap.exists() || snap.data()?.status === "cancelled") {
                  chosenSlot = chunk[j];
                  chosenLockRef = lockRefs[j];
                  slotWasBumped = true;
                  foundFreeSlot = true;
                  break;
                }
              }
              if (foundFreeSlot) break;

              // Second pass: batch-check linked appointments for this chunk in parallel
              const linkedIndices: number[] = [];
              const linkedRefs: any[] = [];
              for (let j = 0; j < chunk.length; j++) {
                const lData = lockSnaps[j].data() || {};
                const linkedToken = String(lData.tokenNo || lData.docId || "").trim();
                if (linkedToken) {
                  linkedIndices.push(j);
                  linkedRefs.push(doc(targetDb, "dispensary_appointments", linkedToken));
                }
              }
              if (linkedRefs.length > 0) {
                const linkedSnaps = await Promise.all(linkedRefs.map((r) => transaction.get(r)));
                for (let k = 0; k < linkedSnaps.length; k++) {
                  const lSnap: any = linkedSnaps[k];
                  const lStatus = String(lSnap.data()?.status || "").toLowerCase();
                  if (!lSnap.exists() || lStatus === "cancelled") {
                    const j = linkedIndices[k];
                    chosenSlot = chunk[j];
                    chosenLockRef = lockRefs[j];
                    slotWasBumped = true;
                    foundFreeSlot = true;
                    break;
                  }
                }
              }
            }

            if (!foundFreeSlot) {
              const err: any = new Error(`All upcoming OPD slots at ${facilityName} for ${requestedDate} are booked.`);
              err.code = "NO_SLOTS_AVAILABLE";
              throw err;
            }
          }

          // --- PHASE 2: ATOMIC COMMIT ---
          const finalApptRef = doc(targetDb, "dispensary_appointments", candidateDocId);
          const finalPayload = buildRecord({
            tokenNo: candidateToken,
            docId: candidateDocId,
            seq: candidateSeq,
            timeSlot: chosenSlot,
          });

          transaction.set(
            counterRef,
            {
              lastSeq: candidateSeq,
              lastAssignedToken: candidateToken,
              updatedAt: Date.now(),
            },
            { merge: true }
          );

          if (chosenLockRef) {
            transaction.set(chosenLockRef, {
              tokenNo: candidateToken,
              docId: candidateDocId,
              date: requestedDate,
              timeSlot: chosenSlot,
              facilityName,
              status: "active",
              updatedAt: Date.now(),
            });
          }

          if (patientLockRef) {
            transaction.set(patientLockRef, {
              tokenNo: candidateToken,
              docId: candidateDocId,
              date: requestedDate,
              timeSlot: chosenSlot,
              facilityName,
              status: "active",
              updatedAt: Date.now(),
            });
          }

          transaction.set(finalApptRef, finalPayload, { merge: false });

          return {
            tokenNo: candidateToken,
            docId: candidateDocId,
            seq: candidateSeq,
            timeSlot: chosenSlot,
            slotWasBumped,
            record: finalPayload,
          };
        },
        { maxAttempts: maxSdkAttempts }
      );

      return {
        committed: true,
        committedDb: targetKey,
        ...txResult,
      };
    } catch (err: any) {
      if (
        err?.code === "SLOT_ALREADY_BOOKED" ||
        err?.code === "NO_SLOTS_AVAILABLE" ||
        err?.code === "DUPLICATE_PATIENT_BOOKING"
      ) {
        return {
          committed: false,
          tokenNo: err?.existingTokenNo || "",
          docId: err?.existingTokenNo || "",
          seq: 0,
          timeSlot: err?.existingSlot || requestedSlot,
          slotWasBumped: false,
          errorCode: err.code,
          errorMessage: err.message,
          shouldFailover: false,
        };
      }

      if (isQuotaOrRateLimitError(err)) {
        markDbQuotaExhausted(targetDb, QUOTA_COOLDOWN_MS);
        console.warn(`Firestore quota exhausted on ${targetKey}; failing over immediately.`);
        return {
          committed: false,
          tokenNo: "",
          docId: "",
          seq: 0,
          timeSlot: requestedSlot,
          slotWasBumped: false,
          errorCode: "resource-exhausted",
          errorMessage: err?.message || "Quota exceeded",
          shouldFailover: true,
        };
      }

      if (isPermissionError(err)) {
        markDbQuotaExhausted(targetDb, PERMISSION_COOLDOWN_MS);
        return {
          committed: false,
          tokenNo: "",
          docId: "",
          seq: 0,
          timeSlot: requestedSlot,
          slotWasBumped: false,
          errorCode: "permission-denied",
          errorMessage: err?.message || "Permission denied",
          shouldFailover: true,
        };
      }

      const isTransientContention =
        err?.code === "aborted" ||
        err?.code === "failed-precondition" ||
        /aborted|contention|retry/i.test(err?.message || "");

      if (isTransientContention && attempt < maxOuterRetries - 1) {
        await new Promise((r) => setTimeout(r, 50 + attempt * 40 + Math.floor(Math.random() * 120)));
        continue;
      }

      console.warn(`commitAtomicAppointment warning on ${targetKey}:`, err?.code, err?.message);
      return {
        committed: false,
        tokenNo: "",
        docId: "",
        seq: 0,
        timeSlot: requestedSlot,
        slotWasBumped: false,
        errorCode: err?.code || "TX_FAILED",
        errorMessage: err?.message || "Transaction failed",
        shouldFailover: true,
      };
    }
  }

  return {
    committed: false,
    tokenNo: "",
    docId: "",
    seq: 0,
    timeSlot: requestedSlot,
    slotWasBumped: false,
    errorCode: "TX_RETRY_EXHAUSTED",
    errorMessage: "Could not acquire transaction after retries.",
    shouldFailover: true,
  };
}

/**
 * Fast, single-roundtrip atomic Firestore transaction with automatic circuit-breaker failover:
 * 1. Skips any Firestore project whose quota cooldown is active (0ms overhead, zero 429 errors).
 * 2. Runs `maxAttempts: 1` inside `runTransaction` so quota failures fail over to `fallbackDbs` immediately
 *    instead of burning 10s on 5 SDK retries.
 * 3. Guarantees unique monotonic token allocation (`counters/bookingSequence` + `minFloorSeq` safety floor)
 *    with zero overwrites (`merge: false`) and atomic `slot_locks/{fac_date_slot}` reservation.
 */
export async function commitAtomicAppointment(params: AtomicBookingParams): Promise<AtomicBookingResult> {
  const {
    db,
    fallbackDbs = [],
    prefix = "ESI",
    suffix = "DISP",
    requestedDate,
    requestedSlot,
    facilityName,
    minFloorSeq = 0,
    autoBumpSlot = true,
    skipSlotLock = false,
    patientLockKey,
    buildRecord,
  } = params;

  // Build ordered, de-duplicated candidate DB list
  const candidateDbs: any[] = [];
  const seenKeys = new Set<string>();
  for (const cand of [db, ...fallbackDbs]) {
    if (!cand) continue;
    const key = getDbProjectKey(cand);
    if (key && seenKeys.has(key)) continue;
    if (key) seenKeys.add(key);
    candidateDbs.push(cand);
  }

  if (candidateDbs.length === 0) {
    return {
      committed: false,
      tokenNo: "",
      docId: "",
      seq: 0,
      timeSlot: requestedSlot,
      slotWasBumped: false,
      errorCode: "NO_DB",
      errorMessage: "Database instance unavailable.",
    };
  }

  // Build ordered slot candidates starting with requestedSlot, then subsequent open slots
  const slotCandidates: string[] = [];
  if (requestedSlot) slotCandidates.push(requestedSlot);
  if (autoBumpSlot && Array.isArray(ALL_OPD_TIME_SLOTS)) {
    const startIdx = ALL_OPD_TIME_SLOTS.findIndex((s) => areSlotsMatching(s, requestedSlot));
    const orderedRest =
      startIdx >= 0
        ? [...ALL_OPD_TIME_SLOTS.slice(startIdx + 1), ...ALL_OPD_TIME_SLOTS.slice(0, startIdx)]
        : ALL_OPD_TIME_SLOTS;
    for (const s of orderedRest) {
      if (isLunchSlot(s)) continue;
      if (isSlotInPast(s, requestedDate)) continue;
      if (!slotCandidates.some((c) => areSlotsMatching(c, s))) {
        slotCandidates.push(s);
      }
      if (slotCandidates.length >= ALL_OPD_TIME_SLOTS.length) break;
    }
  }

  let lastResult: AtomicBookingResult | null = null;
  for (let idx = 0; idx < candidateDbs.length; idx++) {
    const targetDb = candidateDbs[idx];
    if (isDbQuotaExhausted(targetDb)) {
      continue;
    }

    const res = await runAtomicTransactionOnSingleDb({
      targetDb,
      prefix,
      suffix,
      requestedDate,
      requestedSlot,
      facilityName,
      minFloorSeq,
      slotCandidates,
      autoBumpSlot,
      skipSlotLock,
      patientLockKey,
      // Use maxAttempts: 1 so SDK never loops 5x with backoff on 429/quota errors
      maxSdkAttempts: 1,
      buildRecord,
    });

    if (res.committed) {
      // Best-effort non-blocking mirror of slot_locks to fallback DBs so failover DBs stay aware of claimed slots
      if (!skipSlotLock && facilityName && requestedDate && res.timeSlot) {
        const lockId = buildSlotLockId(facilityName, requestedDate, res.timeSlot);
        const lockPayload = {
          tokenNo: res.tokenNo,
          docId: res.docId,
          date: requestedDate,
          timeSlot: res.timeSlot,
          facilityName,
          status: "active",
          updatedAt: Date.now(),
        };
        candidateDbs.forEach((otherDb) => {
          const otherKey = getDbProjectKey(otherDb);
          if (otherKey === "ekms-app" || otherKey === "triage-cases-settings") return;
          if (otherDb && otherDb !== targetDb && !isDbQuotaExhausted(otherDb)) {
            setDoc(doc(otherDb, "slot_locks", lockId), lockPayload, { merge: true }).catch(() => {});
            if (patientLockKey) {
              setDoc(doc(otherDb, "patient_booking_locks", patientLockKey), lockPayload, { merge: true }).catch(() => {});
            }
          }
        });
      }
      return res;
    }

    lastResult = res;
    if (!res.shouldFailover) {
      return res;
    }
  }

  return (
    lastResult || {
      committed: false,
      tokenNo: "",
      docId: "",
      seq: 0,
      timeSlot: requestedSlot,
      slotWasBumped: false,
      errorCode: "ALL_DBS_EXHAUSTED",
      errorMessage: "All configured booking databases unavailable or quota-limited.",
    }
  );
}

/**
 * Atomically move an existing appointment's `slot_locks` reservation when rescheduling:
 * checks new slot lock is free, cancels old slot lock, and claims new slot lock.
 */
export async function atomicRescheduleSlotLock(params: {
  dbs: any[];
  oldFacilityName?: string;
  oldDate?: string;
  oldSlot?: string;
  newFacilityName: string;
  newDate: string;
  newSlot: string;
  tokenNo: string;
  docId: string;
}): Promise<{ ok: boolean; errorCode?: string; errorMessage?: string }> {
  const {
    dbs,
    oldFacilityName,
    oldDate,
    oldSlot,
    newFacilityName,
    newDate,
    newSlot,
    tokenNo,
    docId,
  } = params;

  const newLockId = buildSlotLockId(newFacilityName, newDate, newSlot);
  const oldLockId =
    oldFacilityName && oldDate && oldSlot
      ? buildSlotLockId(oldFacilityName, oldDate, oldSlot)
      : "";

  const healthyDbs = dbs.filter((d) => d && !isDbQuotaExhausted(d));
  const primaryTarget = healthyDbs[0];
  if (!primaryTarget) return { ok: true };

  try {
    await runTransaction(
      primaryTarget,
      async (tx) => {
        const newLockRef = doc(primaryTarget, "slot_locks", newLockId);
        const newLockSnap = await tx.get(newLockRef);
        if (newLockSnap.exists()) {
          const lockData = newLockSnap.data() || {};
          const sameToken =
            String(lockData.tokenNo || "").trim() === tokenNo ||
            String(lockData.docId || "").trim() === docId;
          if (!sameToken && lockData.status !== "cancelled") {
            const linkedToken = String(lockData.tokenNo || lockData.docId || "").trim();
            if (linkedToken) {
              const linkedSnap = await tx.get(doc(primaryTarget, "dispensary_appointments", linkedToken));
              const linkedStatus = String(linkedSnap.data()?.status || "").toLowerCase();
              if (linkedSnap.exists() && linkedStatus !== "cancelled") {
                const err: any = new Error(`Slot ${newSlot} is already locked for ${newFacilityName} on ${newDate}.`);
                err.code = "SLOT_ALREADY_BOOKED";
                throw err;
              }
            }
          }
        }

        if (oldLockId && oldLockId !== newLockId) {
          tx.set(
            doc(primaryTarget, "slot_locks", oldLockId),
            { status: "cancelled", updatedAt: Date.now() },
            { merge: true }
          );
        }

        tx.set(newLockRef, {
          tokenNo,
          docId,
          date: newDate,
          timeSlot: newSlot,
          facilityName: newFacilityName,
          status: "active",
          updatedAt: Date.now(),
        });
      },
      { maxAttempts: 1 }
    );
    return { ok: true };
  } catch (err: any) {
    if (err?.code === "SLOT_ALREADY_BOOKED") {
      return { ok: false, errorCode: err.code, errorMessage: err.message };
    }
    if (isQuotaOrRateLimitError(err)) markDbQuotaExhausted(primaryTarget);
    return { ok: true };
  }
}

/**
 * Mark an appointment's `slot_locks` doc as cancelled across healthy DBs so the time slot opens immediately.
 */
export async function atomicReleaseSlotLock(params: {
  dbs: any[];
  facilityName?: string;
  dateStr?: string;
  timeSlot?: string;
  patientLockKey?: string;
}): Promise<void> {
  const { dbs, facilityName, dateStr, timeSlot, patientLockKey } = params;
  if (!facilityName || !dateStr || !timeSlot) return;
  const lockId = buildSlotLockId(facilityName, dateStr, timeSlot);
  const seen = new Set<string>();
  await Promise.allSettled(
    dbs
      .filter((d) => {
        if (!d || isDbQuotaExhausted(d)) return false;
        const k = getDbProjectKey(d);
        if (k === "ekms-app" || k === "triage-cases-settings") return false;
        if (k && seen.has(k)) return false;
        if (k) seen.add(k);
        return true;
      })
      .map((targetDb) =>
        runTransaction(
          targetDb,
          async (tx) => {
            tx.set(doc(targetDb, "slot_locks", lockId), { status: "cancelled", updatedAt: Date.now() }, { merge: true });
            if (patientLockKey) {
              tx.set(doc(targetDb, "patient_booking_locks", patientLockKey), { status: "cancelled", updatedAt: Date.now() }, { merge: true });
            }
          },
          { maxAttempts: 1 }
        ).catch((e: any) => {
          if (isQuotaOrRateLimitError(e)) markDbQuotaExhausted(targetDb);
        })
      )
  );
}

/**
 * Atomically allocate a strictly unique sequential Case Reference (e.g. CA0286AB01)
 * using `counters/caseSequence` so concurrent Vercel serverless instances never collide
 * or overwrite each other's Case History / Google Sheet rows.
 */
export async function allocateAtomicCaseRef(existingCases: any[] = []): Promise<string> {
  let floorIdx = 285; // Safety floor above historical 2026-12-06 cases
  if (Array.isArray(existingCases)) {
    for (const c of existingCases) {
      if (!c) continue;
      const ref = typeof c === "string" ? c : (c.case_ref || c.case_id || c.caseId || c.id || "");
      const idx = caseIdToGlobalIndex(ref);
      if (idx !== null && idx > floorIdx) floorIdx = idx;
    }
  }

  const counterDbs = [getBookingDb(), bookingDb, getOldBookingDb()].filter(
    (d, i, arr) => d && !isDbQuotaExhausted(d) && arr.indexOf(d) === i
  );
  const casesDb = getCasesSettingsDb();

  for (const targetDb of counterDbs) {
    try {
      const refStr = await runTransaction(
        targetDb,
        async (tx) => {
          const counterRef = doc(targetDb, "counters", "caseSequence");
          const snap = await tx.get(counterRef);
          const storedIdx = snap.exists() ? Number(snap.data()?.lastIndex) : -1;
          let nextIdx = Math.max(!isNaN(storedIdx) ? storedIdx : -1, floorIdx) + 1;
          let candidate = globalIndexToCaseId(nextIdx);

          // Check up to 15 sequential candidates against cases collection if same or accessible
          if (casesDb && targetDb === casesDb) {
            for (let k = 0; k < 15; k++) {
              const existingCaseSnap = await tx.get(doc(casesDb, "cases", candidate));
              if (!existingCaseSnap.exists()) break;
              nextIdx++;
              candidate = globalIndexToCaseId(nextIdx);
            }
          }

          tx.set(
            counterRef,
            { lastIndex: nextIdx, lastCaseRef: candidate, updatedAt: Date.now() },
            { merge: true }
          );
          return candidate;
        },
        { maxAttempts: 2 }
      );
      if (refStr) return refStr;
    } catch (err: any) {
      if (isQuotaOrRateLimitError(err)) markDbQuotaExhausted(targetDb);
    }
  }

  return generateNextCaseRef(existingCases);
}
