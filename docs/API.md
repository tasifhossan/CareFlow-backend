# CareFlow Backend API Reference

Base URL: `http://localhost:5000` (configurable via `PORT`).

Health check: `GET /health` (public) -> `200 OK` `{ "status": "ok" }`.

---

## Overview & Conventions

### Authentication & Refresh-Token Rotation

- **Access Tokens**: Short-lived JWTs (`15m` TTL) passed in the `Authorization: Bearer <accessToken>` header. Payload: `{ userId, organizationId, role }`.
- **Refresh Tokens**: Long-lived JWTs (`7d` TTL, unique `jti`), stored as SHA-256 hashes in the `RefreshToken` table.
- **Rotation**: Calling `POST /api/auth/refresh` atomically revokes the presented refresh token (`revokedAt`) and issues a new `(accessToken, refreshToken)` pair inside a database transaction. Reusing a revoked or expired refresh token returns `401 UNAUTHORIZED`. Calling `POST /api/auth/logout` revokes the refresh token.

### Error Response Shape

All error responses follow a uniform JSON envelope:

```json
{
  "error": {
    "message": "Human-readable description",
    "code": "ERROR_CODE"
  }
}
```

Common global error codes:

- `400 VALIDATION_ERROR`: Zod schema or query/body validation failure (all request body schemas use `.strict()`, rejecting unknown fields).
- `401 UNAUTHORIZED`: Missing, malformed, invalid, or expired access/refresh token.
- `403 FORBIDDEN`: Authenticated user lacks the required `Role`.
- `404 NOT_FOUND`: Resource does not exist or is not visible to the caller.
- `500 INTERNAL_SERVER_ERROR`: Unexpected server error.

### Pagination Shape

Paginated list endpoints accept `?page=` (default `1`) and `?limit=` (default `20`, max `100`) and return:

```json
{
  "data": [],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 0
  }
}
```

### Multi-Tenancy & Visibility Rules

- **Tenant Scoping**: `organizationId` is **always** read exclusively from `req.user.organizationId` (from the verified JWT), never from request bodies or route parameters.
- **Cross-Tenant Isolation**: Requesting, updating, or deleting a record belonging to another organization returns **`404 NOT_FOUND`** (never `403`), preventing cross-tenant existence leakage.
- **Role Visibility**: On appointment and queue endpoints, `DOCTOR` and `PATIENT` users are further scoped to their own records; accessing another doctor's or patient's appointment returns `404 NOT_FOUND`.

### Database-Level Double-Booking Guards

In addition to application-level availability checks (`computeAvailableSlots`), PostgreSQL enforces two raw-SQL `EXCLUDE USING gist` constraints (via `btree_gist`) on `"Appointment"` over `tsrange("scheduledAt", "endsAt") WITH &&` for active statuses (`status NOT IN ('CANCELLED', 'NO_SHOW')`):

1. `Appointment_no_overlapping_active_per_doctor` (`"doctorId" WITH =`): Prevents two concurrent bookings for the same doctor from overlapping -> mapped from SQLSTATE `23P01` to **`409 SLOT_TAKEN`**.
2. `Appointment_no_overlapping_active_per_patient` (`"patientId" WITH =`): Prevents a patient from holding overlapping active appointments across doctors -> mapped from SQLSTATE `23P01` to **`409 PATIENT_DOUBLE_BOOKED`**.

Touching boundaries (e.g. `10:00–10:30` and `10:30–11:00`) and overlaps with `CANCELLED` or `NO_SHOW` appointments are permitted.

---

## 1. Auth (`/api/auth`)

### `POST /api/auth/register`

Public endpoint for patient self-registration (`role` is hardcoded to `PATIENT`).

- **Allowed roles**: Public (unauthenticated)
- **Body** (`.strict()`):
  - `organizationId` (`string`, optional, min 1) — provide **either** `organizationId` **or** `organizationSlug`, never both or neither
  - `organizationSlug` (`string`, optional, min 1) — matched case-insensitively (lowercased)
  - `email` (`string`, required, valid email)
  - `password` (`string`, required, `8–72` chars)
  - `name` (`string`, required, min 1)
- **Success (`201 Created`)**:
  ```json
  {
    "message": "User registered successfully",
    "user": {
      "id": "...",
      "organizationId": "...",
      "email": "...",
      "name": "...",
      "role": "PATIENT",
      "createdAt": "...",
      "updatedAt": "..."
    }
  }
  ```
- **Errors**: `400 VALIDATION_ERROR`, `404 ORGANIZATION_NOT_FOUND`, `409 EMAIL_EXISTS`

### `POST /api/auth/login`

Authenticates a user within an organization and issues tokens.

- **Allowed roles**: Public (unauthenticated)
- **Body** (`.strict()`):
  - `organizationId` (`string`, optional, min 1) — provide **exactly one** of `organizationId` or `organizationSlug`
  - `organizationSlug` (`string`, optional, min 1) — lowercased before lookup
  - `email` (`string`, required, valid email)
  - `password` (`string`, required, min 1)
- **Success (`200 OK`)**: `{ "accessToken": "...", "refreshToken": "..." }`
- **Errors**: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (unknown slug returns the same `401 INVALID_CREDENTIALS` as wrong password)

### `POST /api/auth/refresh`

Rotates a valid refresh token for a new access + refresh token pair.

- **Allowed roles**: Public (unauthenticated)
- **Body**: `{ "refreshToken": "string (required, min 1)" }`
- **Success (`200 OK`)**: `{ "accessToken": "...", "refreshToken": "..." }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`

### `POST /api/auth/logout`

Revokes the given refresh token.

- **Allowed roles**: Public (unauthenticated)
- **Body**: `{ "refreshToken": "string (required, min 1)" }`
- **Success (`204 No Content`)**: Empty body
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`

### `GET /api/auth/me`

Returns the authenticated caller's JWT payload.

- **Allowed roles**: Any authenticated role (`SUPER_ADMIN`, `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`, `PATIENT`)
- **Success (`200 OK`)**: `{ "userId": "...", "organizationId": "...", "role": "..." }`
- **Errors**: `401 UNAUTHORIZED`

### `GET /api/auth/admin-only`

Temporary RBAC verification route.

- **Allowed roles**: `SUPER_ADMIN`, `ORG_ADMIN`
- **Success (`200 OK`)**: `{ "message": "You have admin access" }`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`

---

## 2. Organizations (`/api/organizations`)

### `POST /api/organizations/onboard`

Public tenant onboarding: creates a new `Organization` and its initial `ORG_ADMIN` user in a single transaction.

- **Allowed roles**: Public (unauthenticated)
- **Body** (`.strict()`):
  - `organizationName` (`string`, required, min 1)
  - `slug` (`string`, required, `3–40` chars, regex `/^[a-z0-9-]+$/`)
  - `timezone` (`string`, optional, valid IANA timezone via `Intl.DateTimeFormat`, defaults to `"Asia/Dhaka"`)
  - `adminName` (`string`, required, min 1)
  - `adminEmail` (`string`, required, valid email)
  - `adminPassword` (`string`, required, `8–72` chars)
- **Success (`201 Created`)**:
  ```json
  {
    "organization": { "id": "...", "name": "...", "slug": "...", "timezone": "Asia/Dhaka" },
    "admin": { "id": "...", "email": "...", "name": "...", "role": "ORG_ADMIN" }
  }
  ```
- **Errors**: `400 VALIDATION_ERROR`, `409 SLUG_EXISTS`

---

## 3. Departments (`/api/departments`)

All endpoints require authentication (`401 UNAUTHORIZED`).

### `POST /api/departments`

Creates a department in the caller's organization and logs `DEPARTMENT_CREATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`): `{ "name": "string (required, trimmed, 1–100 chars)" }`
- **Success (`201 Created`)**: `{ "id", "organizationId", "name", "createdAt" }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 DEPARTMENT_EXISTS`

### `GET /api/departments`

Lists departments in the caller's organization.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Query**: `?page=`, `?limit=`, `?search=` (case-insensitive substring match on `name`)
- **Success (`200 OK`)**: `{ "data": [...], "meta": { "page", "limit", "total" } }`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`

### `GET /api/departments/:id`

Fetches a single department in the caller's organization.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Success (`200 OK`)**: `{ "id", "organizationId", "name", "createdAt" }`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `PATCH /api/departments/:id`

Renames a department and logs `DEPARTMENT_UPDATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`): `{ "name": "string (required, trimmed, 1–100 chars)" }`
- **Success (`200 OK`)**: `{ "id", "organizationId", "name", "createdAt" }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 DEPARTMENT_EXISTS`

### `DELETE /api/departments/:id`

Deletes a department if no doctors reference it and logs `DEPARTMENT_DELETED`.

- **Allowed roles**: `ORG_ADMIN`
- **Success (`204 No Content`)**: Empty body
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 DEPARTMENT_IN_USE`

---

## 4. Doctors (`/api/doctors`)

All endpoints require authentication (`401 UNAUTHORIZED`).

### `POST /api/doctors`

Creates a `User` (`role: DOCTOR`) and `Doctor` profile in one transaction, logging `DOCTOR_CREATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`):
  - `name` (`string`, required, min 1)
  - `email` (`string`, required, valid email)
  - `password` (`string`, required, `8–72` chars)
  - `specialization` (`string`, required, min 1)
  - `departmentId` (`string`, required, min 1, must belong to caller's org)
- **Success (`201 Created`)**: Doctor object including `user: { id, name, email, role }` and `department: { id, name }` (never `passwordHash`)
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 DEPARTMENT_NOT_FOUND`, `409 EMAIL_EXISTS`

### `GET /api/doctors`

Lists doctors in the caller's organization.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Query**: `?page=`, `?limit=`, `?departmentId=`, `?search=` (case-insensitive on `user.name` or `specialization`)
- **Success (`200 OK`)**: `{ "data": [...], "meta": { "page", "limit", "total" } }`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`

### `GET /api/doctors/:id`

Fetches a doctor in the caller's organization.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Success (`200 OK`)**: Doctor object including `user` (without `passwordHash`) and `department`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `PATCH /api/doctors/:id`

Updates doctor `name`, `specialization`, and/or `departmentId` in one transaction and logs `DOCTOR_UPDATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`, at least one field required):
  - `name` (`string`, optional, min 1)
  - `specialization` (`string`, optional, min 1)
  - `departmentId` (`string`, optional, min 1, must belong to caller's org)
- **Success (`200 OK`)**: Updated doctor object including `user` and `department`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `404 DEPARTMENT_NOT_FOUND`

### `DELETE /api/doctors/:id`

Deletes the doctor, their `RefreshToken` rows, and their `User` account in one transaction (if no appointments reference the doctor), logging `DOCTOR_DELETED`.

- **Allowed roles**: `ORG_ADMIN`
- **Success (`204 No Content`)**: Empty body
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 DOCTOR_HAS_APPOINTMENTS`

---

## 5. Schedules (`/api/doctors/:doctorId/...`)

All endpoints require authentication (`401 UNAUTHORIZED`) and verify `:doctorId` belongs to the caller's organization (`404 NOT_FOUND` otherwise).

### `PUT /api/doctors/:doctorId/working-hours`

Replaces the doctor's entire weekly schedule in one transaction and logs `DOCTOR_WORKING_HOURS_UPDATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`):
  - `hours` (`array`, required; empty array `[]` clears the schedule) of `.strict()` objects:
    - `dayOfWeek` (`integer`, `0–6`, where `0 = Sunday`)
    - `startMinute` (`integer`, `0–1439`)
    - `endMinute` (`integer`, `1–1440`, `startMinute < endMinute`)
  - Constraints: no overlapping blocks on the same `dayOfWeek`, max `4` blocks per `dayOfWeek`
- **Success (`200 OK`)**: `{ "hours": [...] }` ordered by `dayOfWeek`, `startMinute`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `GET /api/doctors/:doctorId/working-hours`

Returns the doctor's weekly working-hours blocks.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`, `PATIENT`
- **Success (`200 OK`)**: `{ "hours": [...] }`
- **Errors**: `401 UNAUTHORIZED`, `404 NOT_FOUND`

### `POST /api/doctors/:doctorId/time-off`

Creates a time-off block for the doctor and logs `DOCTOR_TIME_OFF_CREATED`.

- **Allowed roles**: `ORG_ADMIN`
- **Body** (`.strict()`):
  - `startsAt` (`string`, required, ISO date/datetime)
  - `endsAt` (`string`, required, ISO date/datetime, strictly after `startsAt`)
  - `reason` (`string`, optional, `1–500` chars)
- **Success (`201 Created`)**: `{ "id", "organizationId", "doctorId", "startsAt", "endsAt", "reason", "createdAt" }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `GET /api/doctors/:doctorId/time-off`

Lists time-off blocks for the doctor.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Query**: `?page=`, `?limit=`, `?from=` (ISO), `?to=` (ISO, `to >= from`)
- **Success (`200 OK`)**: `{ "data": [...], "meta": { "page", "limit", "total" } }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `DELETE /api/doctors/:doctorId/time-off/:timeOffId`

Deletes a time-off block (scoped to both `doctorId` and caller's org) and logs `DOCTOR_TIME_OFF_DELETED`.

- **Allowed roles**: `ORG_ADMIN`
- **Success (`204 No Content`)**: Empty body
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `GET /api/doctors/:doctorId/availability`

Computes available UTC slot start instants for a calendar date in the organization's timezone.

- **Allowed roles**: All authenticated roles (`SUPER_ADMIN`, `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`, `PATIENT`)
- **Query**:
  - `date` (`string`, required, valid `YYYY-MM-DD`, not in the past in org timezone, at most `90` days ahead)
  - `durationMinutes` (`integer`, optional, default `30`, multiple of `5` in `5–240`)
  - `slotMinutes` (`integer`, optional, default `15`, multiple of `5` in `5–60`)
- **Success (`200 OK`)**: `{ "date": "YYYY-MM-DD", "timezone": "...", "durationMinutes": 30, "slots": ["2026-12-20T03:00:00.000Z", ...] }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`

---

## 6. Patients (`/api/patients`)

All endpoints require authentication (`401 UNAUTHORIZED`).

### `POST /api/patients`

Creates a walk-in patient record (`userId: null`) and logs `PATIENT_CREATED`.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`
- **Body** (`.strict()`):
  - `fullName` (`string`, required, min 1)
  - `dateOfBirth` (`string`/ISO date, required, not in the future)
  - `phone` (`string`, required, min 1)
  - `bloodGroup` (`string`, optional, min 1)
- **Success (`201 Created`)**: Patient object including `user: null`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`

### `GET /api/patients`

Lists patients in the caller's organization.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Query**: `?page=`, `?limit=`, `?search=` (case-insensitive on `fullName` or `phone`)
- **Success (`200 OK`)**: `{ "data": [...], "meta": { "page", "limit", "total" } }`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`

### `POST /api/patients/me`

Allows a logged-in `PATIENT` user to create their own `Patient` profile linked to `req.user.userId`, logging `PATIENT_PROFILE_CREATED`.

- **Allowed roles**: `PATIENT`
- **Body** (`.strict()`): `{ "fullName", "dateOfBirth" (not in future), "phone", "bloodGroup?" }`
- **Success (`201 Created`)**: Patient object including `user`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 PATIENT_PROFILE_EXISTS`

### `GET /api/patients/me`

Returns the `Patient` profile linked to the caller's `userId`.

- **Allowed roles**: `PATIENT`
- **Success (`200 OK`)**: Patient object including `user`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `GET /api/patients/:id`

Fetches a patient record in the caller's organization and logs `VIEW`.

- **Allowed roles**: `ORG_ADMIN`, `DOCTOR`, `RECEPTIONIST`, `STAFF`
- **Success (`200 OK`)**: Patient object including `user`
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `PATCH /api/patients/:id`

Updates a patient record and logs `PATIENT_UPDATED`.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`
- **Body** (`.strict()`, at least one field required): `{ "fullName?", "dateOfBirth?" (not in future), "phone?", "bloodGroup?" }`
- **Success (`200 OK`)**: Updated patient object
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `DELETE /api/patients/:id`

Deletes a patient record if no appointments reference them and logs `PATIENT_DELETED`.

- **Allowed roles**: `ORG_ADMIN`
- **Success (`204 No Content`)**: Empty body
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 PATIENT_HAS_APPOINTMENTS`

---

## 7. Appointments (`/api/appointments`)

All endpoints require authentication (`401 UNAUTHORIZED`).

### `POST /api/appointments`

Books an appointment (`status: SCHEDULED`, `endsAt = scheduledAt + durationMinutes`) after verifying availability and logs `APPOINTMENT_CREATED`.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`, `PATIENT`
- **Body** (`.strict()`):
  - `doctorId` (`string`, required, must belong to caller's org)
  - `patientId` (`string`, required for `ORG_ADMIN`/`RECEPTIONIST`; **forbidden** (`400`) for `PATIENT`, who uses their own profile)
  - `scheduledAt` (`string`, required, ISO-8601 datetime with timezone, e.g. `Z` or `+06:00`)
  - `durationMinutes` (`integer`, optional, default `30`, multiple of `5` in `5–240`)
  - `reason` (`string`, optional, `1–500` chars)
- **Success (`201 Created`)**: Appointment object including `doctor: { id, specialization, user: { id, name } }` and `patient: { id, fullName }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 PATIENT_PROFILE_REQUIRED`, `409 SLOT_NOT_AVAILABLE`, `409 SLOT_TAKEN`, `409 PATIENT_DOUBLE_BOOKED`

### `GET /api/appointments`

Lists appointments visible to the caller, ordered by `scheduledAt` ascending.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`, `STAFF` (org-wide), `DOCTOR` (own appointments only), `PATIENT` (own appointments only)
- **Query**: `?page=`, `?limit=`, `?doctorId=`, `?patientId=`, `?status=` (`SCHEDULED | CHECKED_IN | IN_PROGRESS | COMPLETED | CANCELLED | NO_SHOW`), `?from=` (ISO), `?to=` (ISO, `to >= from`)
- **Success (`200 OK`)**: `{ "data": [...], "meta": { "page", "limit", "total" } }`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`

### `GET /api/appointments/:id`

Fetches a single visible appointment and logs `VIEW`.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`, `STAFF`, `DOCTOR` (own), `PATIENT` (own)
- **Success (`200 OK`)**: Appointment object including `doctor` and `patient` names
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `POST /api/appointments/:id/reschedule`

Moves a `SCHEDULED` appointment to a new available slot (excluding itself from the blocking set) and logs `APPOINTMENT_RESCHEDULED`.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`, `PATIENT` (own)
- **Body** (`.strict()`): `{ "scheduledAt": "ISO datetime with TZ", "durationMinutes?" }`
- **Success (`200 OK`)**: Updated appointment object
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 INVALID_STATUS`, `409 SLOT_NOT_AVAILABLE`, `409 SLOT_TAKEN`, `409 PATIENT_DOUBLE_BOOKED`

### Status Transitions

Each transition executes an atomic conditional `updateMany` guarded by the expected current status (`409 INVALID_STATUS_TRANSITION` on illegal transition or concurrent modification) and writes an audit log entry.

Allowed transitions: `SCHEDULED -> CHECKED_IN | CANCELLED | NO_SHOW`; `CHECKED_IN -> IN_PROGRESS | CANCELLED`; `IN_PROGRESS -> COMPLETED`. `COMPLETED`, `CANCELLED`, and `NO_SHOW` are terminal.

| Method & Path                         | Allowed Roles                                | Rules & Timestamp                                                   | Audit Action             | Errors                                                                |
| ------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------- |
| `POST /api/appointments/:id/check-in` | `ORG_ADMIN`, `RECEPTIONIST`, `STAFF`         | Must be today in org timezone (`409 NOT_TODAY`); sets `checkedInAt` | `APPOINTMENT_CHECKED_IN` | `401`, `403`, `404`, `409 INVALID_STATUS_TRANSITION`, `409 NOT_TODAY` |
| `POST /api/appointments/:id/start`    | `DOCTOR` (own), `ORG_ADMIN`                  | Sets `startedAt`                                                    | `APPOINTMENT_STARTED`    | `401`, `403`, `404`, `409 INVALID_STATUS_TRANSITION`                  |
| `POST /api/appointments/:id/complete` | `DOCTOR` (own), `ORG_ADMIN`                  | Sets `completedAt`                                                  | `APPOINTMENT_COMPLETED`  | `401`, `403`, `404`, `409 INVALID_STATUS_TRANSITION`                  |
| `POST /api/appointments/:id/no-show`  | `ORG_ADMIN`, `RECEPTIONIST`                  | Only after `scheduledAt` has passed (`409 TOO_EARLY`)               | `APPOINTMENT_NO_SHOW`    | `401`, `403`, `404`, `409 INVALID_STATUS_TRANSITION`, `409 TOO_EARLY` |
| `POST /api/appointments/:id/cancel`   | `ORG_ADMIN`, `RECEPTIONIST`, `PATIENT` (own) | Frees slot for rebooking                                            | `APPOINTMENT_CANCELLED`  | `401`, `403`, `404`, `409 INVALID_STATUS_TRANSITION`                  |

---

## 8. Queue (`/api/queue`)

All endpoints require authentication (`401 UNAUTHORIZED`). "Today" is computed as the current calendar day in the organization's `timezone`.

### `GET /api/queue/today`

Returns today's status counts and active waiting/in-progress queue ordered by `checkedInAt` ascending.

- **Allowed roles**: `ORG_ADMIN`, `RECEPTIONIST`, `STAFF` (org-wide, optional `?doctorId=`), `DOCTOR` (own appointments only)
- **Query**: `?doctorId=` (optional; ignored for `DOCTOR` role)
- **Success (`200 OK`)**:
  ```json
  {
    "date": "YYYY-MM-DD",
    "timezone": "Asia/Dhaka",
    "counts": {
      "scheduled": 0,
      "checkedIn": 0,
      "inProgress": 0,
      "completed": 0,
      "noShow": 0,
      "cancelled": 0
    },
    "queue": [
      {
        "id": "...",
        "position": 1,
        "patientName": "...",
        "doctorName": "...",
        "scheduledAt": "...",
        "checkedInAt": "...",
        "status": "CHECKED_IN",
        "waitingMinutes": 12
      }
    ]
  }
  ```
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

### `GET /api/queue/next`

Returns the calling doctor's earliest `CHECKED_IN` appointment for today.

- **Allowed roles**: `DOCTOR`
- **Success (`200 OK`)**: Queue item object (`position: 1`, `id`, `patientName`, `doctorName`, `scheduledAt`, `checkedInAt`, `status`, `waitingMinutes`)
- **Errors**: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND` (when nobody is waiting)
