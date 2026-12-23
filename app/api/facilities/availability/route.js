import { NextResponse } from "next/server";
import { getFirestoreContext } from "@/lib/db";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// In-memory fallback availability map
let serverAvailabilityMap = {};
let isLoadedFromDb = false;

async function loadFromDbIfNeeded() {
  if (isLoadedFromDb && Object.keys(serverAvailabilityMap).length > 0) return;
  try {
    const ctx = await getFirestoreContext();
    if (ctx) {
      if (ctx.type === "admin") {
        const snap = await ctx.db.collection("system_meta").doc("facility_availability").get();
        if (snap.exists) {
          const loaded = snap.data()?.availability;
          if (loaded && typeof loaded === "object") {
            serverAvailabilityMap = loaded;
            isLoadedFromDb = true;
            return;
          }
        }
        isLoadedFromDb = true;
        return;
      } else {
        const { doc, getDoc } = await import("firebase/firestore");
        const snap = await getDoc(doc(ctx.db, "system_meta", "facility_availability"));
        if (snap.exists()) {
          const loaded = snap.data()?.availability;
          if (loaded && typeof loaded === "object") {
            serverAvailabilityMap = loaded;
            isLoadedFromDb = true;
            return;
          }
        }
        isLoadedFromDb = true;
        return;
      }
    }
  } catch (e) {
    console.warn("Could not load facility availability from Firestore:", e.message);
    // Keep isLoadedFromDb = false so next request retries instead of caching empty {}
  }
}

export async function GET() {
  await loadFromDbIfNeeded();
  const hasEntries = Object.keys(serverAvailabilityMap).length > 0;
  return NextResponse.json(
    {
      success: true,
      availability: serverAvailabilityMap,
      updatedAt: Date.now(),
    },
    {
      headers: {
        "Cache-Control": hasEntries
          ? "public, s-maxage=30, stale-while-revalidate=120"
          : "no-store",
      },
    }
  );
}

export async function POST(request) {
  try {
    const body = await request.json();
    const map = body?.availability || body || {};
    const shouldReplace = Boolean(body?.replace);

    // Guard against accidental empty overwrites unless explicitly requested
    if (shouldReplace && Object.keys(map).length === 0 && Object.keys(serverAvailabilityMap).length > 0 && !body?.allowEmpty) {
      return NextResponse.json({
        success: true,
        availability: serverAvailabilityMap,
        preserved: true,
      });
    }

    if (shouldReplace) {
      serverAvailabilityMap = { ...map };
    } else {
      serverAvailabilityMap = { ...serverAvailabilityMap, ...map };
    }
    isLoadedFromDb = true;

    // Persist to Firestore
    try {
      const ctx = await getFirestoreContext();
      if (ctx) {
        if (ctx.type === "admin") {
          await ctx.db.collection("system_meta").doc("facility_availability").set(
            { availability: serverAvailabilityMap, updatedAt: Date.now() },
            { merge: !shouldReplace }
          );
        } else {
          const { doc, setDoc } = await import("firebase/firestore");
          await setDoc(
            doc(ctx.db, "system_meta", "facility_availability"),
            { availability: serverAvailabilityMap, updatedAt: Date.now() },
            { merge: !shouldReplace }
          );
        }
      }
    } catch (e) {
      console.warn("Failed to persist facility availability to Firestore:", e.message);
    }

    return NextResponse.json({
      success: true,
      availability: serverAvailabilityMap,
      message: "Facility availability updated globally across all users",
    });
  } catch (err) {
    return NextResponse.json(
      { detail: `Failed to update facility availability: ${err.message}` },
      { status: 500 }
    );
  }
}
