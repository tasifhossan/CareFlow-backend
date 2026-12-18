import request from 'supertest';
import express, { Express } from 'express';
import { AppointmentStatus, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import { computeAvailableSlots } from '../lib/availability';
import doctorRouter from '../routes/doctor.routes';
import scheduleRouter from '../routes/schedule.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock Prisma client for endpoint tests (pure function tests do not touch Prisma)
jest.mock('../lib/prisma', () => ({
  prisma: {
    doctor: {
      findFirst: jest.fn(),
    },
    doctorWorkingHours: {
      findMany: jest.fn(),
    },
    doctorTimeOff: {
      findMany: jest.fn(),
    },
    appointment: {
      findMany: jest.fn(),
    },
  },
}));

const app: Express = express();
app.use(express.json());
app.use('/api/doctors', doctorRouter);
app.use('/api/doctors', scheduleRouter);
app.use(errorHandler);

describe('computeAvailableSlots (Pure Engine)', () => {
  const date = '2026-12-20'; // Sunday (dayOfWeek = 0)
  const earlyNow = '2026-12-19T00:00:00.000Z';

  it('computes slots for a normal day in UTC', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 660 }], // 09:00 - 11:00
      timeOff: [],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    expect(slots).toEqual([
      '2026-12-20T09:00:00.000Z',
      '2026-12-20T09:15:00.000Z',
      '2026-12-20T09:30:00.000Z',
      '2026-12-20T09:45:00.000Z',
      '2026-12-20T10:00:00.000Z',
      '2026-12-20T10:15:00.000Z',
      '2026-12-20T10:30:00.000Z',
    ]);
  });

  it('handles split shifts with a lunch break and excludes slots that would run into the break', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [
        { startMinute: 660, endMinute: 720 }, // 11:00 - 12:00
        { startMinute: 780, endMinute: 840 }, // 13:00 - 14:00 (lunch break 12:00 - 13:00)
      ],
      timeOff: [],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    // 11:45 would end at 12:15 (runs into lunch break) -> excluded
    // 12:00..12:45 are in lunch break -> excluded
    // 13:45 would end at 14:15 (past shift end) -> excluded
    expect(slots).toEqual([
      '2026-12-20T11:00:00.000Z',
      '2026-12-20T11:15:00.000Z',
      '2026-12-20T11:30:00.000Z',
      '2026-12-20T13:00:00.000Z',
      '2026-12-20T13:15:00.000Z',
      '2026-12-20T13:30:00.000Z',
    ]);
    expect(slots).not.toContain('2026-12-20T11:45:00.000Z');
  });

  it('excludes slots overlapping partial-day time off while allowing touching edges', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 720 }], // 09:00 - 12:00
      timeOff: [
        {
          startsAt: '2026-12-20T10:00:00.000Z',
          endsAt: '2026-12-20T11:00:00.000Z',
        },
      ],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    // 09:30-10:00 touches 10:00 -> allowed
    // 09:45-10:15 overlaps 10:00-11:00 -> excluded
    // 10:00..10:45 overlap -> excluded
    // 11:00-11:30 touches 11:00 -> allowed
    expect(slots).toEqual([
      '2026-12-20T09:00:00.000Z',
      '2026-12-20T09:15:00.000Z',
      '2026-12-20T09:30:00.000Z',
      '2026-12-20T11:00:00.000Z',
      '2026-12-20T11:15:00.000Z',
      '2026-12-20T11:30:00.000Z',
    ]);
  });

  it('returns empty array when time off covers the whole day', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 1020 }],
      timeOff: [
        {
          startsAt: '2026-12-19T18:00:00.000Z',
          endsAt: '2026-12-21T06:00:00.000Z',
        },
      ],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    expect(slots).toEqual([]);
  });

  it('excludes slots overlapping an active appointment and allows back-to-back touching slots', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 660 }], // 09:00 - 11:00
      timeOff: [],
      appointments: [
        {
          scheduledAt: '2026-12-20T09:30:00.000Z',
          endsAt: '2026-12-20T10:00:00.000Z',
          status: 'SCHEDULED',
        },
      ],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    // 09:00-09:30 touches 09:30 -> allowed (back-to-back before)
    // 09:15-09:45, 09:30-10:00, 09:45-10:15 overlap -> excluded
    // 10:00-10:30 touches 10:00 -> allowed (back-to-back after)
    expect(slots).toEqual([
      '2026-12-20T09:00:00.000Z',
      '2026-12-20T10:00:00.000Z',
      '2026-12-20T10:15:00.000Z',
      '2026-12-20T10:30:00.000Z',
    ]);
  });

  it('does not block slots for CANCELLED or NO_SHOW appointments', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 630 }], // 09:00 - 10:30
      timeOff: [],
      appointments: [
        {
          scheduledAt: '2026-12-20T09:00:00.000Z',
          endsAt: '2026-12-20T09:30:00.000Z',
          status: 'CANCELLED',
        },
        {
          scheduledAt: '2026-12-20T09:30:00.000Z',
          endsAt: '2026-12-20T10:00:00.000Z',
          status: 'NO_SHOW',
        },
      ],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    expect(slots).toEqual([
      '2026-12-20T09:00:00.000Z',
      '2026-12-20T09:15:00.000Z',
      '2026-12-20T09:30:00.000Z',
      '2026-12-20T09:45:00.000Z',
      '2026-12-20T10:00:00.000Z',
    ]);
  });

  it('removes past slots when the date is today', () => {
    const slots = computeAvailableSlots({
      date,
      timezone: 'UTC',
      workingHours: [{ startMinute: 540, endMinute: 660 }], // 09:00 - 11:00
      timeOff: [],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: '2026-12-20T09:46:00.000Z', // 09:00..09:45 are before now; 10:00..10:30 remain
    });

    expect(slots).toEqual([
      '2026-12-20T10:00:00.000Z',
      '2026-12-20T10:15:00.000Z',
      '2026-12-20T10:30:00.000Z',
    ]);
  });

  it('returns empty array when doctor has no working hours (or none for that weekday)', () => {
    expect(
      computeAvailableSlots({
        date,
        timezone: 'UTC',
        workingHours: [],
        timeOff: [],
        appointments: [],
        slotMinutes: 15,
        durationMinutes: 30,
        now: earlyNow,
      })
    ).toEqual([]);

    // 2026-12-20 is Sunday (dayOfWeek = 0), only Monday (1) hours provided
    expect(
      computeAvailableSlots({
        date,
        timezone: 'UTC',
        workingHours: [{ dayOfWeek: 1, startMinute: 540, endMinute: 1020 }],
        timeOff: [],
        appointments: [],
        slotMinutes: 15,
        durationMinutes: 30,
        now: earlyNow,
      })
    ).toEqual([]);
  });

  it('converts Asia/Dhaka (UTC+6) local wall time into exact UTC ISO instants', () => {
    // 09:00 - 10:30 Asia/Dhaka (UTC+6) === 03:00 - 04:30 UTC
    const slots = computeAvailableSlots({
      date,
      timezone: 'Asia/Dhaka',
      workingHours: [{ dayOfWeek: 0, startMinute: 540, endMinute: 630 }],
      timeOff: [],
      appointments: [],
      slotMinutes: 15,
      durationMinutes: 30,
      now: earlyNow,
    });

    expect(slots).toEqual([
      '2026-12-20T03:00:00.000Z',
      '2026-12-20T03:15:00.000Z',
      '2026-12-20T03:30:00.000Z',
      '2026-12-20T03:45:00.000Z',
      '2026-12-20T04:00:00.000Z',
    ]);
  });
});

describe('GET /api/doctors/:doctorId/availability', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-999';
  const doctorId = 'doc-cuid-1';

  const adminToken = signAccessToken({
    userId: 'user-admin-1',
    organizationId: orgId,
    role: Role.ORG_ADMIN,
  });

  const doctorToken = signAccessToken({
    userId: 'user-doc-1',
    organizationId: orgId,
    role: Role.DOCTOR,
  });

  const receptionistToken = signAccessToken({
    userId: 'user-rec-1',
    organizationId: orgId,
    role: Role.RECEPTIONIST,
  });

  const staffToken = signAccessToken({
    userId: 'user-staff-1',
    organizationId: orgId,
    role: Role.STAFF,
  });

  const patientToken = signAccessToken({
    userId: 'user-pat-1',
    organizationId: orgId,
    role: Role.PATIENT,
  });

  const otherOrgToken = signAccessToken({
    userId: 'user-other-1',
    organizationId: otherOrgId,
    role: Role.ORG_ADMIN,
  });

  // Always pick a valid future date (5 days ahead in Asia/Dhaka) so tests never go stale
  const futureDate = DateTime.now().setZone('Asia/Dhaka').plus({ days: 5 }).toFormat('yyyy-MM-dd');
  const futureDayOfWeek =
    DateTime.fromFormat(futureDate, 'yyyy-MM-dd', { zone: 'Asia/Dhaka' }).weekday % 7;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns computed slots for all authenticated roles using org timezone and defaults', async () => {
    (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
      id: doctorId,
      organization: { timezone: 'Asia/Dhaka' },
    });
    (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
      { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 600 }, // 09:00 - 10:00 Asia/Dhaka (03:00 - 04:00 UTC)
    ]);
    (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

    for (const token of [adminToken, doctorToken, receptionistToken, staffToken, patientToken]) {
      const res = await request(app)
        .get(`/api/doctors/${doctorId}/availability?date=${futureDate}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        date: futureDate,
        timezone: 'Asia/Dhaka',
        durationMinutes: 30,
        slots: [
          `${futureDate}T03:00:00.000Z`,
          `${futureDate}T03:15:00.000Z`,
          `${futureDate}T03:30:00.000Z`,
        ],
      });
    }

    expect(prisma.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: orgId,
          doctorId,
          status: { notIn: [AppointmentStatus.CANCELLED, AppointmentStatus.NO_SHOW] },
        }),
      })
    );
  });

  it('supports custom valid durationMinutes query param', async () => {
    (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
      id: doctorId,
      organization: { timezone: 'UTC' },
    });
    (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
      { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 630 }, // 09:00 - 10:30 UTC
    ]);
    (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get(`/api/doctors/${doctorId}/availability?date=${futureDate}&durationMinutes=60`)
      .set('Authorization', `Bearer ${patientToken}`);

    expect(res.status).toBe(200);
    expect(res.body.durationMinutes).toBe(60);
    expect(res.body.slots).toEqual([
      `${futureDate}T09:00:00.000Z`,
      `${futureDate}T09:15:00.000Z`,
      `${futureDate}T09:30:00.000Z`,
    ]);
  });

  it('returns 400 VALIDATION_ERROR for missing or invalid date format', async () => {
    const missingRes = await request(app)
      .get(`/api/doctors/${doctorId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missingRes.status).toBe(400);
    expect(missingRes.body.error.code).toBe('VALIDATION_ERROR');

    const invalidCalendarRes = await request(app)
      .get(`/api/doctors/${doctorId}/availability?date=2026-02-30`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(invalidCalendarRes.status).toBe(400);
    expect(invalidCalendarRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 400 VALIDATION_ERROR for invalid durationMinutes (not multiple of 5 or out of 5..240)', async () => {
    for (const badDuration of ['0', '3', '17', '245', 'abc']) {
      const res = await request(app)
        .get(
          `/api/doctors/${doctorId}/availability?date=${futureDate}&durationMinutes=${badDuration}`
        )
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns 400 VALIDATION_ERROR for date in the past or more than 90 days ahead', async () => {
    (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
      id: doctorId,
      organization: { timezone: 'Asia/Dhaka' },
    });

    const pastDate = DateTime.now().setZone('Asia/Dhaka').minus({ days: 1 }).toFormat('yyyy-MM-dd');
    const pastRes = await request(app)
      .get(`/api/doctors/${doctorId}/availability?date=${pastDate}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pastRes.status).toBe(400);
    expect(pastRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(pastRes.body.error.message).toContain('past');

    const tooFarDate = DateTime.now()
      .setZone('Asia/Dhaka')
      .plus({ days: 91 })
      .toFormat('yyyy-MM-dd');
    const farRes = await request(app)
      .get(`/api/doctors/${doctorId}/availability?date=${tooFarDate}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(farRes.status).toBe(400);
    expect(farRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(farRes.body.error.message).toContain('90 days');
  });

  it('returns 404 NOT_FOUND across tenants', async () => {
    (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/doctors/${doctorId}/availability?date=${futureDate}`)
      .set('Authorization', `Bearer ${otherOrgToken}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(prisma.doctor.findFirst).toHaveBeenCalledWith({
      where: { id: doctorId, organizationId: otherOrgId },
      select: {
        id: true,
        organization: { select: { timezone: true } },
      },
    });
  });

  it('returns 401 when unauthenticated', async () => {
    const res = await request(app).get(`/api/doctors/${doctorId}/availability?date=${futureDate}`);
    expect(res.status).toBe(401);
  });
});
