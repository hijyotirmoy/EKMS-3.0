import { doc, runTransaction, getDocs, collection, query, orderBy, limit } from "firebase/firestore";
import { ALL_OPD_TIME_SLOTS, isSlotInPast, isLunchSlot, areSlotsMatching } from "./slotTiming";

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

  // Normalize start time (e.g. "10:03 AM - 10:06 AM" -> "1003am", "02:15 PM..." -> "215pm")
  const startPart = String(timeSlot || "")
    .toLowerCase()
    .split("-")[0]
    .replace(/\b0(\d):/g, "$1:")
    .replace(/[^a-z0-9]/g, "");

  return `${cleanFac || "fac"}__${cleanDate}__${startPart || "slot"}`;
}

export interface AtomicBookingParams {
  db: any;
  prefix?: string;
  suffix?: string;
  requestedDate: string;
  requestedSlot: string;
  facilityName: string;
  minFloorSeq?: number;
  autoBumpSlot?: boolean;
  skipSlotLock?: boolean;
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
  record?: Record<string, any>;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Executes an atomic Firestore transaction that:
 * 1. Allocates a strictly unique monotonic token (reads `counters/bookingSequence` + verifies `dispensary_appointments/{docId}` is free)
 * 2. Atomically checks & claims `slot_locks/{fac_date_slot}` (automatically bumping to the next free slot if taken simultaneously by another agent)
 * 3. Writes the appointment document without ever overwriting an existing patient's booking.
 */
export async function commitAtomicAppointment(params: AtomicBookingParams): Promise<AtomicBookingResult> {
  const {
    db,
    prefix = "ESI",
    suffix = "DISP",
    requestedDate,
    requestedSlot,
    facilityName,
    minFloorSeq = 0,
    autoBumpSlot = true,
    skipSlotLock = false,
    buildRecord,
  } = params;

  if (!db) {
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

  // Seed high-water mark from latest live docs if caller's minFloorSeq might lag behind counters
  let dynamicFloor = minFloorSeq;
  try {
    const recentSnap = await Promise.race([
      getDocs(query(collection(db, "dispensary_appointments"), orderBy("createdAt", "desc"), limit(12))),
      new Promise<any>((_, reject) => setTimeout(() => reject(new Error("timeout")), 700)),
    ]).catch(() => null);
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

  // Build ordered slot candidates starting with requestedSlot, then subsequent open slots on requestedDate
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
      if (slotCandidates.length >= 25) break;
    }
  }

  const maxOuterRetries = 3;
  for (let attempt = 0; attempt < maxOuterRetries; attempt++) {
    try {
      const txResult = await runTransaction(db, async (transaction) => {
        // --- PHASE 1: ALL TRANSACTION READS FIRST ---
        const counterRef = doc(db, "counters", "bookingSequence");
        const counterSnap = await transaction.get(counterRef);

        let counterLast = 0;
        if (counterSnap.exists()) {
          const val = Number(counterSnap.data()?.lastSeq);
          if (!isNaN(val) && val > 0 && val < 200000) {
            counterLast = val;
          }
        }

        // 1A. Find strictly unused sequence & token
        let candidateSeq = Math.max(counterLast, dynamicFloor) + 1;
        let candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
        let candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");

        let tokenChecks = 0;
        while (tokenChecks < 15) {
          const apptCheckRef = doc(db, "dispensary_appointments", candidateDocId);
          const apptCheckSnap = await transaction.get(apptCheckRef);
          if (!apptCheckSnap.exists()) {
            break;
          }
          tokenChecks++;
          candidateSeq++;
          candidateToken = `${prefix}-${String(candidateSeq).padStart(6, "0")}-${suffix}`;
          candidateDocId = candidateToken.replace(/[^a-zA-Z0-9_-]/g, "_");
        }

        // 1B. Atomically find and reserve an un-taken time slot via `slot_locks`
        let chosenSlot = requestedSlot;
        let chosenLockRef: any = null;
        let slotWasBumped = false;

        if (!skipSlotLock && facilityName && requestedDate && slotCandidates.length > 0) {
          let foundFreeSlot = false;
          for (let i = 0; i < slotCandidates.length; i++) {
            const slotCand = slotCandidates[i];
            const lockId = buildSlotLockId(facilityName, requestedDate, slotCand);
            const lockRef = doc(db, "slot_locks", lockId);
            const lockSnap = await transaction.get(lockRef);

            if (!lockSnap.exists()) {
              chosenSlot = slotCand;
              chosenLockRef = lockRef;
              slotWasBumped = i > 0;
              foundFreeSlot = true;
              break;
            }

            // Lock doc exists: check if the linked appointment was cancelled or deleted
            const lockData = lockSnap.data() || {};
            if (lockData.status === "cancelled") {
              chosenSlot = slotCand;
              chosenLockRef = lockRef;
              slotWasBumped = i > 0;
              foundFreeSlot = true;
              break;
            }

            const linkedToken = String(lockData.tokenNo || lockData.docId || "").trim();
            if (linkedToken) {
              const linkedSnap = await transaction.get(doc(db, "dispensary_appointments", linkedToken));
              const linkedStatus = String(linkedSnap.data()?.status || "").toLowerCase();
              if (!linkedSnap.exists() || linkedStatus === "cancelled") {
                chosenSlot = slotCand;
                chosenLockRef = lockRef;
                slotWasBumped = i > 0;
                foundFreeSlot = true;
                break;
              }
            } else {
              // Malformed lock doc without linked token -> safe to reclaim
              chosenSlot = slotCand;
              chosenLockRef = lockRef;
              slotWasBumped = i > 0;
              foundFreeSlot = true;
              break;
            }

            // If caller requested strict no-bump (e.g. manual selection), abort cleanly on first conflict
            if (!autoBumpSlot) {
              const err: any = new Error(`Slot ${slotCand} was just booked by another agent.`);
              err.code = "SLOT_ALREADY_BOOKED";
              throw err;
            }
          }

          if (!foundFreeSlot) {
            const err: any = new Error(`All upcoming OPD slots at ${facilityName} for ${requestedDate} are booked.`);
            err.code = "NO_SLOTS_AVAILABLE";
            throw err;
          }
        }

        // --- PHASE 2: ALL TRANSACTION WRITES ---
        const finalApptRef = doc(db, "dispensary_appointments", candidateDocId);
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

        transaction.set(finalApptRef, finalPayload, { merge: false });

        return {
          tokenNo: candidateToken,
          docId: candidateDocId,
          seq: candidateSeq,
          timeSlot: chosenSlot,
          slotWasBumped,
          record: finalPayload,
        };
      });

      return {
        committed: true,
        ...txResult,
      };
    } catch (err: any) {
      if (err?.code === "SLOT_ALREADY_BOOKED" || err?.code === "NO_SLOTS_AVAILABLE") {
        return {
          committed: false,
          tokenNo: "",
          docId: "",
          seq: 0,
          timeSlot: requestedSlot,
          slotWasBumped: false,
          errorCode: err.code,
          errorMessage: err.message,
        };
      }

      const isTransientContention =
        err?.code === "aborted" ||
        err?.code === "failed-precondition" ||
        /aborted|contention|retry/i.test(err?.message || "");

      if (isTransientContention && attempt < maxOuterRetries - 1) {
        // Brief jitter backoff before retry
        await new Promise((r) => setTimeout(r, 60 + Math.floor(Math.random() * 120)));
        continue;
      }

      console.warn("commitAtomicAppointment warning:", err?.code, err?.message);
      return {
        committed: false,
        tokenNo: "",
        docId: "",
        seq: 0,
        timeSlot: requestedSlot,
        slotWasBumped: false,
        errorCode: err?.code || "TX_FAILED",
        errorMessage: err?.message || "Transaction failed",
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
  };
}
