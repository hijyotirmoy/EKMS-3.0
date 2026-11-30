# ESIC Knowledge Management System (EKMS 3.0) — Complete Architecture & Design Specification

> **Production Platform**: Next.js 14 (App Router) • TypeScript • Tailwind CSS • Firebase Firestore (Modular SDK v10) • **Hosted on Vercel** • Capacitor Android PWA

---

## 1. System Vision & Architecture Paradigm

**EKMS 3.0** is an enterprise healthcare operations platform built for ESIC (Employees' State Insurance Corporation). It serves 104 helpline call center agents, dispensary medical officers, pharmacists, and health administrators across Assam.

```mermaid
graph TD
    subgraph Inbound Call Telephony
        Caller([Beneficiary / IP]) -->|Dials 104 / ESIC| PBX[Dhwani CRM / PBX Telephony]
        PBX -->|Call Connected| CRMGUI[Agent Screen: Dhwani CRM]
        CRMGUI -->|1-Click 'Send to Triage' Bookmarklet| Bridge[Vercel API: /api/crm/live-sync]
    end

    subgraph EKMS 3.0 Platform on Vercel
        Bridge -->|Instant Sync| Triage[/triage - AI Clinical Triage]
        
        AgentPortal[Agent Workspace] --> Search[/ - Global KB Search & Circulars]
        AgentPortal --> SeatBooking[/booking - IP/IW Seat Reservation]
        AgentPortal --> OPDDesk[/appointment - Dispensary OPD Desk]
        AgentPortal --> Directory[/facility - 98 Health Facilities & Assam Map]
        AgentPortal --> Forum[/doubts - Community Doubts & Leaderboard]
        AgentPortal --> Training[/quiz & /onboarding - Training & SOPs]
        AgentPortal --> DataDocs[/data & /files - Quick Tables & Circular PDFs]
        AgentPortal --> Org[/team - Organogram Canvas]
        AgentPortal --> PersonalLog[/reports - Personal Call Activity]

        DispensarySuite[Dispensary OPD Suite] --> D1[/dispensary/reception - Check-in]
        DispensarySuite --> D2[/dispensary/doctor - Consult & Rx]
        DispensarySuite --> D3[/dispensary/pharmacy - Dispensing]

        AdminPortal[Admin Command Center] --> AdmOverview[/admin/overview - Live KPI Grid]
        AdminPortal --> AdmAppt[/admin/appointment - Master OPD Roster]
        AdminPortal --> AdmBookings[/admin/bookings - Seat Rules & Calendars]
        AdminPortal --> AdmCases[/admin/cases - Triage Case History]
        AdminPortal --> AdmFacilities[/admin/facilities - Facility Registry CRUD]
        AdminPortal --> AdmDoubts[/admin/doubts - Doubt Resolution]
        AdminPortal --> AdmQA[/admin/qa & /admin/missing-content - KB Engine]
        AdminPortal --> AdmVault[/admin/settings - 7-Day Deletion Vault]
    end

    subgraph Persistence Layer
        OPDDesk --> Engine[Atomic Slot Auto-Bump & Token Mutex Engine]
        SeatBooking --> Engine
        Engine --> Firestore[(Firebase Firestore Multi-DB Cluster)]
        Engine --> GSheets[Google Sheets Real-Time Mirror]
    end
```

---

## 2. Telephony Boundary & Data Ingestion

> [!IMPORTANT]
> **No Voice Calls in EKMS**: EKMS **does NOT receive, host, or process voice phone calls**. Inbound calls arrive exclusively on **Dhwani CRM / PBX**.
> - **The Problem It Solves**: Having agents manually re-type 10-digit mobile numbers, 10-digit ESIC IP numbers, ages, and districts while on a call wastes ~45 seconds per call and causes typos.
> - **The "Send to Triage" Solution**: A lightweight JavaScript bookmarklet sits on the agent's Chrome bookmarks bar. When clicked on a Dhwani CRM Beneficiary page (`/app/beneficiary/*`), it extracts the caller's demographics directly from the CRM DOM (`cur_frm.doc`), stamps the payload with the agent's email (`frappe.session.user`), and posts it to `/api/crm/live-sync`.
> - **Zero-Typing Intake**: The agent's open `/triage` tab receives the payload and auto-fills the caller card in **0 ms** with zero cross-agent leakage.

---

## 3. Comprehensive Module-by-Module Specification

### Module 1: Home & Global Knowledge Base Search (`/`)
* **Purpose**: Single search bar for circulars, medical rules, ESIC scheme benefits, and clinical guidelines.
* **Key Features**:
  * Real-time query search across FAQs, circulars, and procedure guides.
  * Tag filtering (e.g., `#SicknessBenefit`, `#Maternity`, `#SuperSpecialty`, `#Dispensary`).
  * Instant action quick-tiles: *Start Clinical Triage*, *Book OPD Appointment*, *Locate Health Facility*, *Submit Doubt*.
  * Live alert ticker showing broadcast announcements posted by administrators.

### Module 2: IP / IW Seat Booking & Availability Calendar (`/booking` & `/admin/bookings`)
* **Purpose**: Manages monthly seat quotas for Insured Persons (IP) and Insured Women (IW) visiting regional ESIC branch offices.
* **Key Features**:
  * **Dual-Month Calendar**: Side-by-side interactive calendar showing remaining daily quota per date.
  * **Quota Color Coding**: Green (available seats), Amber (filling fast), Red (fully booked/public holiday).
  * **Atomic Booking**: Transactions verify remaining seats before committing; increments booked count atomically.
  * **Reschedule & Cancellation**: Complete audit trail stored in `rescheduleLogs` with previous date, new date, and agent identifier.
  * **Admin Rules (`/admin/bookings`)**: Set seat limits per day, block public holidays, and override capacity.

### Module 3: Dispensary OPD Appointments & Queue Desk (`/appointment` & `/admin/appointment`)
* **Purpose**: Real-time appointment scheduling for primary healthcare consultations at ESIS Dispensaries.
* **Key Features**:
  * **3-Minute Slot Grid**: Morning (10:00 AM – 01:00 PM) and Afternoon (02:00 PM – 04:00 PM) slots.
  * **Doctor OPD Duty Roster**: Shows which medical officer is on duty per dispensary before booking.
  * **Monotonic Token Mutex**: Guarantees strictly sequential 6-digit tokens (`ESI-000105-DISP`).
  * **Slot Auto-Bumper (`findNextAvailableSlot`)**: If two agents pick the same time simultaneously, automatically bumps to the next free 3-minute window without throwing errors.
  * **Appointment Slip Generator**: Printable/downloadable OPD token slip with patient details, barcode/token, and instructions.
  * **Admin Master Roster (`/admin/appointment`)**: Filter by dispensary, doctor, status; instant bulk deletion with 0ms optimistic UI and batched Firestore `where in` queries.

### Module 4: 3-Stage Dispensary OPD Clinical Suite (`/dispensary/*`)
* **Purpose**: Touch-screen interface for dispensary staff to manage daily footfall and track consultations.
* **The 3 Stages**:
  1. **Reception (`/dispensary/reception`)**: Patient check-in, token slip printing, IP number verification, vitals entry (BP, Pulse, Temperature, Weight).
  2. **Doctor Desk (`/dispensary/doctor`)**: Reviews AI triage notes, records diagnosis, issues digital prescription, selects consult type (*General OPD, Sickness Certificate, Referral*).
  3. **Pharmacy (`/dispensary/pharmacy`)**: Pharmacist views doctor's prescription, logs medicine batch dispensation, marks appointment `completed`.
  4. **Live OPD Queue (`/dispensary/appointment`)**: Real-time waiting room display board.

### Module 5: AI Clinical Triage & Navigation (`/triage`)
* **Purpose**: Algorithmic medical assessment assisting agents to evaluate symptom severity and route patients safely.
* **Key Features**:
  * **Adaptive Symptom Decision Tree**: 40+ clinical protocols (Chest Pain, Acute Abdomen, Stroke, Pediatric Fever, Trauma).
  * **Urgency Scoring**: Instant severity badge:
    * **RED (Immediate Life-Threatening)**: Directs to 108 Emergency Ambulance dispatch and nearest 24x7 Casualty Hospital.
    * **YELLOW (Urgent)**: Directs to nearest Civil Hospital or ESIC Model Hospital.
    * **GREEN (Non-Urgent / Routine)**: Directs to nearest ESIS Dispensary with 1-click appointment booking.
  * **Non-Clinical Call Mode**: Toggle for administrative questions (reimbursement, card renewal) with structured fields.
  * **Clean Outcome View**: Large map hidden by default; includes a streamlined **"Click here to view large map"** button.
  * **Blank Age Integrity**: Unentered age fields remain strictly blank (`""`) without defaulting to 35.

### Module 6: Health Facility Directory & Assam GIS Map (`/facility` & `/admin/facilities`)
* **Purpose**: Master registry and interactive locator of 98 public and ESIC healthcare facilities across Assam.
* **Key Features**:
  * **Facility Types**: ESIS Dispensaries, ESIC Model Hospitals, Tie-Up Hospitals, Branch Offices, NHM PHC/CHC/DH.
  * **Leaflet GIS Map**: Full interactive map with district boundaries, color-coded markers, and GPS user location.
  * **Nearest Facility Calculator**: Uses the **Haversine Geodetic Formula** to compute distance in kilometers from the caller's PIN code or district coordinates.
  * **Admin Facility CRUD (`/admin/facilities`)**: Add new clinics, update doctors, set operational timings, bulk import/export via Excel (`.xlsx`).

### Module 7: Case History & Repeat Caller Lookup (`/admin/cases`)
* **Purpose**: Longitudinal patient audit trail and repeat caller intelligence.
* **Key Features**:
  * **Case ID Generator (`CID...`)**: Standardized case references linking call timestamps, agent email, and advice.
  * **Repeat Caller Lookup**: When an agent enters a phone number or IP number, past call records appear instantly with previous symptoms, prescribed clinics, and disposition.
  * **Admin Triage Analytics (`/admin/cases`)**: Protocol distribution charts, urgency breakdown (RED vs YELLOW vs GREEN), and referral destination reports.

### Module 8: Community Doubts & Leaderboard (`/doubts` & `/admin/doubts`)
* **Purpose**: Peer-to-peer and admin-moderated knowledge exchange for call center agents.
* **Key Features**:
  * **Doubt Submission**: Agents ask complex questions regarding scheme eligibility, Form 105, or biometric hurdles.
  * **Admin Resolution Workflow (`/admin/doubts`)**: Admins review, draft authoritative answers, and mark status (`pending` $\rightarrow$ `resolved`).
  * **Knowledge Base Promotion**: 1-click action to promote resolved doubts into the permanent FAQ database (`/admin/qa`).
  * **Gamified Leaderboard**: Monthly agent rankings based on participation, verified resolutions, and quiz scores.

### Module 9: Official Circulars & Document Repository (`/files` & `/admin/files`)
* **Purpose**: Centralized digital repository for gazette notifications, benefit circulars, and downloadable claim forms.
* **Key Features**:
  * Downloadable PDF claim forms (Form 9, Form 19, Form 105, Form 142).
  * Fast full-text search with category filters (*Forms, Circulars, User Manuals, Notifications*).
  * File download telemetry logged in `daily_activity` collection.
  * Admin upload manager (`/admin/files`) with category tagging and file deprecation toggle.

### Module 10: Interactive Quizzes & Assessments (`/quiz` & `/admin/quiz`)
* **Purpose**: Continuous skill evaluation and knowledge certification for helpline staff.
* **Key Features**:
  * Timed multiple-choice assessments covering ESIC Act rules, triage urgency red flags, and customer service standards.
  * Automatic scoring, answer explanations, and digital completion badges.
  * Admin Quiz Builder (`/admin/quiz`): Create question pools, randomize options, set passing percentages.

### Module 11: Onboarding SOPs & Training Guides (`/onboarding` & `/admin/onboarding`)
* **Purpose**: Guided digital induction curriculum for newly recruited agents.
* **Key Features**:
  * Step-by-step interactive modules covering call etiquette, CRM navigation, triage flow, and appointment policies.
  * Personal progress tracker with checkmarks.
  * Admin Module Editor (`/admin/onboarding`): Update training manuals, add video/PDF links, rearrange steps.

### Module 12: Quick Data References & Emergency Directory (`/data` & `/contact`)
* **Purpose**: Fast reference cheat-sheets for agents mid-call.
* **Key Features**:
  * Wage ceiling charts, contribution rate tables, cash benefit entitlement formulas.
  * Emergency telephone directory: 104 Health Helpline, 108 Ambulance Dispatch, 102 Janani Shishu, ESIC Regional Directorate contacts.

### Module 13: Team Directory & Organogram Visualizer (`/team` & `/admin/teams`)
* **Purpose**: Visual organizational hierarchy and duty contact directory.
* **Key Features**:
  * Interactive SVG Organogram Canvas showing Team Leaders, Quality Analysts, Medical Officers, and Agents.
  * Direct contact numbers and shift schedules.

### Module 14: Q&A Engine & Missing Content Analytics (`/admin/qa` & `/admin/missing-content`)
* **Purpose**: Continuous knowledge base optimization and gap analysis.
* **Key Features**:
  * Full-text editable FAQ database powering the global search bar on `/`.
  * **Missing Content Tracker (`/admin/missing-content`)**: Automatically records search queries that returned 0 results, allowing content managers to write guidance for unaddressed caller questions.

### Module 15: Announcements & Push Notification Center (`/admin/announcements` & `/admin/notifications`)
* **Purpose**: Instant operational communication across all agent workstations.
* **Key Features**:
  * Markdown-supported announcement banners shown at the top of all agent pages.
  * Capacitor Native Notification sync for mobile staff app.

### Module 16: Telemetry, Reports & 7-Day Recovery Vault (`/reports`, `/admin/reports`, `/admin/settings`)
* **Purpose**: Enterprise operational audit, KPI reporting, and data protection.
* **Key Features**:
  * **Agent Daily Log (`/reports`)**: Tracks individual call volume, search queries, downloads, and average duration.
  * **Admin Excel Export (`/admin/reports`)**: 1-click export of complete appointment rosters and activity logs via SheetJS (`xlsx`).
  * **7-Day Recently Deleted Vault (`/admin/settings`)**: Soft-deleted appointments are retained in a recoverable ledger for 7 days before permanent purge.

---

## 4. Complete File & Directory Map

```
EKMS-3.0/
├── vercel.json                             # Vercel deployment configuration
├── package.json                            # Dependencies & npm scripts
├── tsconfig.json                           # TypeScript configuration (strict, ES2017+)
├── tailwind.config.js                      # Tailwind styling rules
│
├── app/                                    # Next.js 14 App Router
│   ├── (agent)/                            # Agent Facing Pages
│   │   ├── layout.tsx                      # Agent root layout (Navbar, Sidebar, Auth)
│   │   ├── page.tsx                        # / (Knowledge Search & Fast Action Hub)
│   │   ├── appointment/page.tsx            # /appointment (Dispensary Appointment Desk)
│   │   ├── booking/page.tsx                # /booking (IP/IW Seat Booking Calendar)
│   │   ├── contact/page.tsx                # /contact (Emergency & Office Directory)
│   │   ├── data/page.tsx                   # /data (Quick Data & Wage Reference Tables)
│   │   ├── dispensary/                     # /dispensary (Dispensary OPD Suite)
│   │   │   ├── page.tsx                    # Dispensary overview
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
│   │   ├── BulkUploadModal.tsx             # Bulk CSV appointment intake
│   │   ├── CancelAppointmentModal.tsx       # Appointment cancellation dialog
│   │   ├── ClinicalSummaryModal.tsx        # Pre-consultation clinical summary modal
│   │   ├── DoctorAvailabilityModal.tsx     # Live doctor roster & leave viewer
│   │   └── SlotAvailabilityModal.tsx       # Real-time slot grid & time picker
│   │
│   ├── auth/                               # Access Control & Security Guards
│   │   ├── AdminGuard.tsx                  # Role guard for Admin & Master Admin routes
│   │   ├── LoginModal.tsx                  # Email/password & Google OAuth modal
│   │   └── PageAccessGuard.tsx             # Granular per-page permission checker
│   │
│   ├── common/                             # Shared Global Components
│   │   ├── ActivityTracker.tsx             # Background session telemetry logger
│   │   ├── AppLoader.tsx                   # Fluid brand loading screen
│   │   ├── AppUpdateBanner.tsx             # SemVer update prompt banner
│   │   ├── MaintenanceModal.tsx            # System maintenance overlay
│   │   ├── NativeNotificationSync.tsx      # Capacitor native push notification bridge
│   │   ├── NotificationDrawer.tsx          # Real-time alert slide-out drawer
│   │   ├── NotificationModal.tsx           # Global announcement pop-up
│   │   ├── PageTitleUpdater.tsx            # Dynamic head title updater
│   │   └── ReportIssueModal.tsx            # Bug report & feedback intake
│   │
│   ├── layout/                             # Structural Application Layouts
│   │   ├── EkmsChatbot.tsx                 # Floating global AI assistant widget
│   │   ├── EkmsNavbar.tsx                  # Sticky topbar with search & profile
│   │   └── EkmsSidebar.tsx                 # Expandable primary navigation sidebar
│   │
│   ├── team/                               # Organization & Hierarchy
│   │   └── OrganogramCanvas.tsx            # Interactive org-chart visualizer
│   │
│   └── triage/                             # Clinical Triage Engine UI
│       ├── CallerHistorySection.jsx        # Repeat caller history with past calls
│       ├── CaseHandoverForwarding.jsx      # Doctor referral & 108 ambulance dispatch
│       ├── CaseLogs.jsx                    # Triage session logs
│       ├── DhwaniCrmSyncBridge.jsx         # Live bidirectional CRM bridge & Bookmarklet generator
│       ├── EkmsAiChatArea.jsx              # Conversational clinical questioning UI
│       ├── NonClinicalEnquiryForm.jsx      # General inquiry form (reimbursement, etc.)
│       ├── presets.js                      # Clinical question presets & triage rules
│       ├── TriageConsole.jsx               # Master triage orchestrator panel
│       ├── TriageResultPanel.jsx           # Outcome panel with "View Large Map" button
│       ├── UrgencyBadge.jsx                # Red/Yellow/Green severity tag
│       └── map/                            # Assam Health Map Sub-Module
│           ├── AssamMap.jsx                # Full Leaflet GIS map with 98 facility markers
│           └── MapWrapper.jsx              # SSR dynamic wrapper for Leaflet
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

## 5. Firebase Firestore Collections & Data Schemas

EKMS uses **Firebase Firestore** as its real-time multi-database cloud store:

### 1. `appointments` (Dispensary OPD Appointments)
* **Document ID**: Auto-generated Firestore ID
* **Schema**:
```typescript
interface AppointmentRecord {
  id: string;
  tokenNo: string;               // Normalized: ESI-000105-DISP
  patientName: string;
  phone: string;
  age?: string;                  // Strictly blank "" if not provided
  sex?: 'Male' | 'Female' | 'Other';
  ipNumber: string;              // 10-digit ESIC IP number
  facilityId: string;
  facilityName: string;          // e.g. "ESIS Dispensary, Amingaon"
  doctorName: string;
  doctorEmail?: string;
  appointmentDate: string;       // YYYY-MM-DD
  timeSlot: string;              // e.g. "11:18 AM - 11:21 AM"
  status: 'scheduled' | 'with_doctor' | 'pharmacy_queue' | 'completed' | 'cancelled';
  stage: 1 | 2 | 3;              // 1: Reception, 2: Doctor, 3: Pharmacy
  chiefComplaint?: string;
  vitals?: { bp?: string; pulse?: string; temp?: string; weight?: string };
  consultationType?: string;     // Medical Consultation, Sickness Certificate, etc.
  doctorNotes?: string;
  prescriptions?: Array<{ medicine: string; dosage: string; days: number }>;
  bookedByEmail: string;
  createdAt: number;
}
```

### 2. `bookings` (IP / IW Seat Quotas)
* **Document ID**: `YYYY-MM-DD` (e.g., `2026-12-05`)
* **Schema**:
```typescript
interface DayBookingQuota {
  seats: number;                 // Remaining available seats
  text?: string;                 // Admin notice ("Public Holiday", "Meeting")
  bookedRecords: Array<{
    agentEmail: string;
    ipName: string;
    phone: string;
    timestamp: number;
    visited: boolean;
    rescheduled?: boolean;
  }>;
}
```

### 3. `cases` (Clinical Triage Records)
* **Document ID**: `CID...` (e.g., `CID0020A895`)
* **Schema**:
```typescript
interface TriageCaseRecord {
  caseRef: string;
  callerName: string;
  phone: string;
  age?: string;
  sex?: string;
  district: string;
  ipNumber?: string;
  urgency: 'RED' | 'YELLOW' | 'GREEN';
  protocol: string;              // e.g. "Gastric Discomfort & Acidity"
  chiefComplaint: string;
  triageAnswers: Record<string, string>;
  recommendedFacility: string;
  ambulanceDispatched?: boolean;
  agentEmail: string;
  createdAt: number;
}
```

### 4. `facilities` (Assam Health Facility Directory)
* **Document ID**: Auto-generated Firestore ID
* **Schema**:
```typescript
interface FacilityRecord {
  id: string;
  name: string;                  // e.g. "ESIS Dispensary, Jalukbari"
  category: 'ESIC' | 'NHM';
  type: 'ESIS Dispensary' | 'ESIC Hospital' | 'Tie-up Hospital' | 'Branch Office' | 'NHM DH' | 'NHM CHC' | 'NHM PHC';
  address: string;
  district: string;
  pincode: string;
  lat: number;
  lng: number;
  phone?: string;
  operatingHours: string;        // "Mon-Sat 10AM-4PM (Closed Sunday)"
  doctors?: Array<{ name: string; email: string; onDuty: boolean }>;
}
```

### 5. `doubts` (Community Knowledge Forum)
* **Document ID**: Auto-generated Firestore ID
* **Schema**:
```typescript
interface DoubtRecord {
  id: string;
  question: string;
  description?: string;
  author: string;
  authorEmail: string;
  status: 'pending' | 'waiting' | 'resolved';
  resolutionText?: string;
  resolvedBy?: string;
  resolvedByEmail?: string;
  promotedToQA?: boolean;
  createdAt: number;
}
```

### 6. `announcements` (Broadcast Notices)
* **Document ID**: Auto-generated Firestore ID
* **Schema**:
```typescript
interface AnnouncementRecord {
  id: string;
  message: string;               // Markdown-enabled text
  isVisible: boolean;
  postedBy: string;
  createdAt: number;
}
```

### 7. `daily_activity` (Agent Telemetry & Call Logs)
* **Document ID**: `${email.toLowerCase()}_${YYYY-MM-DD}`
* **Schema**:
```typescript
interface DailyActivityRecord {
  email: string;
  name: string;
  date: string;                  // YYYY-MM-DD
  searchesCount: number;
  searches: string[];
  filesDownloaded: number;
  triageCompleted: number;
  appointmentsBooked: number;
  pageVisits: Record<string, number>; // Seconds spent per page
}
```

### 8. `recently_deleted` (7-Day Soft-Delete Vault)
* **Document ID**: Auto-generated Firestore ID
* **Schema**:
```typescript
interface RecentlyDeletedRecord {
  originalId: string;
  itemType: 'appointment' | 'case' | 'user' | 'facility';
  deletedBy: string;
  deletedByEmail: string;
  deletedAt: number;
  expiresAt: number;             // deletedAt + 7 days
  recordData: any;
}
```

---

## 6. Core Algorithms & Technical Subsystems

### 6.1 Concurrency-Safe Monotonic Token Mutex
* **Endpoint**: `/api/appointments/next-token`
* **Mechanism**: Requests are serialized through an in-memory Promise mutex chain (`sequenceMutex`). The engine retrieves the active maximum sequence, adds $+1$, and writes back.
* **Output Standard**: $\text{ESI-}[0-9]{6}\text{-DISP}$ (always 6 zero-padded digits, e.g. `ESI-000105-DISP`).

### 6.2 Slot Auto-Bump (`findNextAvailableSlot`)
* **Mechanism**: If multiple agents confirm the same doctor and slot (e.g., `11:18 AM`), the algorithm detects the collision and automatically advances by 3 minutes to `11:21 AM`.
* **Rules**: Strictly respects facility operating windows (Mon–Sat 10:00 AM – 01:00 PM and 02:00 PM – 04:00 PM; closed Sundays).

### 6.3 Haversine Geodesic Facility Distance
$$d = 2R \arcsin \left( \sqrt{\sin^2\left(\frac{\Delta \phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta \lambda}{2}\right)} \right)$$
* Calculates the exact distance in kilometers from the patient's coordinates to all 98 Assam health facilities to rank the nearest clinics instantaneously.

### 6.4 Batched Deletion & Cross-Tab Broadcast
* **Batched Queries**: Batches up to 30 tokens in a single Firestore `where in` query, reducing 1,000 queries to ~16 and eliminating browser QUIC buffer overflow.
* **Tombstone Sync**: Deletions update `system_sync/deletions` in Firestore and trigger `BroadcastChannel("ekms_triage_sync_v1")` to instantly purge deleted records from all connected agent screens with 0ms delay.

---

## 7. Hosting & Production Configuration (Vercel)

### 7.1 `vercel.json`
```json
{
  "framework": "nextjs",
  "buildCommand": "npm run build"
}
```

### 7.2 Production Environment Variables
```env
# Firebase Firestore SDK Credentials
NEXT_PUBLIC_FIREBASE_API_KEY=AIzaSy...
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=ekms-esic.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=ekms-esic
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=ekms-esic.appspot.com
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
NEXT_PUBLIC_FIREBASE_APP_ID=...

# Groq High-Speed LLM Inference
GROQ_API_KEY=gsk_...

# Google Sheets Master Mirror
GOOGLE_SHEETS_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n..."
GOOGLE_SHEETS_CLIENT_EMAIL=ekms-sheets-sync@...iam.gserviceaccount.com
GOOGLE_SHEETS_SPREADSHEET_ID=1k...
```
