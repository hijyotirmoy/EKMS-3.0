# EKMS 3.0 — Complete System Architecture & Engineering Reference

> **Deployment & Infrastructure Stack**:
> - **Frontend & API Runtime**: Next.js 14 (App Router) hosted on **Vercel** (Serverless Node.js & Edge Runtime)
> - **Database Layer**: **Firebase Firestore** (Modular SDK v10) multi-database cluster with real-time snapshot listeners
> - **External Telephony & CRM Ingestion**: Voice calls handled exclusively in **Dhwani CRM / PBX**; caller demographics ingested into EKMS via a 1-click **"Send to Triage" Bookmarklet**
> - **Language & Styling**: TypeScript (Strict type checking) • Tailwind CSS • Lucide React
> - **Mobile Distribution**: Progressive Web App (PWA) / Capacitor Android wrapper

---

## 1. High-Level Architecture & End-to-End Flow

```mermaid
graph TD
    subgraph Inbound Telephony
        Caller([Beneficiary / IP]) -->|Dials 104 / ESIC Helpline| PBX[Dhwani CRM / PBX Telephony]
        PBX -->|Call Connected| CRMGUI[Agent Screen: Dhwani CRM Beneficiary Record]
        CRMGUI -->|1-Click 'Send to Triage' Bookmarklet| Bridge[Vercel Serverless API: /api/crm/live-sync]
    end

    subgraph EKMS 3.0 on Vercel
        Bridge -->|Instant Sync| Triage[/triage - AI Clinical Triage & Urgency]
        
        AgentPortal[Agent Workspace] --> Search[/ - Global KB Search & Guidance]
        AgentPortal --> SeatBooking[/booking - Monthly IP/IW Seat Quota]
        AgentPortal --> OPDDesk[/appointment - Dispensary OPD Scheduling]
        AgentPortal --> Directory[/facility - 98 Health Facilities & Assam Map]
        AgentPortal --> Forum[/doubts - Community Doubts & Leaderboard]
        AgentPortal --> Training[/quiz & /onboarding - Training SOPs]
        AgentPortal --> DataDocs[/data & /files - Quick Tables & Circulars]
        AgentPortal --> Org[/team - Interactive Organogram]
        AgentPortal --> PersonalLog[/reports - Personal Agent Call Metrics]

        DispensarySuite[Dispensary OPD Suite] --> D1[/dispensary/reception - Patient Check-in]
        DispensarySuite --> D2[/dispensary/doctor - Consult & e-Prescription]
        DispensarySuite --> D3[/dispensary/pharmacy - Medicine Dispense]

        AdminPortal[Admin Command Center] --> AdmOverview[/admin/overview - Live KPI Dashboard]
        AdminPortal --> AdmAppt[/admin/appointment - Master OPD Roster & Bulk Actions]
        AdminPortal --> AdmBookings[/admin/bookings - Quota Calendar Rules]
        AdminPortal --> AdmCases[/admin/cases - Clinical Triage Case Logs]
        AdminPortal --> AdmFacilities[/admin/facilities - Health Facility Registry]
        AdminPortal --> AdmDoubts[/admin/doubts - Doubt Resolution & Leaderboard]
        AdminPortal --> AdmQA[/admin/qa & /admin/missing-content - Knowledge Base]
        AdminPortal --> AdmVault[/admin/settings - 7-Day Soft-Delete Vault]
    end

    subgraph Persistence Layer
        OPDDesk --> Engine[Atomic Slot Auto-Bump & Token Mutex Engine]
        SeatBooking --> Engine
        Engine --> Firestore[(Firebase Firestore Multi-DB Cluster)]
        Engine --> GSheets[Google Sheets Real-Time Mirror]
    end
```

---

## 2. Inbound Telephony Boundary & "Send to Triage" Bookmarklet Bridge

> [!IMPORTANT]
> **No Telephony Softphone inside EKMS**: EKMS **does NOT receive, host, or process voice calls**. Telephony is handled by **Dhwani CRM / C-Zentrix PBX**.
> - **The Problem It Solves**: In typical helpline setups, an agent on a call must manually re-type 10-digit mobile numbers, 10-digit ESIC IP numbers, ages, and districts into a clinical triage tool, wasting ~45 seconds per call and creating transcription errors.
> - **The Bookmarklet Bridge**: The agent clicks the **"Send to Triage"** bookmarklet on their Chrome bookmarks bar while on any Dhwani CRM Beneficiary page (`/app/beneficiary/*`).
> - **Extraction Mechanics**: The bookmarklet inspects `cur_frm.doc` and DOM fields (`phone_number`, `first_name`, `age`, `gender`, `district`, `ip_number`), stamps the payload with the current agent's email (`frappe.session.user`), and sends an asynchronous POST to `/api/crm/live-sync`.
> - **Instant Intake**: The agent's `/triage` tab receives the payload and auto-fills the caller intake card in **0 ms** with zero cross-agent leakage.

```mermaid
sequenceDiagram
    autonumber
    actor Caller as Beneficiary / IP
    participant CRM as Dhwani CRM (PBX / CTI)
    actor Agent as 104 Call Agent
    participant BM as "Send to Triage" Bookmarklet
    participant API as Vercel Edge API (/api/crm/live-sync)
    participant EKMS as EKMS Triage Console (/triage)
    participant DB as Firebase Firestore (Cluster)

    Caller->>CRM: Dials 104 / ESIC Helpline
    CRM->>Agent: Call connected; Agent views Beneficiary page
    Agent->>BM: Clicks "Send to Triage" on Bookmarks Bar
    BM->>BM: Extracts Name, Phone, Age, Sex, District, IP Number from DOM
    BM->>API: POST payload stamped with agent email
    API-->>BM: 200 OK (Floating green toast on CRM: "✓ Sent to EKMS Triage")
    API->>EKMS: Event stream / Real-time broadcast
    EKMS->>EKMS: Intake card populates in 0ms (Zero typing)
    Agent->>EKMS: Runs AI Clinical Triage / Schedules OPD Appointment
    EKMS->>DB: Commits record atomically
```

---

## 3. Comprehensive Overview of All Functional Modules

### 1. Home & Global Knowledge Base Search (`/`)
* **Core Task**: Central knowledge search engine for ESIC circulars, QA cards, benefit guidelines, and procedure steps.
* **Features**: Live search query input, category pills (`#SicknessBenefit`, `#Maternity`, `#SuperSpecialty`), quick action hub tiles, and dynamic notification broadcast ticker.

### 2. IP / IW Seat Booking & Availability Calendar (`/booking` & `/admin/bookings`)
* **Core Task**: Quota management for Insured Persons (IP) and Insured Women (IW) visiting regional ESIC branch offices.
* **Features**: Side-by-side interactive dual-month calendar, green/amber/red color-coded seat limits, atomic booking commit, reschedule logging (`rescheduleLogs`), and administrative calendar rules (`/admin/bookings`).

### 3. Dispensary OPD Appointments & Queue Desk (`/appointment` & `/admin/appointment`)
* **Core Task**: Primary care OPD appointment scheduling at ESIS Dispensaries across Assam.
* **Features**: 3-minute slot time picker, doctor OPD roster viewer, monotonic 6-digit sequence token generator (`ESI-000105-DISP`), real-time slot conflict auto-bumper (`findNextAvailableSlot`), printable token slips, and admin master table with batched fast deletion.

### 4. 3-Stage Dispensary Clinical Suite (`/dispensary/*`)
* **Core Task**: On-premise touch terminal software for dispensary medical and pharmacy teams.
* **Features**:
  * **Reception (`/dispensary/reception`)**: Patient check-in, token slip printing, IP number verification, vitals logging (BP, Pulse, Temperature, Weight).
  * **Doctor Desk (`/dispensary/doctor`)**: Reviews AI triage clinical summary, enters medical diagnosis, issues digital prescriptions, logs consultation types (*General OPD, Sickness Certificate, Referral*).
  * **Pharmacy Desk (`/dispensary/pharmacy`)**: Pharmacist validates prescription, logs dispensed medicine batches, marks visit `completed`.
  * **Waiting Queue (`/dispensary/appointment`)**: Real-time waiting room queue display.

### 5. AI Clinical Triage & Emergency Navigation (`/triage`)
* **Core Task**: Protocol-driven clinical symptom evaluation and emergency triage navigation.
* **Features**: 40+ medical decision trees, algorithmic urgency scoring:
  * **RED**: Immediate emergency, directs to 108 Ambulance dispatch & 24x7 Casualty Hospital.
  * **YELLOW**: Urgent hospital consultation.
  * **GREEN**: Routine primary care, direct 1-click booking at nearest ESIS Dispensary.
  * **Clean Outcome View**: Large map hidden by default; includes **"Click here to view large map"** trigger.
  * **Blank Age Integrity**: Blank ages remain strictly `""` without defaulting to 35.

### 6. Health Facility Directory & Assam GIS Map (`/facility` & `/admin/facilities`)
* **Core Task**: Master health directory and interactive mapping of 98 Assam public and ESIC medical facilities.
* **Features**: Leaflet GIS map with district boundaries and GPS pins, nearest clinic calculator using the **Haversine Geodetic Formula**, and admin facility CRUD with Excel (`.xlsx`) import/export.

### 7. Triage Case History & Repeat Caller Lookup (`/admin/cases`)
* **Core Task**: Longitudinal caller case audit trail.
* **Features**: Standardized `CID...` case references, repeat caller lookup by phone/IP number showing prior symptoms and disposition, and administrative clinical analytics.

### 8. Community Doubts & Leaderboard (`/doubts` & `/admin/doubts`)
* **Core Task**: Agent knowledge exchange and administrative resolution forum.
* **Features**: Categorized doubt posting, admin resolution workflow (`pending` $\rightarrow$ `resolved`), 1-click FAQ promotion, and gamified agent monthly leaderboard.

### 9. Official Circulars & Document Repository (`/files` & `/admin/files`)
* **Core Task**: Digital repository of official ESIC claim forms (Forms 9, 19, 105, 142) and gazette circulars.
* **Features**: Full-text file search, category filtering, download counters, and admin file upload manager.

### 10. Interactive Quizzes & Assessments (`/quiz` & `/admin/quiz`)
* **Core Task**: Agent competency verification and skill assessment.
* **Features**: Timed multiple-choice quizzes, scoring engine, digital achievement badges, and admin question pool editor.

### 11. Onboarding SOPs & Training Guides (`/onboarding` & `/admin/onboarding`)
* **Core Task**: Digital induction curriculum for new call agents.
* **Features**: Step-by-step interactive SOP guides, reading progress checkmarks, and admin content editor.

### 12. Quick Data References & Emergency Directory (`/data` & `/contact`)
* **Core Task**: High-speed reference data mid-call.
* **Features**: Wage ceiling tables, contribution rates, benefit entitlement formulas, and emergency contact directory.

### 13. Team Directory & Organogram Visualizer (`/team` & `/admin/teams`)
* **Core Task**: Staff directory and organizational structure.
* **Features**: Interactive SVG Organogram Canvas displaying team leaders, medical officers, and agents.

### 14. Q&A Engine & Missing Content Analytics (`/admin/qa` & `/admin/missing-content`)
* **Core Task**: Knowledge base content management and query gap detection.
* **Features**: Full-text FAQ editor and automated logging of search queries that yielded zero results for content refinement.

### 15. Announcements & Push Notifications (`/admin/announcements` & `/admin/notifications`)
* **Core Task**: Real-time administrative broadcasting.
* **Features**: Markdown alert banners across all agent screens and Capacitor native push notification bridge.

### 16. Telemetry, Reports & 7-Day Recovery Vault (`/reports`, `/admin/reports`, `/admin/settings`)
* **Core Task**: Enterprise audit logging and accidental deletion recovery.
* **Features**: Individual agent daily logs, administrative Excel export (`.xlsx`), and 7-day soft-delete recovery ledger.

---

## 4. Complete Project Directory Structure

```
EKMS-3.0/
├── vercel.json                             # Vercel deployment configuration
├── package.json                            # Dependencies & scripts
├── tsconfig.json                           # TypeScript configuration (strict, ES2017+)
├── tailwind.config.js                      # Tailwind styling rules
│
├── app/                                    # Next.js 14 App Router
│   ├── (agent)/                            # Agent & Staff Facing Routes
│   │   ├── layout.tsx                      # Agent root layout (Navbar, Sidebar, Auth)
│   │   ├── page.tsx                        # / (Knowledge Search & Fast Action Hub)
│   │   ├── appointment/page.tsx            # /appointment (Dispensary OPD Appointment Desk)
│   │   ├── booking/page.tsx                # /booking (IP/IW Seat Booking Calendar)
│   │   ├── contact/page.tsx                # /contact (Emergency & Office Directory)
│   │   ├── data/page.tsx                   # /data (Quick Data & Wage Reference Tables)
│   │   ├── dispensary/                     # /dispensary (Dispensary Clinical OPD Suite)
│   │   │   ├── page.tsx                    # Dispensary dashboard
│   │   │   ├── appointment/page.tsx        # /dispensary/appointment (Live OPD Queue)
│   │   │   ├── doctor/page.tsx             # /dispensary/doctor (Doctor Consultation Desk)
│   │   │   ├── pharmacy/page.tsx           # /dispensary/pharmacy (Pharmacy Dispensing)
│   │   │   └── reception/page.tsx          # /dispensary/reception (Patient Check-in)
│   │   ├── doubts/page.tsx                 # /doubts (Community Doubts & Leaderboard)
│   │   ├── facility/page.tsx               # /facility (98 Health Facilities & Assam Map)
│   │   ├── files/page.tsx                  # /files (Official Circulars & Forms Repository)
│   │   ├── onboarding/page.tsx             # /onboarding (Agent Training & SOP Guides)
│   │   ├── privacy/page.tsx                # /privacy (Privacy Policy & PII Masking)
│   │   ├── profile/page.tsx                # /profile (Agent Profile, Badges & History)
│   │   ├── quiz/page.tsx                   # /quiz (Interactive Assessments)
│   │   ├── reports/page.tsx                # /reports (Personal Agent Activity Log)
│   │   ├── team/page.tsx                   # /team (Staff Directory & Organogram)
│   │   ├── terms/page.tsx                  # /terms (Terms of Service)
│   │   └── triage/page.tsx                 # /triage (AI Clinical Triage Engine)
│   │
│   ├── admin/                              # Administrator Portal (Role Protected)
│   │   ├── layout.tsx                      # Admin layout with AdminGuard
│   │   ├── page.tsx                        # Redirects to /admin/overview
│   │   ├── announcements/page.tsx          # /admin/announcements (Broadcast Notice Manager)
│   │   ├── appointment/page.tsx            # /admin/appointment (Master OPD Appointment Desk)
│   │   ├── bookings/page.tsx               # /admin/bookings (Seat Availability Calendar Rules)
│   │   ├── cases/page.tsx                  # /admin/cases (Clinical Triage Case Audit Trail)
│   │   ├── dispensary/page.tsx             # /admin/dispensary (Dispensary Doctor Duty Rosters)
│   │   ├── doubts/page.tsx                 # /admin/doubts (Doubt Resolution & Leaderboard)
│   │   ├── facilities/page.tsx             # /admin/facilities (Facility Registry CRUD)
│   │   ├── files/page.tsx                  # /admin/files (Document Repository Manager)
│   │   ├── missing-content/page.tsx        # /admin/missing-content (Search Gap Analysis Log)
│   │   ├── notifications/page.tsx          # /admin/notifications (System Push Notifications)
│   │   ├── onboarding/page.tsx             # /admin/onboarding (Training Content Editor)
│   │   ├── overview/page.tsx               # /admin/overview (KPI Dashboard & Live Analytics)
│   │   ├── qa/page.tsx                     # /admin/qa (FAQ & Knowledgebase CRUD)
│   │   ├── quiz/page.tsx                   # /admin/quiz (Quiz & Assessment Builder)
│   │   ├── reports/page.tsx                # /admin/reports (System-Wide Activity Logs)
│   │   │   └── [email]/page.tsx            # Individual Agent Detailed Call Report
│   │   ├── settings/page.tsx               # /admin/settings (7-Day Deletion Vault & Settings)
│   │   └── teams/page.tsx                  # /admin/teams (Agent Team Assignments)
│   │
│   ├── api/                                # Serverless & Edge API Routes (Hosted on Vercel)
│   │   ├── appointments/
│   │   │   ├── delete/route.ts             # Batched appointment deletion & tombstone sync
│   │   │   └── next-token/route.ts         # Mutex-protected 6-digit token generator
│   │   ├── auth/security-lock/route.ts     # Brute-force lockout protector
│   │   ├── caller/lookup/route.ts          # Caller phone/IP lookup
│   │   ├── cases/route.ts                  # Clinical triage cases stats & creation
│   │   ├── crm/live-sync/route.ts          # Ingestion endpoint for "Send to Triage" Bookmarklet
│   │   ├── doctor-availability/route.ts    # Real-time doctor roster query
│   │   ├── ekms-ai/chat/route.ts           # AI clinical assistant conversation engine
│   │   ├── facilities/
│   │   │   ├── availability/route.ts       # Facility open/closed status
│   │   │   └── nearest/route.ts            # Haversine nearest clinic locator
│   │   ├── google-sheets/
│   │   │   ├── record/route.ts             # Asynchronous Google Sheets mirror
│   │   │   └── sync/route.ts               # Bulk sync trigger
│   │   ├── recently-deleted/route.ts       # 7-day soft-delete vault operations
│   │   ├── triage/
│   │   │   ├── caller-lookup/route.ts      # Caller case history
│   │   │   └── ip/route.ts                 # IP details lookup
│   │   ├── v1/appointments/route.ts        # REST API for external/mobile integration
│   │   └── version/route.ts                # SemVer build verification
│   │
│   └── sw.js                               # Service Worker for PWA offline support
│
├── components/                             # Reusable React Components
│   ├── appointments/                       # Modals, Slips, and Scheduling Pickers
│   ├── auth/                               # AdminGuard, LoginModal, PageAccessGuard
│   ├── common/                             # AppUpdateBanner, ActivityTracker, Loaders
│   ├── layout/                             # EkmsNavbar, EkmsSidebar, Floating Chatbot
│   ├── team/                               # OrganogramCanvas
│   └── triage/                             # TriageConsole, ResultPanel, DhwaniCrmSyncBridge
│       └── map/                            # AssamMap (Leaflet GIS) & SSR MapWrapper
│
├── context/                                # React Context Providers
│   ├── AuthContext.tsx                     # Authentication state & role context
│   └── PopupContext.tsx                    # Global toast, alert & modal coordinator
│
├── data/                                   # Local Data Fallbacks & Sequence Stores
│   ├── assam_pincodes.json                 # Pincode-to-District mapping database
│   ├── booking_sequence.json               # Atomic token sequence persistence
│   ├── cases_cache.json                    # Cached triage case records
│   ├── facilities.json                     # Static registry of 98 Assam health facilities
│   ├── facilities_cache.json               # Dynamic facility availability cache
│   ├── google_sheets_records.json          # Cached Google Sheets mirrored records
│   └── recently_deleted.json               # Soft-deleted appointment audit trail
│
├── lib/                                    # Core Utilities, Engines & DB Adapters
│   ├── activityLogger.ts                   # Agent user action telemetry
│   ├── apiKeyAuth.ts                       # External API key validation
│   ├── appointmentTypes.ts                 # Shared TypeScript interfaces for bookings
│   ├── assamLocations.js                   # Coordinates & geo-polygons for Assam
│   ├── authSecurity.js                     # Rate-limiting & failed login mitigations
│   ├── broadcastSync.js                    # Cross-tab broadcast channel sync
│   ├── cache.ts                            # In-memory LRU cache
│   ├── callerId.js                         # Standardized caller ID generator
│   ├── caseId.js                           # Unique triage case reference generator
│   ├── clinicalAdaptiveEngine.js           # Adaptive symptom decision tree
│   ├── clinicalProtocols.json              # 40+ medical symptom triage protocols
│   ├── clinicalScoring.js                  # Algorithmic severity calculator
│   ├── db.js                               # Multi-DB fallback resolver
│   ├── districts.js                        # Assam district boundaries & centroids
│   ├── doctorAvailability.ts               # Doctor OPD duty roster utilities
│   ├── doctorChatEngine.js                 # Doctor-agent consult chat engine
│   ├── ekmsApi.js                          # Client-side API fetch client
│   ├── ekmsAppointmentApi.js               # Client-side appointment service
│   ├── facilityAvailability.js             # Real-time slot availability calculator
│   ├── feedbackLearningEngine.js           # Triage protocol learning engine
│   ├── firebase.ts                         # Dual Firebase modular SDK initialization
│   ├── firestoreCache.ts                   # Firestore offline persistence
│   ├── geo.js                              # Haversine distance calculator
│   ├── googleSheetsSync.js                 # Client-side Google Sheets synchronization
│   ├── groqPool.js                         # High-speed LLM connection pool
│   ├── maskUtils.ts                        # PII data masking (phone, IP numbers)
│   ├── notificationService.ts              # System notification dispatcher
│   ├── pageAccess.ts                       # Permission mapping rules
│   ├── protocolMatcher.js                  # Semantic symptom-to-protocol matcher
│   ├── rateLimit.ts                        # In-memory IP rate limiter
│   ├── recentlyDeleted.js                  # Soft-delete helper functions
│   ├── serverSheetsSync.js                 # Server-side Google Sheets service account
│   ├── slotTiming.js                       # OPD time-slot calculator & auto-bumper
│   ├── speechRecognition.js                # Speech-to-text voice input engine
│   ├── triageDb.ts                         # Triage database operations
│   ├── triageEngine.js                     # Core clinical rule evaluator
│   ├── triageSync.ts                       # Triage case sync coordinator
│   ├── types.ts                            # General application types
│   ├── useStaffDirectory.ts                # React hook for dispensary staff directory
│   └── utils.ts                            # Date formatters, string & Tailwind helpers
│
└── public/                                 # Static Assets & PWA Manifest
    ├── favicon.ico
    ├── manifest.json                       # Web App Manifest
    ├── triage-logo.png
    └── icons/                              # PWA application icons
```

---

## 5. Firebase Multi-Database Architecture & Data Schemas

```
                          +-----------------------------------+
                          |      Firebase Firestore Layer     |
                          +-----------------+-----------------+
                                            |
         +----------------------------------+----------------------------------+
         |                                  |                                  |
+--------v--------+                +--------v--------+                +--------v--------+
|   `bookingDb`   |                | `casesSettings` |                |    `coreDb`     |
|  Appointments,  |                |  Clinical Case  |                | Authentication, |
|  Doctor Rosters |                | Sessions & Logs |                | Facilities, KB  |
+-----------------+                +-----------------+                +-----------------+
         |
         +--- Failover Circuit Breaker ---> Fallback DB & Local Memory Cache
```

### Firestore Collection Reference
1. **`appointments`**: `tokenNo`, `patientName`, `phone`, `age`, `sex`, `ipNumber`, `facilityId`, `facilityName`, `doctorName`, `appointmentDate`, `timeSlot`, `status`, `stage` (1=Reception, 2=Doctor, 3=Pharmacy), `chiefComplaint`, `vitals`, `prescriptions`, `createdAt`.
2. **`bookings`**: `YYYY-MM-DD` documents storing daily IP/IW quota, `seats`, and `bookedRecords[]` (`agentEmail`, `ipName`, `phone`, `visited`, `rescheduled`).
3. **`cases`**: `CID...` documents storing clinical triage assessment records (`callerName`, `phone`, `urgency`, `protocol`, `chiefComplaint`, `triageAnswers`, `recommendedFacility`).
4. **`facilities`**: 98 Assam health facility profiles (`name`, `category`, `type`, `district`, `pincode`, `lat`, `lng`, `operatingHours`, `doctors[]`).
5. **`doubts`**: Community doubt tickets (`question`, `author`, `authorEmail`, `status`, `resolutionText`, `resolvedBy`).
6. **`announcements`**: Broadcast messages (`message`, `isVisible`, `postedBy`, `createdAt`).
7. **`daily_activity`**: User telemetry documents (`searchesCount`, `searches[]`, `filesDownloaded`, `triageCompleted`, `pageVisits`).
8. **`recently_deleted`**: 7-day soft-delete ledger (`originalId`, `itemType`, `deletedBy`, `deletedAt`, `expiresAt`, `recordData`).

---

## 6. Concurrency Guarantees & Subsystems

1. **Token Mutex (`sequenceMutex`)**: Eliminates sequence collisions on simultaneous bookings, enforcing strict 6-digit canonical tokens (`ESI-000105-DISP`).
2. **Slot Auto-Bump (`findNextAvailableSlot`)**: When identical slot times are booked at the same second, advances by 3 minutes (`11:18 AM` $\rightarrow$ `11:21 AM`) without failing.
3. **Haversine Geodesic Locator**: Calculates distance from patient PIN/district coordinates to all 98 Assam clinics in < 5 ms.
4. **Batched Deletion & Tombstone Channel**: Uses batched Firestore `where in` queries (max 30 tokens per chunk) and updates `system_sync/deletions` with `BroadcastChannel` for 0ms cross-client sync.

---

## 7. Vercel Hosting Configuration

* **Runtime**: Next.js 14 App Router on Vercel Serverless Node.js & Edge Runtime.
* **Configuration File (`vercel.json`)**:
```json
{
  "framework": "nextjs",
  "buildCommand": "npm run build"
}
```
* **Production Build Validation**: Compiles with 0 TypeScript errors (`npx tsc --noEmit`) and generates all 40 static & dynamic routes cleanly (`npm run build`).
