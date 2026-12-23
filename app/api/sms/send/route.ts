import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { collection, doc, setDoc, getDocs, deleteDoc, query, orderBy, limit } from "firebase/firestore";
import { logsDb } from "@/lib/firebase";
import { getVerifiedUserFromRequest, isVerifiedAdminEmail } from "@/lib/serverAuth";

const FAST2SMS_ENDPOINT = "https://www.fast2sms.com/dev/bulkV2";

function formatDateDDMMYYYY(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(dateStr || "");
}

function formatDispensaryForSms(name: string): string {
  const cleaned = String(name || "").trim();
  return cleaned || "ESIS Dispensary";
}

function extractStartTime(slotStr: string): string {
  const raw = String(slotStr || "").trim();
  if (!raw) return "";
  const parts = raw.split(/\s*(?:-|–|to)\s*/i);
  const start = (parts[0] || raw).trim();
  if (/\b(am|pm)\b/i.test(start)) {
    return start.replace(/\s*(am|pm)/i, (_, p) => ` ${p.toUpperCase()}`);
  }
  const endMeridiem = raw.match(/\b(am|pm)\b/i)?.[1]?.toUpperCase();
  if (endMeridiem) {
    return `${start} ${endMeridiem}`;
  }
  const hourMatch = start.match(/^(\d{1,2}):(\d{2})/);
  if (hourMatch) {
    const h = parseInt(hourMatch[1], 10);
    return `${start} ${h >= 12 || h < 7 ? "PM" : "AM"}`;
  }
  return start;
}

const SMS_COLLECTION = "Appt sms";

async function saveSmsReceipt(receipt: Record<string, any>) {
  try {
    if (!logsDb) return;
    await setDoc(doc(logsDb, SMS_COLLECTION, receipt.id), receipt, { merge: true });
  } catch (e) {
    console.warn("Appt sms write notice:", (e as any)?.message);
  }
}

export async function GET(request: Request) {
  try {
    const verifiedUser = await getVerifiedUserFromRequest(request);
    if (!verifiedUser) {
      return NextResponse.json({ success: false, logs: [], error: "Unauthorized" }, { status: 401 });
    }
    if (!(await isVerifiedAdminEmail(verifiedUser.email))) {
      return NextResponse.json({ success: false, logs: [], error: "Forbidden: Admin access required" }, { status: 403 });
    }
    if (!logsDb) {
      return NextResponse.json({ success: true, logs: [] }, { status: 200 });
    }
    const snap = await getDocs(
      query(collection(logsDb, SMS_COLLECTION), orderBy("timestamp", "desc"), limit(500))
    );
    const logs = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    return NextResponse.json({ success: true, logs }, { status: 200 });
  } catch (err: any) {
    const isPerm = String(err?.code || err?.message || "").toLowerCase().includes("permission");
    if (isPerm) {
      return NextResponse.json(
        {
          success: false,
          logs: [],
          needsRule: true,
          error: 'Missing Firestore rule for "Appt sms" collection in ekms-logs.',
        },
        { status: 200 }
      );
    }
    return NextResponse.json(
      { success: false, logs: [], error: err?.message || "Failed to load SMS logs." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const verifiedUser = await getVerifiedUserFromRequest(request);
    if (!verifiedUser) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    if (!(await isVerifiedAdminEmail(verifiedUser.email))) {
      return NextResponse.json({ success: false, error: "Forbidden: Admin access required" }, { status: 403 });
    }
    if (!logsDb) {
      return NextResponse.json({ success: true }, { status: 200 });
    }
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (id) {
      await deleteDoc(doc(logsDb, SMS_COLLECTION, id));
      return NextResponse.json({ success: true, deleted: 1 }, { status: 200 });
    }
    const body = await request.json().catch(() => null);
    if (body && Array.isArray(body.ids) && body.ids.length > 0) {
      await Promise.allSettled(
        body.ids.map((docId: string) => deleteDoc(doc(logsDb, SMS_COLLECTION, String(docId))))
      );
      return NextResponse.json({ success: true, deleted: body.ids.length }, { status: 200 });
    }
    const snap = await getDocs(
      query(collection(logsDb, SMS_COLLECTION), orderBy("timestamp", "desc"), limit(500))
    );
    await Promise.allSettled(snap.docs.map((d) => deleteDoc(d.ref)));
    return NextResponse.json({ success: true, deleted: snap.size }, { status: 200 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete SMS logs." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const verifiedUser = await getVerifiedUserFromRequest(request);
    if (!verifiedUser) {
      return NextResponse.json({ success: false, error: "Unauthorized: Login required to send SMS." }, { status: 401 });
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid request payload." }, { status: 400 });
    }

    const rawPhone = String(body.phone || "").replace(/\D/g, "");
    const cleanPhone = rawPhone.length >= 10 ? rawPhone.slice(-10) : "";
    if (!/^[6-9]\d{9}$/.test(cleanPhone) && cleanPhone.length !== 10) {
      return NextResponse.json(
        { success: false, error: "Valid 10-digit mobile number is required for SMS." },
        { status: 400 }
      );
    }

    const apiKey = (process.env.FAST2SMS_API_KEY || "").trim().replace(/^["']|["']$/g, "");
    const route = (process.env.FAST2SMS_ROUTE || "q").trim() || "q";

    const tokenNo = String(body.tokenNo || "").trim();
    const patientName = String(body.patientName || "Beneficiary").trim();
    const dispensaryRaw = String(body.dispensary || body.dispensaryName || "ESIS Dispensary").trim();
    const shortDispensary = formatDispensaryForSms(dispensaryRaw);
    const formattedDate = formatDateDDMMYYYY(String(body.date || ""));
    const timeSlot = String(body.timeSlot || "").trim();
    const startTime = extractStartTime(timeSlot);
    const sentAt = new Date().toISOString();
    const timestamp = Date.now();
    const receiptId = `sms_${timestamp}_${randomUUID().slice(0, 6)}`;

    const renderedMessage =
      typeof body.customMessage === "string" && body.customMessage.trim()
        ? body.customMessage.trim()
        : `Your appointment at ${shortDispensary} is confirmed for ${startTime} on ${formattedDate}. Token: ${tokenNo}. For any ESIC related queries, call 7662800000.`;

    if (!apiKey) {
      const errMsg = "FAST2SMS_API_KEY is not configured in .env.local.";
      await saveSmsReceipt({
        id: receiptId,
        tokenNo,
        patientName,
        phone: cleanPhone,
        dispensary: dispensaryRaw,
        date: String(body.date || ""),
        timeSlot,
        startTime,
        renderedMessage,
        status: "failed",
        provider: "fast2sms",
        route,
        messageId: `ERR-${randomUUID().slice(0, 8).toUpperCase()}`,
        error: errMsg,
        sentBy: String(body.sentBy || ""),
        sentByEmail: String(body.sentByEmail || ""),
        sentAt,
        timestamp,
      });
      return NextResponse.json(
        {
          success: false,
          error: errMsg,
        },
        { status: 400 }
      );
    }

    const res = await fetch(FAST2SMS_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        route,
        message: renderedMessage,
        language: "english",
        flash: 0,
        numbers: cleanPhone,
      }),
    });

    const rawText = await res.text();
    let f2sData: Record<string, unknown> | null = null;
    try {
      f2sData = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      f2sData = null;
    }

    if (!res.ok || !f2sData?.return) {
      const msgField = f2sData?.message;
      const errMsg =
        (Array.isArray(msgField)
          ? msgField.join(", ")
          : typeof msgField === "string"
          ? msgField
          : rawText.slice(0, 200)) || `Fast2SMS HTTP ${res.status}`;
      const failedReceipt = {
        id: receiptId,
        tokenNo,
        patientName,
        phone: cleanPhone,
        dispensary: dispensaryRaw,
        date: String(body.date || ""),
        timeSlot,
        startTime,
        renderedMessage,
        status: "failed",
        provider: "fast2sms",
        route,
        messageId: `ERR-${randomUUID().slice(0, 8).toUpperCase()}`,
        error: rawText.slice(0, 300) || errMsg,
        sentBy: String(body.sentBy || ""),
        sentByEmail: String(body.sentByEmail || ""),
        sentAt,
        timestamp,
      };
      await saveSmsReceipt(failedReceipt);
      return NextResponse.json(
        {
          success: false,
          error: errMsg,
          phone: cleanPhone,
          renderedMessage,
          receipt: failedReceipt,
        },
        { status: 502 }
      );
    }

    const messageId = String(f2sData.request_id || `F2S-${randomUUID().slice(0, 8).toUpperCase()}`);
    const sentReceipt = {
      id: receiptId,
      tokenNo,
      patientName,
      phone: cleanPhone,
      dispensary: dispensaryRaw,
      date: String(body.date || ""),
      timeSlot,
      startTime,
      renderedMessage,
      status: "sent",
      provider: "fast2sms",
      route,
      messageId,
      sentBy: String(body.sentBy || ""),
      sentByEmail: String(body.sentByEmail || ""),
      sentAt,
      timestamp,
    };
    await saveSmsReceipt(sentReceipt);

    return NextResponse.json(
      {
        success: true,
        provider: "fast2sms",
        route,
        messageId,
        phone: cleanPhone,
        renderedMessage,
        receipt: sentReceipt,
      },
      { status: 200 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to dispatch SMS." },
      { status: 500 }
    );
  }
}
