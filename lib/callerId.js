// Centralized Caller ID Generator & Registry for EKMS Triage
// Canonical Format: CAL + 10-digit phone number (e.g. CAL7845147854)

const memoryRegistry = new Map();

export function normalize10DigitPhone(p) {
  if (!p) return "";
  const digits = String(p).replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function getStoredRegistry() {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem("ekms_caller_id_registry");
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return null;
}

function saveStoredRegistry(regObj) {
  if (typeof window === "undefined" || !regObj) return;
  try {
    localStorage.setItem("ekms_caller_id_registry", JSON.stringify(regObj));
  } catch (e) {}
}

/**
 * Format a Caller ID string: CID + 4-digit sequence + 1-letter series + last 3 digits of phone
 * @param {number} seq - 1 to 9999
 * @param {string} letter - 'A' to 'Z'
 * @param {string} phone - phone string
 * @returns {string} e.g. "CID0005A810"
 */
export function formatCallerId(seq = 1, letter = "A", phone = "000") {
  const safeSeq = Math.max(1, Math.min(9999, Math.floor(seq)));
  const seqStr = String(safeSeq).padStart(4, "0");
  const cleanLetter = String(letter || "A").toUpperCase().slice(0, 1);
  const safeLetter = /[A-Z]/.test(cleanLetter) ? cleanLetter : "A";
  const digits = String(phone).replace(/\D/g, "");
  const last3 = digits.length >= 3 ? digits.slice(-3) : digits.padStart(3, "0");
  return `CID${seqStr}${safeLetter}${last3}`;
}

/**
 * Parses a Caller ID string into its components
 */
export function parseCallerId(callerId) {
  if (!callerId || typeof callerId !== "string") return null;
  const calMatch = callerId.trim().match(/^CAL(\d{10})$/i);
  if (calMatch) {
    return {
      prefix: "CAL",
      phone: calMatch[1],
      last3: calMatch[1].slice(-3),
    };
  }
  const match = callerId.trim().match(/^CID(\d{4})([A-Z])(\d{3})$/i);
  if (!match) return null;
  return {
    prefix: "CID",
    seq: parseInt(match[1], 10),
    seqStr: match[1],
    letter: match[2].toUpperCase(),
    last3: match[3],
  };
}

/**
 * Get canonical Caller ID for a phone number: CAL + 10-digit phone (e.g. CAL7845147854).
 *
 * @param {string} phone - Caller phone number
 * @param {Array} existingCases - Unused legacy parameter kept for signature compatibility
 * @returns {string} e.g. "CAL7845147854"
 */
export function getCallerIdForPhone(phone, existingCases = []) {
  const cleanPhone = normalize10DigitPhone(phone);
  if (!cleanPhone) {
    const rawDigits = String(phone || "").replace(/\D/g, "");
    if (rawDigits.length >= 3) {
      return `CAL${rawDigits}`;
    }
    return "";
  }

  const canonical = `CAL${cleanPhone}`;
  memoryRegistry.set(cleanPhone, canonical);
  const stored = getStoredRegistry();
  if (!stored || stored[cleanPhone] !== canonical) {
    const reg = stored || {};
    reg[cleanPhone] = canonical;
    saveStoredRegistry(reg);
  }
  return canonical;
}

/**
 * Explicitly register a phone to caller_id mapping
 */
export function registerCallerId(phone, callerId) {
  const cleanPhone = normalize10DigitPhone(phone);
  if (!cleanPhone || !callerId) return;
  const upperCid = callerId.toUpperCase();
  memoryRegistry.set(cleanPhone, upperCid);
  const stored = getStoredRegistry() || {};
  stored[cleanPhone] = upperCid;
  saveStoredRegistry(stored);
}
