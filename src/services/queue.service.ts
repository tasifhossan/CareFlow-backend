import { AppointmentStatus, Prisma, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';

export interface GetTodayQueueParams {
  organizationId: string;
  userId: string;
  role: Role;
  doctorId?: string;
  now?: Date;
}

export interface GetNextInQueueParams {
  organizationId: string;
  userId: string;
  now?: Date;
}

export interface QueueCounts {
  scheduled: number;
  checkedIn: number;
  inProgress: number;
  completed: number;
  noShow: number;
  cancelled: number;
}

const getTodayRangeForOrg = async (organizationId: string, now?: Date) => {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { timezone: true },
  });

  if (!org) {
    throw new AppError('Organization not found', 404, 'NOT_FOUND');
  }

  const nowDate = now ?? new Date();
  const todayLocal = DateTime.fromJSDate(nowDate, { zone: org.timezone }).startOf('day');
  const date = todayLocal.toFormat('yyyy-MM-dd');
  const dayStartUtc = todayLocal.toUTC().toJSDate();
  const dayEndUtc = todayLocal.plus({ days: 1 }).toUTC().toJSDate();

  return {
    timezone: org.timezone,
    date,
    nowDate,
    dayStartUtc,
    dayEndUtc,
  };
};

const computeWaitingMinutes = (checkedInAt: Date | null, nowDate: Date): number => {
  if (!checkedInAt) {
    return 0;
  }
  return Math.max(0, Math.floor((nowDate.getTime() - checkedInAt.getTime()) / 60_000));
};

const queueAppointmentInclude = {
  patient: {
    select: {
      id: true,
      fullName: true,
    },
  },
  doctor: {
    select: {
      id: true,
      user: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
};

const formatQueueItem = (
  appt: {
    id: string;
    scheduledAt: Date;
    checkedInAt: Date | null;
    status: AppointmentStatus;
    patient: { id: string; fullName: string };
    doctor: { id: string; user: { id: string; name: string } };
  },
  position: number,
  nowDate: Date
) => ({
  id: appt.id,
  position,
  patientName: appt.patient.fullName,
  doctorName: appt.doctor.user.name,
  scheduledAt: appt.scheduledAt,
  checkedInAt: appt.checkedInAt,
  status: appt.status,
  waitingMinutes: computeWaitingMinutes(appt.checkedInAt, nowDate),
});

export const getTodayQueue = async (params: GetTodayQueueParams) => {
  const { timezone, date, nowDate, dayStartUtc, dayEndUtc } = await getTodayRangeForOrg(
    params.organizationId,
    params.now
  );

  const scopeWhere: Prisma.AppointmentWhereInput = {
    organizationId: params.organizationId,
    scheduledAt: {
      gte: dayStartUtc,
      lt: dayEndUtc,
    },
    ...(params.role === Role.DOCTOR
      ? { doctor: { userId: params.userId } }
      : params.doctorId
        ? { doctorId: params.doctorId }
        : {}),
  };

  const [statusGroups, queueAppointments] = await Promise.all([
    prisma.appointment.groupBy({
      by: ['status'],
      where: scopeWhere,
      _count: { _all: true },
    }),
    prisma.appointment.findMany({
      where: {
        ...scopeWhere,
        status: {
          in: [AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_PROGRESS],
        },
      },
      orderBy: [{ checkedInAt: 'asc' }, { scheduledAt: 'asc' }],
      include: queueAppointmentInclude,
    }),
  ]);

  const counts: QueueCounts = {
    scheduled: 0,
    checkedIn: 0,
    inProgress: 0,
    completed: 0,
    noShow: 0,
    cancelled: 0,
  };

  for (const group of statusGroups) {
    const count = group._count._all;
    switch (group.status) {
      case AppointmentStatus.SCHEDULED:
        counts.scheduled = count;
        break;
      case AppointmentStatus.CHECKED_IN:
        counts.checkedIn = count;
        break;
      case AppointmentStatus.IN_PROGRESS:
        counts.inProgress = count;
        break;
      case AppointmentStatus.COMPLETED:
        counts.completed = count;
        break;
      case AppointmentStatus.NO_SHOW:
        counts.noShow = count;
        break;
      case AppointmentStatus.CANCELLED:
        counts.cancelled = count;
        break;
    }
  }

  const queue = queueAppointments.map((appt, index) => formatQueueItem(appt, index + 1, nowDate));

  return {
    date,
    timezone,
    counts,
    queue,
  };
};

export const getNextInQueue = async (params: GetNextInQueueParams) => {
  const { nowDate, dayStartUtc, dayEndUtc } = await getTodayRangeForOrg(
    params.organizationId,
    params.now
  );

  const nextAppt = await prisma.appointment.findFirst({
    where: {
      organizationId: params.organizationId,
      doctor: { userId: params.userId },
      status: AppointmentStatus.CHECKED_IN,
      scheduledAt: {
        gte: dayStartUtc,
        lt: dayEndUtc,
      },
    },
    orderBy: [{ checkedInAt: 'asc' }, { scheduledAt: 'asc' }],
    include: queueAppointmentInclude,
  });

  if (!nextAppt) {
    throw new AppError('No checked-in patients waiting in queue', 404, 'NOT_FOUND');
  }

  return formatQueueItem(nextAppt, 1, nowDate);
};
