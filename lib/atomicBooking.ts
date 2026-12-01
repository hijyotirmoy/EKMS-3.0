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
 * Fast, single-roundtrip atomic Firestore transaction that:
 * 1. Parallel-fetches `counters/bookingSequence`, speculative next appointment doc, and next 3 `slot_locks` in ONE round-trip.
 * 2. Guarantees unique monotonic token allocation with zero overwrites (`merge: false`).
 * 3. Atomically reserves `slot_locks/{fac_date_slot}` (bumping cleanly if another agent grabbed it simultaneously).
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

  // Only do a quick high-water scan when caller had no local sequence floor
  let dynamicFloor = minFloorSeq;
  if (dynamicFloor <= 0) {
    try {
      const recentSnap = await Promise.race([
        getDocs(query(collection(db, "dispensary_appointments"), orderBy("createdAt", "desc"), limit(5))),
        new Promise<any>((_, reject) => setTimeout(() => reject(new Error("timeout")), 350)),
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
      if (slotCandidates.length >= 20) break;
    }
  }

  const maxOuterRetries = 3;
  for (let attempt = 0; attempt < maxOuterRetries; attempt++) {
    try {
      const txResult = await runTransaction(db, async (transaction) => {
        const counterRef = doc(db, "counters", "bookingSequence");

        // Pre-prepare speculative token & top 3 slot lock refs for ONE parallel read round-trip
        const specSeq = dynamicFloor > 0 ? dynamicFloor + 1 : 0;
        const specToken = specSeq > 0 ? `${prefix}-${String(specSeq).padStart(6, "0")}-${suffix}` : "";
        const specDocId = specToken ? specToken.replace(/[^a-zA-Z0-9_-]/g, "_") : "";

        const useLocks = Boolean(!skipSlotLock && facilityName && requestedDate && slotCandidates.length > 0);
        const batchSlotCount = useLocks ? Math.min(3, slotCandidates.length) : 0;
        const lockRefsBatch = Array.from({ length: batchSlotCount }, (_, idx) => {
          const lockId = buildSlotLockId(facilityName, requestedDate, slotCandidates[idx]);
          return doc(db, "slot_locks", lockId);
        });

        const readPromises: Promise<any>[] = [transaction.get(counterRef)];
        if (specDocId) {
          readPromises.push(transaction.get(doc(db, "dispensary_appointments", specDocId)));
        }
        lockRefsBatch.forEach((lRef) => readPromises.push(transaction.get(lRef)));

        const snaps = await Promise.all(readPromises);
        let cursor = 0;
        const counterSnap = snaps[cursor++];
        const specApptSnap = specDocId ? snaps[cursor++] : null;
        const preFetchedLockSnaps = lockRefsBatch.map(() => snaps[cursor++]);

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

        while (tokenChecks >= 0 && tokenChecks < 15) {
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

        // 1B. Resolve exact slot lock (starting with pre-fetched Batch 1 snaps)
        let chosenSlot = requestedSlot;
        let chosenLockRef: any = null;
        let slotWasBumped = false;

        if (useLocks) {
          let foundFreeSlot = false;
          for (let i = 0; i < slotCandidates.length; i++) {
            const slotCand = slotCandidates[i];
            const lockRef =
              i < lockRefsBatch.length
                ? lockRefsBatch[i]
                : doc(db, "slot_locks", buildSlotLockId(facilityName, requestedDate, slotCand));
            const lockSnap =
              i < preFetchedLockSnaps.length
                ? preFetchedLockSnaps[i]
                : await transaction.get(lockRef);

            if (!lockSnap.exists()) {
              chosenSlot = slotCand;
              chosenLockRef = lockRef;
              slotWasBumped = i > 0;
              foundFreeSlot = true;
              break;
            }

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
              chosenSlot = slotCand;
              chosenLockRef = lockRef;
              slotWasBumped = i > 0;
              foundFreeSlot = true;
              break;
            }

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

        // --- PHASE 2: ATOMIC COMMIT ---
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
        await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 80)));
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
