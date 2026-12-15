-- Patient double-booking guard (raw SQL only, requires btree_gist)
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Appointment"
ADD CONSTRAINT "Appointment_no_overlapping_active_per_patient"
EXCLUDE USING gist (
    "patientId" WITH =,
    tsrange("scheduledAt", "endsAt") WITH &&
)
WHERE ("status" NOT IN ('CANCELLED', 'NO_SHOW'));
