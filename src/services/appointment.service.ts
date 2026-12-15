import { AppointmentStatus, Prisma, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import { prisma } from '../lib/prisma';
import { logAudit } from '../lib/audit';
import { computeAvailableSlots } from '../lib/availability';
import { buildPaginatedResponse, PaginatedResponse } from '../lib/pagination';
import { AppError } from '../middleware/errorHandler';

const DEFAULT_SLOT_MINUTES = 15;

const appointmentInclude = {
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
};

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

export interface GetAppointmentsParams {
  organizationId: string;
  userId: string;
  role: Role;
  doctorId?: string;
  patientId?: string;
  status?: AppointmentStatus;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
  skip: number;
}

export interface GetAppointmentByIdParams {
  organizationId: string;
  userId: string;
  role: Role;
  id: string;
}

export interface RescheduleAppointmentParams {
  organizationId: string;
  userId: string;
  role: Role;
  id: string;
  scheduledAt: Date;
  durationMinutes?: number;
  now?: Date;
}

const buildVisibilityWhere = (
  organizationId: string,
  userId: string,
  role: Role
): Prisma.AppointmentWhereInput => {
  if (role === Role.DOCTOR) {
    return {
      organizationId,
      doctor: { userId },
    };
  }
  if (role === Role.PATIENT) {
    return {
      organizationId,
      patient: { userId },
    };
  }
  return { organizationId };
};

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

const assertSlotAvailable = async (params: {
  organizationId: string;
  doctorId: string;
  timezone: string;
  scheduledAt: Date;
  durationMinutes: number;
  excludeAppointmentId?: string;
  now?: Date;
}) => {
  const nowDate = params.now ?? new Date();
  const scheduledLocal = DateTime.fromJSDate(params.scheduledAt, { zone: params.timezone });
  const localDate = scheduledLocal.toFormat('yyyy-MM-dd');
  const dayStartLocal = scheduledLocal.startOf('day');
  const dayOfWeek = dayStartLocal.weekday % 7;
  const dayStartUtc = dayStartLocal.toUTC().toJSDate();
  const dayEndUtc = dayStartLocal.plus({ days: 1 }).toUTC().toJSDate();

  const [workingHours, timeOff, existingAppointments] = await Promise.all([
    prisma.doctorWorkingHours.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: params.doctorId,
        dayOfWeek,
      },
      orderBy: { startMinute: 'asc' },
    }),
    prisma.doctorTimeOff.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: params.doctorId,
        startsAt: { lt: dayEndUtc },
        endsAt: { gt: dayStartUtc },
      },
    }),
    prisma.appointment.findMany({
      where: {
        organizationId: params.organizationId,
        doctorId: params.doctorId,
        ...(params.excludeAppointmentId ? { id: { not: params.excludeAppointmentId } } : {}),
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
    timezone: params.timezone,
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
  await assertSlotAvailable({
    organizationId: params.organizationId,
    doctorId: doctor.id,
    timezone: doctor.organization.timezone,
    scheduledAt: params.scheduledAt,
    durationMinutes: params.durationMinutes,
    now: params.now,
  });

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
      include: appointmentInclude,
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

export const getAppointments = async (
  params: GetAppointmentsParams
): Promise<PaginatedResponse<unknown>> => {
  const scheduledAtFilter: Prisma.DateTimeFilter = {
    ...(params.from ? { gte: params.from } : {}),
    ...(params.to ? { lte: params.to } : {}),
  };

  const where: Prisma.AppointmentWhereInput = {
    ...buildVisibilityWhere(params.organizationId, params.userId, params.role),
    ...(params.doctorId ? { doctorId: params.doctorId } : {}),
    ...(params.patientId ? { patientId: params.patientId } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(params.from || params.to ? { scheduledAt: scheduledAtFilter } : {}),
  };

  const [total, appointments] = await Promise.all([
    prisma.appointment.count({ where }),
    prisma.appointment.findMany({
      where,
      skip: params.skip,
      take: params.limit,
      orderBy: { scheduledAt: 'asc' },
      include: appointmentInclude,
    }),
  ]);

  return buildPaginatedResponse(appointments, total, params.page, params.limit);
};

export const getAppointmentById = async (params: GetAppointmentByIdParams) => {
  const appointment = await prisma.appointment.findFirst({
    where: {
      id: params.id,
      ...buildVisibilityWhere(params.organizationId, params.userId, params.role),
    },
    include: appointmentInclude,
  });

  if (!appointment) {
    throw new AppError('Appointment not found', 404, 'NOT_FOUND');
  }

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'VIEW',
    resourceType: 'Appointment',
    resourceId: appointment.id,
    metadata: {
      doctorId: appointment.doctorId,
      patientId: appointment.patientId,
    },
  });

  return appointment;
};

export const rescheduleAppointment = async (params: RescheduleAppointmentParams) => {
  const existing = await prisma.appointment.findFirst({
    where: {
      id: params.id,
      ...buildVisibilityWhere(params.organizationId, params.userId, params.role),
    },
    include: {
      organization: {
        select: {
          timezone: true,
        },
      },
    },
  });

  if (!existing) {
    throw new AppError('Appointment not found', 404, 'NOT_FOUND');
  }

  if (existing.status !== AppointmentStatus.SCHEDULED) {
    throw new AppError('Only SCHEDULED appointments can be rescheduled', 409, 'INVALID_STATUS');
  }

  const nextDurationMinutes = params.durationMinutes ?? existing.durationMinutes;

  // Validate new start against availability engine, EXCLUDING the appointment being moved
  await assertSlotAvailable({
    organizationId: params.organizationId,
    doctorId: existing.doctorId,
    timezone: existing.organization.timezone,
    scheduledAt: params.scheduledAt,
    durationMinutes: nextDurationMinutes,
    excludeAppointmentId: existing.id,
    now: params.now,
  });

  const nextEndsAt = new Date(params.scheduledAt.getTime() + nextDurationMinutes * 60_000);

  let updated;
  try {
    updated = await prisma.appointment.update({
      where: { id: existing.id },
      data: {
        scheduledAt: params.scheduledAt,
        endsAt: nextEndsAt,
        durationMinutes: nextDurationMinutes,
      },
      include: appointmentInclude,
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
    action: 'APPOINTMENT_RESCHEDULED',
    resourceType: 'Appointment',
    resourceId: updated.id,
    metadata: {
      previousScheduledAt: existing.scheduledAt.toISOString(),
      previousEndsAt: existing.endsAt.toISOString(),
      scheduledAt: updated.scheduledAt.toISOString(),
      endsAt: updated.endsAt.toISOString(),
      durationMinutes: updated.durationMinutes,
    },
  });

  return updated;
};
