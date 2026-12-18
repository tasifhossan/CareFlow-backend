import { DateTime } from 'luxon';

export interface WorkingHoursInterval {
  dayOfWeek?: number;
  startMinute: number;
  endMinute: number;
}

export interface TimeOffInterval {
  startsAt: Date | string;
  endsAt: Date | string;
}

export interface AppointmentInterval {
  scheduledAt: Date | string;
  endsAt: Date | string;
  status: string;
}

export interface ComputeAvailableSlotsParams {
  date: string; // 'YYYY-MM-DD'
  timezone: string; // IANA timezone name (e.g. 'Asia/Dhaka')
  workingHours: WorkingHoursInterval[];
  timeOff: TimeOffInterval[];
  appointments: AppointmentInterval[];
  slotMinutes: number;
  durationMinutes: number;
  now: Date | string;
}

const NON_BLOCKING_APPOINTMENT_STATUSES = new Set(['CANCELLED', 'NO_SHOW']);

const toUtcMillis = (value: Date | string): number => {
  if (value instanceof Date) {
    return value.getTime();
  }
  const dt = DateTime.fromISO(value, { zone: 'utc' });
  return dt.isValid ? dt.toMillis() : Date.parse(value);
};

const minuteOfDayToUtcMillis = (dayStartLocal: DateTime, minuteOfDay: number): number => {
  if (minuteOfDay === 1440) {
    return dayStartLocal.plus({ days: 1 }).toUTC().toMillis();
  }
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  return dayStartLocal.set({ hour, minute, second: 0, millisecond: 0 }).toUTC().toMillis();
};

const intervalsOverlap = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean => {
  // Half-open [start, end) overlap check: touching edges (aEnd === bStart or aStart === bEnd) do NOT overlap
  return aStart < bEnd && aEnd > bStart;
};

/**
 * Pure availability engine (no Prisma / database access).
 * Computes available appointment slot start times as UTC ISO-8601 strings
 * for a given local calendar date in the organization's IANA timezone.
 */
export const computeAvailableSlots = (params: ComputeAvailableSlotsParams): string[] => {
  const { date, timezone, workingHours, timeOff, appointments, slotMinutes, durationMinutes, now } =
    params;

  if (slotMinutes <= 0 || durationMinutes <= 0 || workingHours.length === 0) {
    return [];
  }

  const dayStartLocal = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).startOf('day');
  if (!dayStartLocal.isValid) {
    return [];
  }

  // Luxon weekday: 1 = Monday .. 7 = Sunday; DoctorWorkingHours.dayOfWeek: 0 = Sunday .. 6 = Saturday
  const targetDayOfWeek = dayStartLocal.weekday % 7;

  const relevantBlocks = workingHours
    .filter((block) => block.dayOfWeek === undefined || block.dayOfWeek === targetDayOfWeek)
    .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);

  if (relevantBlocks.length === 0) {
    return [];
  }

  const nowMs = toUtcMillis(now);
  const slotStepMs = slotMinutes * 60_000;
  const durationMs = durationMinutes * 60_000;

  // Pre-compute blocking UTC millisecond ranges from time off and active appointments
  const blockingRanges: Array<{ start: number; end: number }> = [];

  for (const off of timeOff) {
    const start = toUtcMillis(off.startsAt);
    const end = toUtcMillis(off.endsAt);
    if (!isNaN(start) && !isNaN(end) && end > start) {
      blockingRanges.push({ start, end });
    }
  }

  for (const appt of appointments) {
    if (NON_BLOCKING_APPOINTMENT_STATUSES.has(appt.status)) {
      continue;
    }
    const start = toUtcMillis(appt.scheduledAt);
    const end = toUtcMillis(appt.endsAt);
    if (!isNaN(start) && !isNaN(end) && end > start) {
      blockingRanges.push({ start, end });
    }
  }

  const slots: string[] = [];

  for (const block of relevantBlocks) {
    if (block.startMinute < 0 || block.endMinute > 1440 || block.startMinute >= block.endMinute) {
      continue;
    }

    // Align first slot to a slotMinutes boundary inside the block
    const alignedStartMinute = Math.ceil(block.startMinute / slotMinutes) * slotMinutes;
    if (alignedStartMinute >= block.endMinute) {
      continue;
    }

    const blockStartMs = minuteOfDayToUtcMillis(dayStartLocal, alignedStartMinute);
    const blockEndMs = minuteOfDayToUtcMillis(dayStartLocal, block.endMinute);

    for (
      let slotStart = blockStartMs;
      slotStart + durationMs <= blockEndMs;
      slotStart += slotStepMs
    ) {
      if (slotStart < nowMs) {
        continue;
      }

      const slotEnd = slotStart + durationMs;

      const isBlocked = blockingRanges.some((range) =>
        intervalsOverlap(slotStart, slotEnd, range.start, range.end)
      );

      if (!isBlocked) {
        slots.push(new Date(slotStart).toISOString());
      }
    }
  }

  return slots;
};
