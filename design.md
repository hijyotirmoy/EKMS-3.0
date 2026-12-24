# ESIC Knowledge Management System (EKMS 3.0) — Architecture & Design Specification

> **Platform**: Next.js 14 (App Router) • TypeScript • Tailwind CSS • Firebase Firestore • **Hosted on Vercel**  
> **Environments**: Production (`ekms.in`) & Management / QA UAT (`uat.ekms.in` — **EKMS UAT**)

---

## 1. System Vision & Workspaces

**EKMS 3.0** is an enterprise healthcare operations platform built for ESIC (Employees' State Insurance Corporation) Assam Contact Centre operations. It unifies clinical knowledge search, AI-assisted triage, a 316+ facility GIS directory, OPD appointment scheduling, and a 3-stage dispensary clinical workflow into one web platform.

```mermaid
graph TD
    subgraph Inbound Call Telephony
        Caller([Beneficiary / IP]) -->|Dials Assam ESI Helpline| PBX[Dhwani CRM / PBX Telephony]
        PBX -->|Call Connected| CRMGUI[Agent Screen: Dhwani CRM]
        CRMGUI -->|1-Click 'Send to Triage' Bookmarklet| Bridge[Vercel API: /api/crm/live-sync]
    end

    subgraph EKMS 3.0 Platform on Vercel
        Bridge -->|Instant Sync| Triage[/triage - AI Clinical Triage]

        AgentPortal[Agent Workspace] --> Search[/ - Global KB Search & Circulars]
        AgentPortal --> SeatBooking[/booking - IP/IW Seat Reservation]
        AgentPortal --> OPDDesk[/appointment - Dispensary OPD Desk]
        AgentPortal --> Directory[/facility - 316+ Health Facilities & Assam Map]
        AgentPortal --> Forum[/doubts - Community Doubts & Leaderboard]
        AgentPortal --> Training[/quiz & /onboarding - Training & SOPs]
        AgentPortal --> Files[/files - Official Circular PDFs]
        AgentPortal --> Org[/team - Organogram Canvas]
        AgentPortal --> PersonalLog[/reports - Personal Call Activity]

        DispensarySuite[Dispensary OPD Suite] --> D1[/dispensary/reception - Check-in]
        DispensarySuite --> D2[/dispensary/doctor - Consult & Rx]
        DispensarySuite --> D3[/dispensary/pharmacy - Dispensing]

        AdminPortal[Admin Command Center] --> AdmOverview[/admin/overview - Live KPI Grid]
        AdminPortal --> AdmAppt[/admin/appointment - Master OPD Roster]
        AdminPortal --> AdmBookings[/admin/bookings - Seat Rules & Calendars]
        AdminPortal --> AdmCases[/admin/cases - Triage Case History]
        AdminPortal --> AdmSMS[/admin/sms-status - Appointment SMS Dashboard]
        AdminPortal --> AdmFacilities[/admin/facilities - Facility Registry CRUD]
        AdminPortal --> AdmDoubts[/admin/doubts - Doubt Resolution]
        AdminPortal --> AdmQA[/admin/qa & /admin/missing-content - KB Engine]
        AdminPortal --> AdmVault[/admin/settings - Page Access, Test Mode & Vault]
    end

    subgraph Persistence & Notification Layer
        OPDDesk --> Engine[Atomic Slot Auto-Bump & Token Mutex Engine]
        SeatBooking --> Engine
        Engine --> Firestore[(Firebase Firestore)]
        OPDDesk -->|Opt-in Token SMS| SMS[Fast2SMS Confirmation & Receipt Log]
    end
```

---

## 2. Telephony Boundary & Zero-Typing Intake

- **No Voice Calls in EKMS**: Voice telephony stays inside **Dhwani CRM / C-Zentrix PBX**; EKMS receives only structured caller details.
- **"Send to Triage" Bookmarklet**: On a live call, the agent clicks the bookmarklet to send Name, Phone, Age, Sex, District, and IP Number directly to their own `/triage` screen, eliminating ~45 seconds of manual typing and transcription errors per call.

---

## 3. Module-by-Module Design Specification

### Module 1: Home & Global Knowledge Base (`/`)
- Instant search across ESIC circulars, FAQs, benefit rules, and clinical guidelines with category tags and live administrator announcement tickers.

### Module 2: IP / IW Seat Booking (`/booking` & `/admin/bookings`)
- Dual-month quota calendar for regional ESIC branch visits with green/amber/red seat indicators, atomic quota checks, and reschedule/cancellation audit logs.

### Module 3: Dispensary OPD Appointments (`/appointment` & `/admin/appointment`)
- 3-minute slot grid (Mon–Sat 10:00 AM – 01:00 PM & 02:00 PM – 04:00 PM; closed Sundays), live doctor duty roster, sequential 6-digit tokens (`ESI-XXXXXX-DISP`), automatic slot conflict bumping, printable token slips, and admin Excel export.
- **Agent Privacy View**: Non-admin agents view appointments without cross-agent filters or colleague names.

### Module 4: 3-Stage Dispensary OPD Clinical Suite (`/dispensary/*`)
1. **Reception (`/dispensary/reception`)**: Patient arrival check-in, IP verification, vitals entry (`scheduled -> with_doctor`).
2. **Doctor Desk (`/dispensary/doctor`)**: Reviews AI triage summary, records diagnosis & digital prescription (`with_doctor -> pharmacy_queue`).
3. **Pharmacy Desk (`/dispensary/pharmacy`)**: Validates prescription, logs dispensed medicine batches, marks visit `completed`.
4. **Live OPD Queue (`/dispensary/appointment`)**: Real-time waiting-room queue display.

### Module 5: AI Clinical Triage & Navigation (`/triage`)
- **Adaptive Decision Tree**: 40+ clinical protocols with **RED** (108 Emergency / 24x7 Casualty), **YELLOW** (Hospital Evaluation), and **GREEN** (Primary ESIS Dispensary) routing.
- **Open-Hours Primary Routing**: Mild cases during dispensary operating hours automatically prioritize the nearest ESIS Dispensary.
- **1-Click Booking & Lock**: Once an appointment is booked for a case, the facility button turns green (**Manage Booking**) and other facilities are locked to prevent accidental duplicate bookings.

### Module 6: Health Facility Directory & Assam GIS Map (`/facility` & `/admin/facilities`)
- Master registry of 316+ health facilities with interactive Leaflet GIS map and Haversine geodesic distance ranking by PIN code or district.

### Module 7: Case History & Caller Lookup (`/admin/cases`)
- Tracks triage calls using standardized `CAL<phone>` caller IDs and repeat-caller history (hidden by default from Dispensary Staff accounts).

### Module 8: Appointment SMS Dashboard (`/admin/sms-status`)
- Optional SMS token confirmation sent via Fast2SMS with live `Sent` / `Failed` delivery receipts, search, pagination, and bulk log management.

### Module 9: Doubts, Circulars, Quizzes, Onboarding & Teams
- **Doubts (`/doubts`)**: Peer & admin-resolved Q&A with leaderboard and 1-click promotion to permanent FAQ.
- **Files (`/files`)**: Searchable official circulars and PDF claim forms.
- **Quizzes & Onboarding (`/quiz`, `/onboarding`)**: Staff skill assessments and SOP training modules.
- **Team & Reports (`/team`, `/reports`, `/admin/teams`)**: Organogram directory and agent/system activity logs.

### Module 10: System Settings, Test Mode & UAT Isolation (`/admin/settings`)
- **Page Access Control**: Per-user page permissions by role.
- **Test Mode Sandbox**: Per-account toggle restricting sandbox users to book only at **Test Dispensary** and view only their own test records.
- **Facility Availability**: Persistent admin toggle controlling which facilities accept OPD bookings.
- **7-Day Soft-Delete Vault**: Recoverable ledger for deleted records before permanent purge.

---

## 4. How We Secure Beneficiary & IP Data

EKMS 3.0 applies multi-layered safeguards for beneficiary **Name**, **Mobile Number**, and **ESIC IP Number** (without exposing sensitive configuration details in documentation):

| Safeguard Layer | How Beneficiary / IP Data Is Protected |
| :--- | :--- |
| **Role-Based Access Control** | Separate **Agent**, **Dispensary Staff**, **Admin**, and **Master Admin** roles enforced by UI guards and database rules. Dispensary Staff cannot access Case History by default. |
| **UI Masking of IP & Phone** | Beneficiary phone numbers and ESIC IP numbers are masked in Dispensary screens and configurable Agent views (`maskUtils`), displaying only trailing digits. |
| **Shared-PC Browser Hygiene** | Beneficiary PII (`patientName`, `phone`, `ipNumber`) is stripped from `localStorage` booking caches, and logging out automatically wipes all `ekms_*` and `crm_*` browser storage keys. |
| **Credential & Login Security** | Firebase Authentication paired with salted cryptographic password hashing (`PBKDF2-SHA256`), failed-attempt account lockout, and session timeouts. |
| **Browser & API Hardening** | Strict `Content-Security-Policy` (CSP), `X-Frame-Options: DENY`, `nosniff`, and server-side session token verification on protected API routes. |
| **Firebase-Only Appointment Store** | Appointments are stored exclusively in Firebase Firestore (no external Google Sheets sync for appointment data). |
| **Isolated UAT Environment** | **`EKMS UAT` (`uat.ekms.in`)** runs on a dedicated UAT Firebase database (`ekms-uta`) with synthetic test data only, completely isolated from live `ekms.in`. |

---

## 5. Core Technical Subsystems & Performance

1. **Monotonic Token Mutex**: Serializes concurrent token requests to issue gap-free 6-digit tokens (`ESI-XXXXXX-DISP`).
2. **Slot Auto-Bump**: Automatically advances colliding same-doctor/same-slot bookings to the next available 3-minute window within OPD hours.
3. **Haversine Geodesic Distance**: Ranks 316+ Assam facilities in under 5 ms from caller PIN/district coordinates.
4. **Edge Caching & Visibility-Aware Sync**: Static assets (`/fonts/*`, `/public/*.png`) and read-mostly endpoints (`/api/facilities`, `/api/meta`, `/api/version`) use CDN `Cache-Control` headers, while background polling slows/pauses automatically when tabs are hidden.

---

## 6. Connected Ecosystem Apps

| App | Domain | Purpose |
| :--- | :--- | :--- |
| **EKMS Map** | `map.ekms.in` | Interactive facility location map across Assam |
| **EKMS Data** | `data.ekms.in` | Call volume and campaign analytics dashboard |
| **EKMS DPD** | `dpd.ekms.in` | Dispensary daily footfall and field operations |
| **UP CCC** | `up.ekms.in` | Uttar Pradesh Contact Centre companion portal |
