# EKMS 3.0 — System Architecture & Engineering Reference (UAT & Production)

> **Deployment & Infrastructure Stack**:
> - **Frontend & API Runtime**: Next.js 14 (App Router) hosted on **Vercel** (Serverless Node.js & Edge Runtime)
> - **Database Layer**: **Firebase Firestore** (Modular SDK v10) with real-time snapshot listeners and failover resilience
> - **Environments**:
>   - **Production (`ekms.in`)**: Live ESIC Assam helpline & dispensary operations
>   - **UAT (`uat.ekms.in` / `EKMS UAT`)**: Dedicated single-database QA & management review sandbox
> - **External Telephony & CRM Ingestion**: Voice calls handled exclusively in **Dhwani CRM / PBX**; caller demographics ingested into EKMS via a 1-click **"Send to Triage" Bookmarklet**
> - **SMS Confirmation**: Opt-in OPD token confirmation SMS with live delivery tracking (`/admin/sms-status`)
> - **Language & Styling**: TypeScript • Tailwind CSS • Lucide React

---

## 1. High-Level Architecture & End-to-End Flow

```mermaid
graph TD
    subgraph Inbound Telephony
        Caller([Beneficiary / IP]) -->|Dials Assam ESI Helpline| PBX[Dhwani CRM / PBX Telephony]
        PBX -->|Call Connected| CRMGUI[Agent Screen: Dhwani CRM Beneficiary Record]
        CRMGUI -->|1-Click 'Send to Triage' Bookmarklet| Bridge[Vercel Serverless API: /api/crm/live-sync]
    end

    subgraph EKMS 3.0 on Vercel
        Bridge -->|Instant Sync| Triage[/triage - AI Clinical Triage & Urgency]

        AgentPortal[Agent Workspace] --> Search[/ - Global KB Search & Guidance]
        AgentPortal --> SeatBooking[/booking - Monthly IP/IW Seat Quota]
        AgentPortal --> OPDDesk[/appointment - Dispensary OPD Scheduling]
        AgentPortal --> Directory[/facility - 316+ Health Facilities & Assam Map]
        AgentPortal --> Forum[/doubts - Community Doubts & Leaderboard]
        AgentPortal --> Training[/quiz & /onboarding - Training SOPs]
        AgentPortal --> Files[/files - Official Circulars & Forms]
        AgentPortal --> Org[/team - Interactive Organogram]
        AgentPortal --> PersonalLog[/reports - Personal Agent Call Metrics]

        DispensarySuite[Dispensary OPD Suite] --> D1[/dispensary/reception - Patient Check-in]
        DispensarySuite --> D2[/dispensary/doctor - Consult & e-Prescription]
        DispensarySuite --> D3[/dispensary/pharmacy - Medicine Dispense]

        AdminPortal[Admin Command Center] --> AdmOverview[/admin/overview - Live KPI Dashboard]
        AdminPortal --> AdmAppt[/admin/appointment - Master OPD Roster & Bulk Actions]
        AdminPortal --> AdmBookings[/admin/bookings - Quota Calendar Rules]
        AdminPortal --> AdmCases[/admin/cases - Clinical Triage Case Logs]
        AdminPortal --> AdmSMS[/admin/sms-status - Appointment SMS Dashboard]
        AdminPortal --> AdmFacilities[/admin/facilities - Health Facility Registry]
        AdminPortal --> AdmDoubts[/admin/doubts - Doubt Resolution & Leaderboard]
        AdminPortal --> AdmQA[/admin/qa & /admin/missing-content - Knowledge Base]
        AdminPortal --> AdmVault[/admin/settings - Page Access, Test Mode & Vault]
    end

    subgraph Persistence & Messaging Layer
        OPDDesk --> Engine[Atomic Slot Auto-Bump & Token Mutex Engine]
        SeatBooking --> Engine
        Engine --> Firestore[(Firebase Firestore)]
        OPDDesk -->|Opt-in SMS| SMS[Fast2SMS Confirmation & Receipt Log]
    end
```

---

## 2. Inbound Telephony Boundary & "Send to Triage" Bookmarklet Bridge

> [!IMPORTANT]
> **No Telephony Softphone inside EKMS**: EKMS **does NOT receive, host, or process voice calls**. Telephony is handled by **Dhwani CRM / C-Zentrix PBX**.
> - **The Problem It Solves**: In typical helpline setups, an agent on a call must manually re-type 10-digit mobile numbers, 10-digit ESIC IP numbers, ages, and districts into a clinical triage tool, wasting ~45 seconds per call and creating transcription errors.
> - **The Bookmarklet Bridge**: The agent clicks the **"Send to Triage"** bookmarklet on their Chrome bookmarks bar while on a Dhwani CRM Beneficiary page.
> - **Instant Intake**: The agent's open `/triage` tab receives the payload stamped with their agent session and auto-fills the caller intake card with zero cross-agent leakage.

```mermaid
sequenceDiagram
    autonumber
    actor Caller as Beneficiary / IP
    participant CRM as Dhwani CRM (PBX / CTI)
    actor Agent as Assam ESI Helpline Agent
    participant BM as "Send to Triage" Bookmarklet
    participant API as Vercel API (/api/crm/live-sync)
    participant EKMS as EKMS Triage Console (/triage)
    participant DB as Firebase Firestore

    Caller->>CRM: Dials Assam ESI Helpline
    CRM->>Agent: Call connected; Agent views Beneficiary page
    Agent->>BM: Clicks "Send to Triage" on Bookmarks Bar
    BM->>BM: Extracts Name, Phone, Age, Sex, District, IP Number
    BM->>API: POST payload stamped with agent identifier
    API-->>BM: 200 OK (Floating confirmation toast on CRM)
    API->>EKMS: Sync to matching agent session
    EKMS->>EKMS: Intake card populates automatically (Zero typing)
    Agent->>EKMS: Runs AI Clinical Triage / Schedules OPD Appointment
    EKMS->>DB: Commits record atomically in Firebase
```

---

## 3. Comprehensive Overview of Functional Modules

1. **Home & Global Knowledge Base Search (`/`)**: Live search across ESIC circulars, FAQs, benefit guidelines, and announcement banners.
2. **IP / IW Seat Booking (`/booking` & `/admin/bookings`)**: Dual-month quota calendar for Insured Persons / Insured Women visiting branch offices with atomic seat validation.
3. **Dispensary OPD Appointments (`/appointment` & `/admin/appointment`)**: 3-minute slot grid, doctor OPD duty roster, sequential 6-digit tokens (`ESI-XXXXXX-DISP`), automatic slot collision bump, printable token slips, and Excel export.
4. **3-Stage Dispensary OPD Clinical Suite (`/dispensary/*`)**:
   - **Reception (`/dispensary/reception`)**: Patient check-in, IP verification, vitals entry (`scheduled -> with_doctor`).
   - **Doctor Desk (`/dispensary/doctor`)**: Clinical review, diagnosis, digital prescription (`with_doctor -> pharmacy_queue`).
   - **Pharmacy Desk (`/dispensary/pharmacy`)**: Medicine batch dispensation & visit completion (`pharmacy_queue -> completed`).
   - **Live OPD Queue (`/dispensary/appointment`)**: Real-time dispensary waiting-room queue.
5. **AI Clinical Triage & Navigation (`/triage`)**: 40+ symptom protocols, RED/YELLOW/GREEN urgency routing, open-hours Mild routing to primary ESIS Dispensary, and 1-click booking with immediate **Manage Booking** lock.
6. **Health Facility Directory & Assam GIS Map (`/facility` & `/admin/facilities`)**: Interactive Leaflet map and Haversine nearest-facility locator across 316+ Assam health facilities.
7. **Case History & Caller Lookup (`/admin/cases`)**: Longitudinal call and triage records with standardized `CAL<10-digit-phone>` caller IDs (hidden by default from Dispensary Staff).
8. **Appointment SMS Dashboard (`/admin/sms-status`)**: Tracks opt-in appointment confirmation SMS delivery status (`Sent` / `Failed`) with pagination and bulk cleanup.
9. **Community Doubts, Circulars, Quizzes & Onboarding (`/doubts`, `/files`, `/quiz`, `/onboarding`)**: Agent knowledge exchange, PDF form repository, skill assessments, and training guides.
10. **Team Directory, Reports & System Settings (`/team`, `/reports`, `/admin/teams`, `/admin/settings`)**: Staff organogram, role-based Page Access Control, **Test Mode** sandbox toggle, Facility Availability controls, and 7-day soft-delete recovery vault.

---

## 4. Beneficiary & IP Data Security Architecture

EKMS 3.0 protects beneficiary **Name**, **10-digit Phone Number**, and **ESIC IP Number** using defense-in-depth controls without exposing operational details:

1. **Role-Based Access & Least Privilege**:
   - Strict separation across **Agent**, **Dispensary Staff** (Receptionist, Doctor, Pharmacist), **Admin**, and **Master Admin** roles.
   - Granular per-page access controls (`PageAccessGuard` & `AdminGuard`) ensure staff only view modules required for their duty (e.g., Case History is hidden by default for Dispensary Staff; cross-agent filters and agent names are hidden on Agent views).
2. **IP & Phone Number Masking**:
   - Sensitive beneficiary identifiers (IP number and mobile number) are masked in Dispensary and configurable Agent views (`maskUtils`), showing only trailing digits on screen.
   - Standardized caller IDs (`CAL` + phone reference) link repeat call history consistently without exposing raw internal database keys.
3. **Browser & Shared-Workstation Hygiene**:
   - Beneficiary PII (`patientName`, `phone`, `ipNumber`) is stripped from browser `localStorage` booking status caches (`stripAppointmentPii`).
   - Signing out automatically wipes active `ekms_*` and `crm_*` browser storage keys so shared call-center PCs retain no caller data.
4. **Credential & Account Protection**:
   - User authentication is backed by Firebase Authentication with salted cryptographic password hashing (`PBKDF2-SHA256`), automatic account lockout after repeated failed attempts, and session timeout controls.
5. **Transport, Browser & API Hardening**:
   - HTTP security headers (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`) protect against XSS and clickjacking.
   - Protected backend endpoints verify caller session tokens and administrative roles on the server before executing actions.
6. **Firebase-Only Appointment Storage & UAT Isolation**:
   - All appointment and clinical workflow records reside exclusively inside Firebase Firestore (no external spreadsheet mirroring for appointments).
   - **EKMS UAT (`uat.ekms.in`)** runs on a completely separate Firebase project (`ekms-uta`) with synthetic test data and **Test Mode** sandboxing (`Test Dispensary` only), ensuring QA and management reviews never affect live beneficiary records.

---

## 5. Data Layer & Concurrency Subsystems

- **Firebase Firestore**: Stores `dispensary_appointments`, `bookings`, `cases`, `facilities`, `users`, `system_meta`, `daily_activity`, `Appt sms`, and `recently_deleted` (7-day recovery vault).
- **Concurrency-Safe Monotonic Token Mutex**: Guarantees sequential 6-digit tokens (`ESI-XXXXXX-DISP`) without duplicates under simultaneous agent bookings.
- **Slot Auto-Bump**: Automatically shifts colliding same-doctor/same-time bookings to the next available 3-minute slot within OPD hours (Mon–Sat 10:00 AM – 4:00 PM; closed Sundays).
- **Edge Caching & Low-Overhead Sync**: Read-mostly APIs (`/api/facilities`, `/api/meta`, `/api/version`) use Edge `Cache-Control` (`s-maxage` + `stale-while-revalidate`), and background polling pauses automatically when tabs are inactive.

---

## 6. Connected Ecosystem Apps

| App | Domain | Purpose |
| :--- | :--- | :--- |
| **EKMS Map** | `map.ekms.in` | Interactive GIS locator for 316+ health facilities |
| **EKMS Data** | `data.ekms.in` | Call volume and campaign analytics dashboard |
| **EKMS DPD** | `dpd.ekms.in` | Dispensary daily footfall and field operations |
| **UP CCC** | `up.ekms.in` | Uttar Pradesh Contact Centre companion portal |
