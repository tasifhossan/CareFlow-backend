import { AppointmentStatus, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import { prisma } from '../lib/prisma';
import { logAudit } from '../lib/audit';
import { computeAvailableSlots } from '../lib/availability';
import { AppError } from '../middleware/errorHandler';

const DEFAULT_SLOT_MINUTES = 15;

export interface CreateAppointmentParams {
  organizationId: string;
  userId: string;
  role: Role;
  doctorId: string;
  patientId?: string;
  scheduledAt: Date;
  durationMinutes: number;
  reason?: string;
  now?: Date;
}

const mapExclusionConstraintError = (error: unknown): AppError | null => {
  if (!(error instanceof Error)) {
    return null;
  }

  const meta = (error as { meta?: { code?: unknown; message?: unknown } }).meta;
  const combinedMessage = [
    error.message,
    typeof meta?.message === 'string' ? meta.message : '',
  ].join(' ');

  const isExclusionViolation =
    meta?.code === '23P01' ||
    combinedMessage.includes('23P01') ||
    combinedMessage.includes('Appointment_no_overlapping_active_per_doctor') ||
    combinedMessage.includes('Appointment_no_overlapping_active_per_patient');

  if (!isExclusionViolation) {
    return null;
  }

  if (combinedMessage.includes('Appointment_no_overlapping_active_per_patient')) {
    return new AppError(
      'Patient already has an overlapping active appointment',
      409,
      'PATIENT_DOUBLE_BOOKED'
    );
  }

  if (combinedMessage.includes('Appointment_no_overlapping_active_per_doctor')) {
    return new AppError('This appointment slot is already taken', 409, 'SLOT_TAKEN');
  }

  return new AppError('This appointment slot is already taken', 409, 'SLOT_TAKEN');
};

export const createAppointment = async (params: CreateAppointmentParams) => {
  // 1. Resolve patientId according to caller role
  let resolvedPatientId: string;

  if (params.role === Role.PATIENT) {
    if (params.patientId !== undefined) {
      throw new AppError('PATIENT role must not specify patientId', 400, 'VALIDATION_ERROR');
    }

    const ownProfile = await prisma.patient.findFirst({
      where: {
        userId: params.userId,
        organizationId: params.organizationId,
      },
      select: { id: true },
    });

    if (!ownProfile) {
      throw new AppError(
        'Patient profile is required before booking an appointment',
        409,
        'PATIENT_PROFILE_REQUIRED'
      );
    }

    resolvedPatientId = ownProfile.id;
  } else {
    if (!params.patientId) {
      throw new AppError('patientId is required', 400, 'VALIDATION_ERROR');
    }

    const patient = await prisma.patient.findFirst({
      where: {
        id: params.patientId,
        organizationId: params.organizationId,
      },
      select: { id: true },
    });

    if (!patient) {
      throw new AppError('Patient not found', 404, 'NOT_FOUND');
    }

    resolvedPatientId = patient.id;
  }

  // 2. Verify doctor belongs to caller's org and fetch org timezone
  const doctor = await prisma.doctor.findFirst({
    where: {
      id: params.doctorId,
      organizationId: params.organizationId,
    },
    select: {
      id: true,
      organization: {
        select: {
          timezone: true,
        },
      },
    },
  });

  if (!doctor) {
    throw new AppError('Doctor not found', 404, 'NOT_FOUND');
  }

  // 3. Check availability using the pure availability engine
  const timezone = doctor.organization.timezone;
  const nowDate = params.now ?? new Date();
  const scheduledLocal = DateTime.fromJSDate(params.scheduledAt, { zone: timezone });
  const localDate = scheduledLocal.toFormat('yyyy-MM-dd');
  const dayStartLocal = scheduledLocal.startOf('day');
  const dayOfWeek = dayStartLocal.weekday % 7;
  const dayStartUtc = dayStartLocal.toUTC().toJSDate();
  const dayEndUtc = dayStartLocal.plus({ days: 1 }).toUTC().toJSDate();

  const [workingHours, timeOff, existingAppointments] = await Promise.all([
    prisma.doctorWorkingHours.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: doctor.id,
        dayOfWeek,
      },
      orderBy: { startMinute: 'asc' },
    }),
    prisma.doctorTimeOff.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: doctor.id,
        startsAt: { lt: dayEndUtc },
        endsAt: { gt: dayStartUtc },
      },
    }),
    prisma.appointment.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: doctor.id,
        status: {
          notIn: [AppointmentStatus.CANCELLED, AppointmentStatus.NO_SHOW],
        },
        scheduledAt: { lt: dayEndUtc },
        endsAt: { gt: dayStartUtc },
      },
      select: {
        scheduledAt: true,
        endsAt: true,
        status: true,
      },
    }),
  ]);

  const availableSlots = computeAvailableSlots({
    date: localDate,
    timezone,
    workingHours,
    timeOff,
    appointments: existingAppointments,
    slotMinutes: DEFAULT_SLOT_MINUTES,
    durationMinutes: params.durationMinutes,
    now: nowDate,
  });

  if (!availableSlots.includes(params.scheduledAt.toISOString())) {
    throw new AppError('Requested appointment slot is not available', 409, 'SLOT_NOT_AVAILABLE');
  }

  // 4. Insert appointment; PostgreSQL exclusion constraints guard concurrent races
  const endsAt = new Date(params.scheduledAt.getTime() + params.durationMinutes * 60_000);

  let appointment;
  try {
    appointment = await prisma.appointment.create({
      data: {
        organizationId: params.organizationId,
        doctorId: doctor.id,
        patientId: resolvedPatientId,
        scheduledAt: params.scheduledAt,
        endsAt,
        durationMinutes: params.durationMinutes,
        status: AppointmentStatus.SCHEDULED,
        reason: params.reason ?? null,
      },
      include: {
        doctor: {
          select: {
            id: true,
            specialization: true,
            user: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        patient: {
          select: {
            id: true,
            fullName: true,
          },
        },
      },
    });
  } catch (error) {
    const mapped = mapExclusionConstraintError(error);
    if (mapped) {
      throw mapped;
    }
    throw error;
  }

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'APPOINTMENT_CREATED',
    resourceType: 'Appointment',
    resourceId: appointment.id,
    metadata: {
      doctorId: appointment.doctorId,
      patientId: appointment.patientId,
      scheduledAt: appointment.scheduledAt.toISOString(),
      endsAt: appointment.endsAt.toISOString(),
      durationMinutes: appointment.durationMinutes,
    },
  });

  return appointment;
};
