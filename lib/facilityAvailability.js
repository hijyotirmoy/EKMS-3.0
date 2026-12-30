// =====================================================================
// Facility Availability & Operational Status Module
// Controls which facilities are currently accepting bookings & forwarding
// Synchronized globally in real-time across all users (Admin & Agents)
// =====================================================================

export const FACILITY_AVAILABILITY_KEY = "ekms_facility_availability_v3";
export const FACILITY_AVAILABILITY_TS_KEY = "ekms_facility_availability_ts_v3";

if (typeof window !== "undefined") {
  try {
    if (localStorage.getItem("ekms_facility_availability_v1")) {
      localStorage.removeItem("ekms_facility_availability_v1");
    }
  } catch (e) {}
}

let syncInitialized = false;

/**
 * Normalizes a facility name or ID for consistent key lookup
 */
export function normalizeFacilityKey(facilityOrName) {
  if (!facilityOrName) return "";
  if (typeof facilityOrName === "object") {
    if (facilityOrName.id) return String(facilityOrName.id).trim();
    if (facilityOrName.site_code) return String(facilityOrName.site_code).trim();
    return String(facilityOrName.name || "").toLowerCase().trim();
  }
  return String(facilityOrName).toLowerCase().trim();
}

/**
 * Returns map of facilityKey -> boolean (true = accepting, false = suspended/offline)
 */
export function getFacilityAvailabilityMap() {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(FACILITY_AVAILABILITY_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function isDefaultAcceptingFacility(facilityOrName) {
  if (!facilityOrName) return false;
  const rawType =
    typeof facilityOrName === "object"
      ? `${facilityOrName.type || ""} ${facilityOrName.facility_type || ""}`.toLowerCase().trim()
      : "";
  const rawName =
    typeof facilityOrName === "object"
      ? String(facilityOrName.name || "").toLowerCase().trim()
      : String(facilityOrName).toLowerCase().trim();
  const combined = `${rawType} ${rawName}`;
  if (combined.includes("tie-up") || combined.includes("tie up")) return false;
  return (
    /\besis\s+dispensary\b/i.test(combined) ||
    /\besic\s+hospital\b/i.test(combined)
  );
}

/**
 * Checks if a specific facility is currently accepting bookings & forwarding.
 * ESIS Dispensary and ESIC Hospital default to TRUE unless explicitly set to false.
 * All other facility types default to FALSE unless explicitly enabled.
 * @param {any} facilityOrName
 * @param {any} [mapOverride]
 * @returns {boolean}
 */
export function isFacilityAccepting(facilityOrName, mapOverride = null) {
  if (!facilityOrName) return false;
  const map = mapOverride || getFacilityAvailabilityMap();

  if (typeof facilityOrName === "object") {
    // 1. Check by ID in real-time availability map
    if (facilityOrName.id && map[facilityOrName.id] !== undefined) {
      return Boolean(map[facilityOrName.id]);
    }
    // 2. Check by site_code in real-time availability map
    if (facilityOrName.site_code && map[facilityOrName.site_code] !== undefined) {
      return Boolean(map[facilityOrName.site_code]);
    }
    // 3. Check by normalized name in real-time availability map
    const cleanName = (facilityOrName.name || "").toLowerCase().trim();
    if (cleanName && map[cleanName] !== undefined) {
      return Boolean(map[cleanName]);
    }
    // 4. Check by original name in real-time availability map
    if (facilityOrName.name && map[facilityOrName.name] !== undefined) {
      return Boolean(map[facilityOrName.name]);
    }
    // 5. Fallback to explicit flag stored directly on the Firestore facility document
    if (typeof facilityOrName.acceptingAppointments === "boolean") {
      return facilityOrName.acceptingAppointments;
    }
    return isDefaultAcceptingFacility(facilityOrName);
  }

  const str = String(facilityOrName).trim();
  const clean = str.toLowerCase();
  if (map[str] !== undefined) return Boolean(map[str]);
  if (map[clean] !== undefined) return Boolean(map[clean]);

  return isDefaultAcceptingFacility(facilityOrName);
}

/**
 * Update availability for a single facility
 */
export function setFacilityAvailability(facilityOrName, isAccepting) {
  if (typeof window === "undefined") return;
  const key = normalizeFacilityKey(facilityOrName);
  if (!key) return;

  const delta = { [key]: Boolean(isAccepting) };
  if (typeof facilityOrName === "object" && facilityOrName.name) {
    delta[facilityOrName.name.toLowerCase().trim()] = Boolean(isAccepting);
    delta[facilityOrName.name] = Boolean(isAccepting);
  }

  updateFacilityAvailabilityKeys(delta);
}

function getLocalAvailabilityTs() {
  if (typeof window === "undefined") return 0;
  try {
    return Number(localStorage.getItem(FACILITY_AVAILABILITY_TS_KEY) || 0) || 0;
  } catch (e) {
    return 0;
  }
}

function persistAvailabilityToFirestore(map, replace, updatedAt) {
  if (typeof window === "undefined" || !map || typeof map !== "object") return;
  try {
    import("./firebase")
      .then(({ getCasesSettingsDb, getFirestoreDb }) => {
        const targets = [getCasesSettingsDb(), getFirestoreDb()].filter(Boolean);
        const uniqueTargets = Array.from(new Set(targets));
        if (uniqueTargets.length === 0) return;
        import("firebase/firestore").then(({ doc, setDoc }) => {
          uniqueTargets.forEach((targetDb) => {
            setDoc(
              doc(targetDb, "system_meta", "facility_availability_v3"),
              { availability: map, updatedAt },
              { merge: !replace }
            ).catch(() => {});
          });
        });
      })
      .catch(() => {});
  } catch (e) {}
}

/**
 * Merge partial availability updates into localStorage and Firestore without replacing other facilities
 */
export function updateFacilityAvailabilityKeys(deltaMap) {
  if (typeof window === "undefined" || !deltaMap || typeof deltaMap !== "object") return;
  const merged = { ...getFacilityAvailabilityMap(), ...deltaMap };
  const now = Date.now();
  try {
    localStorage.setItem(FACILITY_AVAILABILITY_KEY, JSON.stringify(merged));
    localStorage.setItem(FACILITY_AVAILABILITY_TS_KEY, String(now));
  } catch (e) {}

  window.dispatchEvent(new CustomEvent("facility_availability_change", { detail: merged }));

  persistAvailabilityToFirestore(merged, false, now);

  try {
    fetch("/api/facilities/availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replace: false, availability: deltaMap, updatedAt: now }),
    }).catch(() => {});
  } catch (e) {}
}

/**
 * Bulk save the entire availability map & broadcast to API / Firestore
 */
export function saveAllFacilityAvailability(map) {
  if (typeof window === "undefined") return;
  if (!map || typeof map !== "object" || Object.keys(map).length === 0) return;
  const now = Date.now();
  try {
    localStorage.setItem(FACILITY_AVAILABILITY_KEY, JSON.stringify(map));
    localStorage.setItem(FACILITY_AVAILABILITY_TS_KEY, String(now));
  } catch (e) {}

  window.dispatchEvent(new CustomEvent("facility_availability_change", { detail: map }));

  persistAvailabilityToFirestore(map, true, now);

  // Push to server endpoint asynchronously so ALL agents/users get it
  try {
    fetch("/api/facilities/availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replace: true, availability: map, updatedAt: now }),
    }).catch(() => {});
  } catch (e) {}
}

/**
 * Synchronize facility availability map from server API and Firestore
 * Safe to call on page load or periodically
 */
export function syncFacilityAvailability() {
  if (typeof window === "undefined") return;

  const applyIfNewer = (incomingMap, incomingTs) => {
    if (!incomingMap || typeof incomingMap !== "object" || Object.keys(incomingMap).length === 0) return;
    const localMap = getFacilityAvailabilityMap();
    const localTs = getLocalAvailabilityTs();
    const hasLocal = Object.keys(localMap).length > 0;
    // Never overwrite newer local edits with an older or untimestamped server/snapshot payload
    if (hasLocal && localTs > 0 && (incomingTs <= 0 || incomingTs < localTs)) {
      return;
    }
    try {
      localStorage.setItem(FACILITY_AVAILABILITY_KEY, JSON.stringify(incomingMap));
      if (incomingTs > 0) {
        localStorage.setItem(FACILITY_AVAILABILITY_TS_KEY, String(incomingTs));
      }
    } catch (e) {}
    window.dispatchEvent(new CustomEvent("facility_availability_change", { detail: incomingMap }));
  };

  fetch("/api/facilities/availability", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      applyIfNewer(data?.availability, Number(data?.updatedAt || 0));
    })
    .catch(() => {});

  if (syncInitialized) return;
  syncInitialized = true;

  // Real-time Firestore sync via primary ekms-app DB and triage-cases-settings DB
  try {
    import("./firebase").then(({ getCasesSettingsDb, getFirestoreDb }) => {
      const targets = Array.from(new Set([getFirestoreDb(), getCasesSettingsDb()].filter(Boolean)));
      if (targets.length > 0) {
        import("firebase/firestore").then(({ doc, onSnapshot }) => {
          targets.forEach((targetDb) => {
            onSnapshot(
              doc(targetDb, "system_meta", "facility_availability_v3"),
              (snap) => {
                if (snap.exists()) {
                  const d = snap.data();
                  applyIfNewer(d?.availability, Number(d?.updatedAt || 0));
                }
              },
              () => {}
            );
          });
        });
      }
    }).catch(() => {});
  } catch (e) {}
}
