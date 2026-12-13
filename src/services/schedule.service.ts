import { AppointmentStatus, Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { prisma } from '../lib/prisma';
import { logAudit } from '../lib/audit';
import { computeAvailableSlots } from '../lib/availability';
import { buildPaginatedResponse, PaginatedResponse } from '../lib/pagination';
import { AppError } from '../middleware/errorHandler';

export interface WorkingHoursBlock {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
}

export interface ReplaceWorkingHoursParams {
  organizationId: string;
  userId: string;
  doctorId: string;
  hours: WorkingHoursBlock[];
}

export interface GetWorkingHoursParams {
  organizationId: string;
  doctorId: string;
}

export interface CreateTimeOffParams {
  organizationId: string;
  userId: string;
  doctorId: string;
  startsAt: Date;
  endsAt: Date;
  reason?: string;
}

export interface GetTimeOffsParams {
  organizationId: string;
  doctorId: string;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
  skip: number;
}

export interface DeleteTimeOffParams {
  organizationId: string;
  userId: string;
  doctorId: string;
  timeOffId: string;
}

export interface GetDoctorAvailabilityParams {
  organizationId: string;
  doctorId: string;
  date: string;
  durationMinutes: number;
  slotMinutes: number;
  now?: Date;
}

const ensureDoctorInOrg = async (doctorId: string, organizationId: string) => {
  const doctor = await prisma.doctor.findFirst({
    where: {
      id: doctorId,
      organizationId,
    },
    select: { id: true, organizationId: true },
  });

  if (!doctor) {
    throw new AppError('Doctor not found', 404, 'NOT_FOUND');
  }

  return doctor;
};

export const replaceDoctorWorkingHours = async (params: ReplaceWorkingHoursParams) => {
  const updatedHours = await prisma.$transaction(async (tx) => {
    const doctor = await tx.doctor.findFirst({
      where: {
        id: params.doctorId,
        organizationId: params.organizationId,
      },
      select: { id: true },
    });

    if (!doctor) {
      throw new AppError('Doctor not found', 404, 'NOT_FOUND');
    }

    await tx.doctorWorkingHours.deleteMany({
      where: {
        doctorId: params.doctorId,
        organizationId: params.organizationId,
      },
    });

    if (params.hours.length > 0) {
      await tx.doctorWorkingHours.createMany({
        data: params.hours.map((block) => ({
          organizationId: params.organizationId,
          doctorId: params.doctorId,
          dayOfWeek: block.dayOfWeek,
          startMinute: block.startMinute,
          endMinute: block.endMinute,
        })),
      });
    }

    return tx.doctorWorkingHours.findMany({
      where: {
        doctorId: params.doctorId,
        organizationId: params.organizationId,
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
    });
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'DOCTOR_WORKING_HOURS_UPDATED',
    resourceType: 'DoctorWorkingHours',
    resourceId: params.doctorId,
    metadata: {
      doctorId: params.doctorId,
      blockCount: params.hours.length,
    },
  });

  return { hours: updatedHours };
};

export const getDoctorWorkingHours = async (params: GetWorkingHoursParams) => {
  await ensureDoctorInOrg(params.doctorId, params.organizationId);

  const hours = await prisma.doctorWorkingHours.findMany({
    where: {
      doctorId: params.doctorId,
      organizationId: params.organizationId,
    },
    orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
  });

  return { hours };
};

export const createDoctorTimeOff = async (params: CreateTimeOffParams) => {
  await ensureDoctorInOrg(params.doctorId, params.organizationId);

  const timeOff = await prisma.doctorTimeOff.create({
    data: {
      organizationId: params.organizationId,
      doctorId: params.doctorId,
      startsAt: params.startsAt,
      endsAt: params.endsAt,
      reason: params.reason ?? null,
    },
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'DOCTOR_TIME_OFF_CREATED',
    resourceType: 'DoctorTimeOff',
    resourceId: timeOff.id,
    metadata: {
      doctorId: params.doctorId,
      startsAt: timeOff.startsAt.toISOString(),
      endsAt: timeOff.endsAt.toISOString(),
    },
  });

  return timeOff;
};

export const getDoctorTimeOffs = async (
  params: GetTimeOffsParams
): Promise<PaginatedResponse<unknown>> => {
  await ensureDoctorInOrg(params.doctorId, params.organizationId);

  const where: Prisma.DoctorTimeOffWhereInput = {
    organizationId: params.organizationId,
    doctorId: params.doctorId,
    ...(params.from ? { endsAt: { gte: params.from } } : {}),
    ...(params.to ? { startsAt: { lte: params.to } } : {}),
  };

  const [total, items] = await Promise.all([
    prisma.doctorTimeOff.count({ where }),
    prisma.doctorTimeOff.findMany({
      where,
      skip: params.skip,
      take: params.limit,
      orderBy: { startsAt: 'asc' },
    }),
  ]);

  return buildPaginatedResponse(items, total, params.page, params.limit);
};

export const deleteDoctorTimeOff = async (params: DeleteTimeOffParams): Promise<void> => {
  const existing = await prisma.doctorTimeOff.findFirst({
    where: {
      id: params.timeOffId,
      doctorId: params.doctorId,
      organizationId: params.organizationId,
    },
  });

  if (!existing) {
    throw new AppError('Time off entry not found', 404, 'NOT_FOUND');
  }

  await prisma.doctorTimeOff.delete({
    where: { id: existing.id },
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'DOCTOR_TIME_OFF_DELETED',
    resourceType: 'DoctorTimeOff',
    resourceId: existing.id,
    metadata: {
      doctorId: params.doctorId,
    },
  });
};

export const getDoctorAvailability = async (params: GetDoctorAvailabilityParams) => {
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

  const timezone = doctor.organization.timezone;
  const nowDate = params.now ?? new Date();
  const todayLocal = DateTime.fromJSDate(nowDate, { zone: timezone }).startOf('day');
  const requestedDateLocal = DateTime.fromFormat(params.date, 'yyyy-MM-dd', {
    zone: timezone,
  }).startOf('day');

  if (!requestedDateLocal.isValid) {
    throw new AppError('Invalid date', 400, 'VALIDATION_ERROR');
  }

  if (requestedDateLocal < todayLocal) {
    throw new AppError('date cannot be in the past', 400, 'VALIDATION_ERROR');
  }

  const maxDateLocal = todayLocal.plus({ days: 90 });
  if (requestedDateLocal > maxDateLocal) {
    throw new AppError('date cannot be more than 90 days in the future', 400, 'VALIDATION_ERROR');
  }

  const dayOfWeek = requestedDateLocal.weekday % 7;
  const dayStartUtc = requestedDateLocal.toUTC().toJSDate();
  const dayEndUtc = requestedDateLocal.plus({ days: 1 }).toUTC().toJSDate();

  const [workingHours, timeOff, appointments] = await Promise.all([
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

  const slots = computeAvailableSlots({
    date: params.date,
    timezone,
    workingHours,
    timeOff,
    appointments,
    slotMinutes: params.slotMinutes,
    durationMinutes: params.durationMinutes,
    now: nowDate,
  });

  return {
    date: params.date,
    timezone,
    durationMinutes: params.durationMinutes,
    slots,
  };
};
