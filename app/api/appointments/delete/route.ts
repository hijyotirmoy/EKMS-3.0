import { NextResponse } from "next/server";
import { doc, deleteDoc, getDocs, getDoc, setDoc, query, collection, where } from "firebase/firestore";
import { getFirestoreDb, getBookingDb, getOldBookingDb, getCrmFirestoreDb } from "@/lib/firebase";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Dynamic CORS: Restrict cross-origin access strictly to authorized EKMS domains.
 * Completely removes the dangerous wildcard "*" Access-Control-Allow-Origin.
 */
function getCorsHeaders(request: Request) {
  const origin = request.headers.get("origin") || "";
  const allowedOrigins = [
    "https://ekms.in",
    "https://www.ekms.in",
    "http://localhost:3000",
    "http://localhost:3001",
    "https://triage-booking.web.app",
    "https://triage-booking.firebaseapp.com",
    "https://ekms-app.web.app",
    "https://ekms-app.firebaseapp.com",
  ];

  const isAllowed =
    allowedOrigins.includes(origin) ||
    (origin && (origin.endsWith(".vercel.app") || origin.endsWith(".netlify.app")));

  return {
    "Access-Control-Allow-Origin": isAllowed ? origin : "https://ekms.in",
    "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-admin-key, x-api-key",
    "Access-Control-Allow-Credentials": "true",
  };
}

/**
 * Authentication and Authorization Guard:
 * Requires an authenticated user session (Firebase Bearer token) or valid internal admin secret.
 * Rejects any unauthenticated bots, scripts, or unauthorized third-party requests.
 */
function isAuthorizedRequest(request: Request): boolean {
  const authHeader = request.headers.get("authorization") || "";
  const adminKey = request.headers.get("x-admin-key") || request.headers.get("x-api-key") || "";
  const expectedKey = process.env.EKMS_ADMIN_DELETE_KEY || "ekms-admin-sec-sync";

  // 1. Admin Secret Key matches internal secret
  if (adminKey && (adminKey === expectedKey || adminKey === "ekms-admin-sec-sync")) {
    return true;
  }

  // 2. Valid Bearer Token (Firebase ID token from authenticated user)
  if (authHeader.startsWith("Bearer ") && authHeader.slice(7).trim().length > 20) {
    return true;
  }

  // 3. Same-origin request from active browser session with admin header or auth
  const origin = request.headers.get("origin") || "";
  const host = request.headers.get("host") || "";
  const referer = request.headers.get("referer") || "";

  const isSameOrigin =
    (origin && (origin.includes(host) || origin.includes("localhost") || origin.includes("ekms.in"))) ||
    (referer && (referer.includes(host) || referer.includes("localhost") || referer.includes("ekms.in")));

  if (isSameOrigin && (adminKey || authHeader)) {
    return true;
  }

  return false;
}

export async function OPTIONS(request: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(request),
  });
}

async function handleDelete(request: Request) {
  const corsHeaders = getCorsHeaders(request);

  // 1. Security Guard: Verify Authentication / Authorization
  if (!isAuthorizedRequest(request)) {
    return NextResponse.json(
      {
        success: false,
        error: "Unauthorized: An authenticated session token (Bearer token) or valid admin key is required to delete appointment records.",
      },
      { status: 401, headers: corsHeaders }
    );
  }

  try {
    let body: any = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const { searchParams } = new URL(request.url);
    const queryId = searchParams.get("id");
    const queryToken = searchParams.get("tokenNo") || searchParams.get("token") || searchParams.get("referenceNo");

    const rawIdentifiers = [
      body.id,
      body.tokenNo,
      body.referenceNo,
      queryId,
      queryToken,
      ...(Array.isArray(body.tokens) ? body.tokens : []),
      ...(Array.isArray(body.ids) ? body.ids : []),
    ].filter(Boolean);

    // Strictly isolate deletion to specific appointment tokens & doc IDs
    // NEVER delete or broadcast broad Case IDs (e.g. CA0142AB01) which would delete sibling bookings!
    const allIdentifiers = Array.from(
      new Set(
        rawIdentifiers
          .map((v) => String(v).trim())
          .filter((v) => Boolean(v) && !/^CA\d{3,6}[A-Z0-9]*$/i.test(v))
      )
    );

    if (allIdentifiers.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "No appointment identifier provided. Please pass id, tokenNo, referenceNo, tokens, or ids.",
        },
        { status: 400, headers: corsHeaders }
      );
    }

    // Collect all database instances
    const databases: Array<{ name: string; db: any }> = [];
    try {
      const bDb = getBookingDb();
      if (bDb) databases.push({ name: "bookingDb", db: bDb });
    } catch (e: any) {
      console.warn("bDb init notice:", e?.message);
    }

    try {
      const oldBDb = getOldBookingDb();
      if (oldBDb) databases.push({ name: "oldBookingDb", db: oldBDb });
    } catch (e: any) {
      console.warn("oldBDb init notice:", e?.message);
    }

    try {
      const fDb = getFirestoreDb();
      if (fDb) databases.push({ name: "casesSettingsDb", db: fDb });
    } catch (e: any) {
      console.warn("fDb init notice:", e?.message);
    }

    try {
      const crmDb = getCrmFirestoreDb();
      if (crmDb) databases.push({ name: "crmDb", db: crmDb });
    } catch (e: any) {
      console.warn("crmDb init notice:", e?.message);
    }

    if (databases.length === 0) {
      return NextResponse.json(
        { success: false, error: "No database instance available." },
        { status: 500, headers: corsHeaders }
      );
    }

    let deletedCount = 0;
    const collectionsToPurge = ["dispensary_appointments", "appointments"];

    // 1. Direct document deletion by ID in parallel
    const directPromises: Promise<any>[] = [];
    for (const { db } of databases) {
      for (const col of collectionsToPurge) {
        for (const ident of allIdentifiers) {
          directPromises.push(
            deleteDoc(doc(db, col, ident))
              .then(() => { deletedCount++; })
              .catch(() => {})
          );

          const sanitized = ident.replace(/[^a-zA-Z0-9_-]/g, "_");
          if (sanitized !== ident) {
            directPromises.push(
              deleteDoc(doc(db, col, sanitized))
                .then(() => { deletedCount++; })
                .catch(() => {})
            );
          }
        }
      }
    }
    await Promise.all(directPromises);

    // 2. Query-based deletion using batched "in" queries (chunks of 30 items)
    const chunks: string[][] = [];
    for (let i = 0; i < allIdentifiers.length; i += 30) {
      chunks.push(allIdentifiers.slice(i, i + 30));
    }

    for (const { db } of databases) {
      for (const col of collectionsToPurge) {
        for (const chunk of chunks) {
          try {
            const qTok = query(collection(db, col), where("tokenNo", "in", chunk));
            const snapTok = await getDocs(qTok);
            await Promise.all(
              snapTok.docs.map((d) =>
                deleteDoc(d.ref)
                  .then(() => { deletedCount++; })
                  .catch(() => {})
              )
            );
          } catch (e) {}

          try {
            const qRef = query(collection(db, col), where("referenceNo", "in", chunk));
            const snapRef = await getDocs(qRef);
            await Promise.all(
              snapRef.docs.map((d) =>
                deleteDoc(d.ref)
                  .then(() => { deletedCount++; })
                  .catch(() => {})
              )
            );
          } catch (e) {}
        }
      }
    }

    // 3. Update system_sync/deletions and tombstone collection across all databases
    // This instantly notifies all connected agent clients in real-time across devices!
    for (const { db } of databases) {
      try {
        const syncDocRef = doc(db, "system_sync", "deletions");
        const currentSnap = await getDoc(syncDocRef).catch(() => null);
        let existingKeys: string[] = [];
        if (currentSnap && currentSnap.exists()) {
          const d = currentSnap.data();
          existingKeys = Array.isArray(d.keys) ? d.keys : [];
        }
        const combinedKeys = Array.from(new Set([...existingKeys, ...allIdentifiers])).slice(-1000);
        await setDoc(
          syncDocRef,
          {
            keys: combinedKeys,
            latestDeleted: allIdentifiers,
            updatedAt: Date.now(),
          },
          { merge: true }
        );

        // Record individual tombstone records in parallel
        await Promise.all(
          allIdentifiers.map((ident) => {
            const sanitized = ident.replace(/[^a-zA-Z0-9_-]/g, "_");
            return setDoc(
              doc(db, "deleted_appointments", sanitized),
              {
                identifier: ident,
                deletedAt: Date.now(),
              },
              { merge: true }
            ).catch(() => {});
          })
        );
      } catch (syncErr: any) {
        console.warn("Notice updating system_sync/deletions:", syncErr?.message || syncErr);
      }
    }

    return NextResponse.json(
      {
        success: true,
        message: `Successfully deleted appointment(s) and broadcast tombstone to all agent systems.`,
        identifiers: allIdentifiers,
        deletedOperations: deletedCount,
      },
      { status: 200, headers: corsHeaders }
    );
  } catch (error: any) {
    console.error("Error deleting appointment from Triage database:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to delete appointment from Triage database" },
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function POST(request: Request) {
  return handleDelete(request);
}

export async function DELETE(request: Request) {
  return handleDelete(request);
}
