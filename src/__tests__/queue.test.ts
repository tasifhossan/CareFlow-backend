import request from 'supertest';
import express, { Express } from 'express';
import { AppointmentStatus, Role } from '@prisma/client';
import queueRouter from '../routes/queue.routes';
import { getTodayQueue, getNextInQueue } from '../services/queue.service';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    organization: {
      findUnique: jest.fn(),
    },
    appointment: {
      groupBy: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
  },
}));

const app: Express = express();
app.use(express.json());
app.use('/api/queue', queueRouter);
app.use(errorHandler);

describe('Daily Patient Queue Tests', () => {
  const orgId = 'org-cuid-100';
  const adminId = 'user-admin-1';
  const receptionistId = 'user-recep-1';
  const staffId = 'user-staff-1';
  const doctorUserId = 'user-doc-1';
  const patientUserId = 'user-pat-1';

  const adminToken = signAccessToken({
    userId: adminId,
    organizationId: orgId,
    role: Role.ORG_ADMIN,
  });

  const receptionistToken = signAccessToken({
    userId: receptionistId,
    organizationId: orgId,
    role: Role.RECEPTIONIST,
  });

  const staffToken = signAccessToken({
    userId: staffId,
    organizationId: orgId,
    role: Role.STAFF,
  });

  const doctorToken = signAccessToken({
    userId: doctorUserId,
    organizationId: orgId,
    role: Role.DOCTOR,
  });

  const patientToken = signAccessToken({
    userId: patientUserId,
    organizationId: orgId,
    role: Role.PATIENT,
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Org-timezone day boundaries & queue computation', () => {
    it('computes today boundaries in the organization timezone (Asia/Dhaka UTC+6 crossing UTC midnight)', async () => {
      // 2026-12-16T19:00:00.000Z === 2026-12-17 01:00:00 in Asia/Dhaka (already Dec 17 locally)
      const now = new Date('2026-12-16T19:00:00.000Z');
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
      (prisma.appointment.groupBy as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const result = await getTodayQueue({
        organizationId: orgId,
        userId: adminId,
        role: Role.ORG_ADMIN,
        now,
      });

      expect(result.date).toBe('2026-12-17');
      expect(result.timezone).toBe('Asia/Dhaka');
      // 2026-12-17 00:00 Asia/Dhaka = 2026-12-16T18:00:00.000Z
      // 2026-12-18 00:00 Asia/Dhaka = 2026-12-17T18:00:00.000Z
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            scheduledAt: {
              gte: new Date('2026-12-16T18:00:00.000Z'),
              lt: new Date('2026-12-17T18:00:00.000Z'),
            },
          }),
        })
      );
    });

    it('returns ordered queue with 1-based positions, waitingMinutes, and all 6 status counts', async () => {
      const now = new Date('2026-12-16T10:30:00.000Z');
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
      (prisma.appointment.groupBy as jest.Mock).mockResolvedValue([
        { status: AppointmentStatus.SCHEDULED, _count: { _all: 4 } },
        { status: AppointmentStatus.CHECKED_IN, _count: { _all: 1 } },
        { status: AppointmentStatus.IN_PROGRESS, _count: { _all: 1 } },
        { status: AppointmentStatus.COMPLETED, _count: { _all: 3 } },
        { status: AppointmentStatus.NO_SHOW, _count: { _all: 2 } },
        { status: AppointmentStatus.CANCELLED, _count: { _all: 1 } },
      ]);

      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'appt-q1',
          scheduledAt: new Date('2026-12-16T10:00:00.000Z'),
          checkedInAt: new Date('2026-12-16T09:50:45.000Z'), // 39 mins 15s ago -> 39 whole mins
          status: AppointmentStatus.IN_PROGRESS,
          patient: { id: 'pat-1', fullName: 'Alice Patient' },
          doctor: { id: 'doc-1', user: { id: doctorUserId, name: 'Dr. House' } },
        },
        {
          id: 'appt-q2',
          scheduledAt: new Date('2026-12-16T10:30:00.000Z'),
          checkedInAt: new Date('2026-12-16T10:15:00.000Z'), // 15 mins ago
          status: AppointmentStatus.CHECKED_IN,
          patient: { id: 'pat-2', fullName: 'Bob Patient' },
          doctor: { id: 'doc-1', user: { id: doctorUserId, name: 'Dr. House' } },
        },
      ]);

      const result = await getTodayQueue({
        organizationId: orgId,
        userId: adminId,
        role: Role.ORG_ADMIN,
        now,
      });

      expect(result.counts).toEqual({
        scheduled: 4,
        checkedIn: 1,
        inProgress: 1,
        completed: 3,
        noShow: 2,
        cancelled: 1,
      });
      expect(result.queue).toEqual([
        {
          id: 'appt-q1',
          position: 1,
          patientName: 'Alice Patient',
          doctorName: 'Dr. House',
          scheduledAt: new Date('2026-12-16T10:00:00.000Z'),
          checkedInAt: new Date('2026-12-16T09:50:45.000Z'),
          status: AppointmentStatus.IN_PROGRESS,
          waitingMinutes: 39,
        },
        {
          id: 'appt-q2',
          position: 2,
          patientName: 'Bob Patient',
          doctorName: 'Dr. House',
          scheduledAt: new Date('2026-12-16T10:30:00.000Z'),
          checkedInAt: new Date('2026-12-16T10:15:00.000Z'),
          status: AppointmentStatus.CHECKED_IN,
          waitingMinutes: 15,
        },
      ]);
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ checkedInAt: 'asc' }, { scheduledAt: 'asc' }],
          where: expect.objectContaining({
            status: { in: [AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_PROGRESS] },
          }),
        })
      );
    });

    it('returns empty queue and zeroed counts when there are no appointments today', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'UTC' });
      (prisma.appointment.groupBy as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const result = await getTodayQueue({
        organizationId: orgId,
        userId: adminId,
        role: Role.ORG_ADMIN,
        now: new Date('2026-12-16T12:00:00.000Z'),
      });

      expect(result).toEqual({
        date: '2026-12-16',
        timezone: 'UTC',
        counts: {
          scheduled: 0,
          checkedIn: 0,
          inProgress: 0,
          completed: 0,
          noShow: 0,
          cancelled: 0,
        },
        queue: [],
      });
    });
  });

  describe('GET /api/queue/today', () => {
    it('allows ORG_ADMIN, RECEPTIONIST, STAFF to see whole org and filter by ?doctorId=', async () => {
      for (const token of [adminToken, receptionistToken, staffToken]) {
        jest.clearAllMocks();
        (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
        (prisma.appointment.groupBy as jest.Mock).mockResolvedValue([]);
        (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

        const res = await request(app)
          .get('/api/queue/today?doctorId=doc-cuid-1')
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(prisma.appointment.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              organizationId: orgId,
              doctorId: 'doc-cuid-1',
            }),
          })
        );
      }
    });

    it('scopes DOCTOR strictly to their own appointments (even if ?doctorId= is provided)', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
      (prisma.appointment.groupBy as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .get('/api/queue/today?doctorId=some-other-doctor')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(200);
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            doctor: { userId: doctorUserId },
          }),
        })
      );
      expect(prisma.appointment.findMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            doctorId: 'some-other-doctor',
          }),
        })
      );
    });

    it('returns 403 for PATIENT role and 401 when unauthenticated', async () => {
      const patRes = await request(app)
        .get('/api/queue/today')
        .set('Authorization', `Bearer ${patientToken}`);
      expect(patRes.status).toBe(403);

      const unauthRes = await request(app).get('/api/queue/today');
      expect(unauthRes.status).toBe(401);
    });
  });

  describe('GET /api/queue/next', () => {
    it('returns earliest CHECKED_IN appointment today for the calling DOCTOR (200)', async () => {
      const checkedInAt = new Date(Date.now() - 10 * 60_000);
      const scheduledAt = new Date();

      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue({
        id: 'appt-next-1',
        scheduledAt,
        checkedInAt,
        status: AppointmentStatus.CHECKED_IN,
        patient: { id: 'pat-1', fullName: 'Next Patient' },
        doctor: { id: 'doc-1', user: { id: doctorUserId, name: 'Dr. House' } },
      });

      const res = await request(app)
        .get('/api/queue/next')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(
        expect.objectContaining({
          id: 'appt-next-1',
          position: 1,
          patientName: 'Next Patient',
          doctorName: 'Dr. House',
          status: AppointmentStatus.CHECKED_IN,
        })
      );
      expect(res.body.waitingMinutes).toBeGreaterThanOrEqual(9);
      expect(prisma.appointment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            doctor: { userId: doctorUserId },
            status: AppointmentStatus.CHECKED_IN,
          }),
          orderBy: [{ checkedInAt: 'asc' }, { scheduledAt: 'asc' }],
        })
      );
    });

    it('returns 404 when nobody is waiting in the doctor queue today', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({ timezone: 'Asia/Dhaka' });
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get('/api/queue/next')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');

      await expect(
        getNextInQueue({
          organizationId: orgId,
          userId: doctorUserId,
          now: new Date('2026-12-16T10:00:00.000Z'),
        })
      ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    });

    it('returns 403 for non-DOCTOR roles (ORG_ADMIN, RECEPTIONIST, STAFF, PATIENT)', async () => {
      for (const token of [adminToken, receptionistToken, staffToken, patientToken]) {
        const res = await request(app)
          .get('/api/queue/next')
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(403);
      }
    });
  });
});
