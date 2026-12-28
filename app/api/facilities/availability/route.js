import { NextResponse } from "next/server";
import { getFirestoreContext } from "@/lib/db";
import { getFirestoreDb, getCasesSettingsDb } from "@/lib/firebase";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// In-memory fallback availability map
let serverAvailabilityMap = {};
let serverUpdatedAt = 0;
let isLoadedFromDb = false;

async function getAllCandidateDbs() {
  const list = [];
  const primaryDb = getFirestoreDb();
  const casesDb = getCasesSettingsDb();
  if (primaryDb) list.push({ db: primaryDb, type: "web" });
  if (casesDb && casesDb !== primaryDb) list.push({ db: casesDb, type: "web" });
  if (list.length === 0) {
    const ctx = await getFirestoreContext();
    if (ctx) list.push(ctx);
  }
  return list;
}

async function loadFromDbIfNeeded(force = false) {
  if (!force && isLoadedFromDb && Object.keys(serverAvailabilityMap).length > 0) return;
  try {
    const dbs = await getAllCandidateDbs();
    const { doc, getDoc } = await import("firebase/firestore");
    let bestMap = null;
    let bestTs = serverUpdatedAt;

    for (const ctx of dbs) {
      try {
        if (ctx.type === "admin") {
          const snap = await ctx.db.collection("system_meta").doc("facility_availability_v3").get();
          if (snap.exists) {
            const data = snap.data() || {};
            const loaded = data.availability;
            const dbTs = Number(data.updatedAt || 0);
            if (loaded && typeof loaded === "object" && Object.keys(loaded).length > 0 && (!bestMap || dbTs >= bestTs)) {
              bestMap = loaded;
              bestTs = dbTs;
            }
          }
        } else {
          const snap = await getDoc(doc(ctx.db, "system_meta", "facility_availability_v3"));
          if (snap.exists()) {
            const data = snap.data() || {};
            const loaded = data.availability;
            const dbTs = Number(data.updatedAt || 0);
            if (loaded && typeof loaded === "object" && Object.keys(loaded).length > 0 && (!bestMap || dbTs >= bestTs)) {
              bestMap = loaded;
              bestTs = dbTs;
            }
          }
        }
      } catch (_) {}
    }

    if (bestMap) {
      serverAvailabilityMap = bestMap;
      serverUpdatedAt = bestTs;
      isLoadedFromDb = true;
    }
  } catch (e) {
    console.warn("Could not load facility availability from Firestore:", e.message);
  }
}

export async function GET() {
  await loadFromDbIfNeeded(true);
  return NextResponse.json(
    {
      success: true,
      availability: serverAvailabilityMap,
      updatedAt: serverUpdatedAt,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function POST(request) {
  try {
    await loadFromDbIfNeeded(true);
    const body = await request.json();
    const map = body?.availability || body || {};
    const shouldReplace = Boolean(body?.replace);
    const reqTs = Number(body?.updatedAt || Date.now());

    // Guard against accidental empty overwrites unless explicitly requested
    if (Object.keys(map).length === 0 && Object.keys(serverAvailabilityMap).length > 0 && !body?.allowEmpty) {
      return NextResponse.json({
        success: true,
        availability: serverAvailabilityMap,
        updatedAt: serverUpdatedAt,
        preserved: true,
      });
    }

    if (shouldReplace) {
      serverAvailabilityMap = { ...map };
    } else {
      serverAvailabilityMap = { ...serverAvailabilityMap, ...map };
    }
    serverUpdatedAt = Math.max(serverUpdatedAt, reqTs);
    isLoadedFromDb = true;

    // Persist to all available Firestore projects (primary ekms-app + casesSettingsDb)
    try {
      const dbs = await getAllCandidateDbs();
      const { doc, setDoc } = await import("firebase/firestore");
      await Promise.allSettled(
        dbs.map(async (ctx) => {
          if (ctx.type === "admin") {
            await ctx.db.collection("system_meta").doc("facility_availability_v3").set(
              { availability: serverAvailabilityMap, updatedAt: serverUpdatedAt },
              { merge: !shouldReplace }
            );
          } else {
            await setDoc(
              doc(ctx.db, "system_meta", "facility_availability_v3"),
              { availability: serverAvailabilityMap, updatedAt: serverUpdatedAt },
              { merge: !shouldReplace }
            );
          }
        })
      );
    } catch (e) {
      console.warn("Failed to persist facility availability to Firestore:", e.message);
    }

    return NextResponse.json({
      success: true,
      availability: serverAvailabilityMap,
      updatedAt: serverUpdatedAt,
      message: "Facility availability updated globally across all users",
    });
  } catch (err) {
    return NextResponse.json(
      { detail: `Failed to update facility availability: ${err.message}` },
      { status: 500 }
    );
  }
}
