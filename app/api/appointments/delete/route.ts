import { NextResponse } from "next/server";
import { doc, deleteDoc, getDocs, getDoc, setDoc, query, collection, where } from "firebase/firestore";
import { getFirestoreDb, getBookingDb, getOldBookingDb, getCrmFirestoreDb } from "@/lib/firebase";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key",
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

async function handleDelete(request: Request) {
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
        { status: 400, headers: CORS_HEADERS }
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
      const crmDb = getCrmFirestoreDb();
      if (crmDb) databases.push({ name: "crmDb", db: crmDb });
    } catch (e: any) {
      console.warn("crmDb init notice:", e?.message);
    }

    try {
      const coreDb = getFirestoreDb();
      if (coreDb) databases.push({ name: "coreDb", db: coreDb });
    } catch (e: any) {
      console.warn("coreDb init notice:", e?.message);
    }

    const targetCollections = ["dispensary_appointments", "appointments"];
    let deletedCount = 0;

    // Chunk identifiers into batches of 30 for Firestore 'in' queries (Firestore limit is 30)
    const chunks: string[][] = [];
    for (let i = 0; i < allIdentifiers.length; i += 30) {
      chunks.push(allIdentifiers.slice(i, i + 30));
    }

    // Direct doc IDs: exact identifiers + sanitized variants
    const directDocIds = Array.from(
      new Set(allIdentifiers.flatMap((id) => [id, id.replace(/[^a-zA-Z0-9_-]/g, "_")]))
    );

    for (const { db } of databases) {
      for (const col of targetCollections) {
        // 1. Direct doc deletion (fast, parallelized per collection)
        await Promise.all(
          directDocIds.map((dId) =>
            deleteDoc(doc(db, col, dId))
              .then(() => { deletedCount++; })
              .catch(() => {})
          )
        );

        // 2. Query matching docs using batched 'in' queries (replaces hundreds of individual scans)
        for (const chunk of chunks) {
          try {
            const qToken = query(collection(db, col), where("tokenNo", "in", chunk));
            const snapToken = await getDocs(qToken);
            await Promise.all(
              snapToken.docs.map((d) =>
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
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (error: any) {
    console.error("Error deleting appointment from Triage database:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to delete appointment from Triage database" },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  return handleDelete(request);
}

export async function DELETE(request: Request) {
  return handleDelete(request);
}
