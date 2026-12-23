import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

export interface VerifiedFirebaseUser {
  email: string;
  uid: string;
}

/**
 * Verifies a Firebase ID token with Google Identity Toolkit.
 * Returns { email, uid } if valid, or null if missing/invalid/expired.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  if (!idToken || typeof idToken !== "string") return null;
  const cleanToken = idToken.trim();
  if (cleanToken.length < 20) return null;

  try {
    const apiKey =
      process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
      "AIzaSyBv6Ph505FdF4rJytdkIG3KfNfs__ivuRI";
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: cleanToken }),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const user = data?.users?.[0];
    if (!user || !user.email) return null;
    return {
      email: String(user.email).toLowerCase().trim(),
      uid: String(user.localId || ""),
    };
  } catch {
    return null;
  }
}

/**
 * Extracts and verifies the Bearer token from a Request's Authorization header.
 */
export async function getVerifiedUserFromRequest(
  request: Request
): Promise<VerifiedFirebaseUser | null> {
  const authHeader = request.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return verifyFirebaseIdToken(token);
}

/**
 * Checks whether a verified user email holds Admin or Master Admin role in Firestore.
 */
export async function isVerifiedAdminEmail(email: string): Promise<boolean> {
  if (!email) return false;
  try {
    const snap = await getDoc(doc(db, "users", email.toLowerCase().trim()));
    if (!snap.exists()) return false;
    const role = String(snap.data()?.role || "").toLowerCase().trim();
    return role === "admin" || role === "master admin" || role.includes("admin");
  } catch {
    return false;
  }
}
