import request from 'supertest';
import express, { Express } from 'express';
import { Role } from '@prisma/client';
import doctorRouter from '../routes/doctor.routes';
import scheduleRouter from '../routes/schedule.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock transaction client
const mockTx = {
  doctor: {
    findFirst: jest.fn(),
  },
  doctorWorkingHours: {
    deleteMany: jest.fn(),
    createMany: jest.fn(),
    findMany: jest.fn(),
  },
};

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    doctor: {
      findFirst: jest.fn(),
    },
    doctorWorkingHours: {
      findMany: jest.fn(),
    },
    doctorTimeOff: {
      create: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      delete: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn(async (callback) => {
      if (typeof callback === 'function') {
        return callback(mockTx);
      }
      return Promise.all(callback);
    }),
  },
}));

// Setup Express Test App (mount both doctorRouter and scheduleRouter under /api/doctors just like index.ts)
const app: Express = express();
app.use(express.json());
app.use('/api/doctors', doctorRouter);
app.use('/api/doctors', scheduleRouter);
app.use(errorHandler);

describe('Doctor Schedule (Working Hours & Time Off) Tests', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-999';
  const doctorId = 'doc-cuid-1';
  const otherDoctorId = 'doc-cuid-2';

  const adminId = 'user-admin-1';
  const doctorUserId = 'user-doctor-2';
  const receptionistId = 'user-receptionist-3';
  const staffId = 'user-staff-4';
  const patientUserId = 'user-patient-5';

  const adminToken = signAccessToken({
    userId: adminId,
    organizationId: orgId,
    role: Role.ORG_ADMIN,
  });

  const doctorToken = signAccessToken({
    userId: doctorUserId,
    organizationId: orgId,
    role: Role.DOCTOR,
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

  const patientToken = signAccessToken({
    userId: patientUserId,
    organizationId: orgId,
    role: Role.PATIENT,
  });

  const otherOrgAdminToken = signAccessToken({
    userId: 'user-other-admin',
    organizationId: otherOrgId,
    role: Role.ORG_ADMIN,
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('PUT /api/doctors/:doctorId/working-hours', () => {
    it('replaces weekly schedule in one transaction and logs audit (200)', async () => {
      const payload = {
        hours: [
          { dayOfWeek: 1, startMinute: 540, endMinute: 720 }, // Mon 09:00-12:00
          { dayOfWeek: 1, startMinute: 780, endMinute: 1020 }, // Mon 13:00-17:00 (split shift)
          { dayOfWeek: 3, startMinute: 600, endMinute: 900 }, // Wed 10:00-15:00
        ],
      };

      const savedRows = payload.hours.map((b, idx) => ({
        id: `wh-${idx + 1}`,
        organizationId: orgId,
        doctorId,
        ...b,
        createdAt: new Date(),
      }));

      const callOrder: string[] = [];
      mockTx.doctor.findFirst.mockImplementation(async () => {
        callOrder.push('doctor.findFirst');
        return { id: doctorId };
      });
      mockTx.doctorWorkingHours.deleteMany.mockImplementation(async () => {
        callOrder.push('doctorWorkingHours.deleteMany');
        return { count: 2 };
      });
      mockTx.doctorWorkingHours.createMany.mockImplementation(async () => {
        callOrder.push('doctorWorkingHours.createMany');
        return { count: 3 };
      });
      mockTx.doctorWorkingHours.findMany.mockImplementation(async () => {
        callOrder.push('doctorWorkingHours.findMany');
        return savedRows;
      });
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.hours).toHaveLength(3);
      expect(callOrder).toEqual([
        'doctor.findFirst',
        'doctorWorkingHours.deleteMany',
        'doctorWorkingHours.createMany',
        'doctorWorkingHours.findMany',
      ]);
      expect(mockTx.doctorWorkingHours.deleteMany).toHaveBeenCalledWith({
        where: { doctorId, organizationId: orgId },
      });
      expect(mockTx.doctorWorkingHours.createMany).toHaveBeenCalledWith({
        data: payload.hours.map((b) => ({
          organizationId: orgId,
          doctorId,
          ...b,
        })),
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: adminId,
            action: 'DOCTOR_WORKING_HOURS_UPDATED',
            resourceType: 'DoctorWorkingHours',
            resourceId: doctorId,
          }),
        })
      );
    });

    it('clears the schedule when given an empty hours array (replace semantics)', async () => {
      mockTx.doctor.findFirst.mockResolvedValue({ id: doctorId });
      mockTx.doctorWorkingHours.deleteMany.mockResolvedValue({ count: 3 });
      mockTx.doctorWorkingHours.findMany.mockResolvedValue([]);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ hours: [] });

      expect(res.status).toBe(200);
      expect(res.body.hours).toEqual([]);
      expect(mockTx.doctorWorkingHours.deleteMany).toHaveBeenCalledWith({
        where: { doctorId, organizationId: orgId },
      });
      expect(mockTx.doctorWorkingHours.createMany).not.toHaveBeenCalled();
    });

    it('allows back-to-back non-overlapping blocks on the same day (endMinute == next startMinute)', async () => {
      const payload = {
        hours: [
          { dayOfWeek: 2, startMinute: 540, endMinute: 720 },
          { dayOfWeek: 2, startMinute: 720, endMinute: 960 },
        ],
      };

      mockTx.doctor.findFirst.mockResolvedValue({ id: doctorId });
      mockTx.doctorWorkingHours.deleteMany.mockResolvedValue({ count: 0 });
      mockTx.doctorWorkingHours.createMany.mockResolvedValue({ count: 2 });
      mockTx.doctorWorkingHours.findMany.mockResolvedValue(payload.hours);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.hours).toHaveLength(2);
    });

    it('rejects overlapping blocks on the same day with 400 VALIDATION_ERROR', async () => {
      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          hours: [
            { dayOfWeek: 1, startMinute: 540, endMinute: 720 },
            { dayOfWeek: 1, startMinute: 700, endMinute: 900 },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('overlap');
      expect(mockTx.doctorWorkingHours.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects more than 4 blocks on the same day with 400 VALIDATION_ERROR', async () => {
      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          hours: [
            { dayOfWeek: 1, startMinute: 60, endMinute: 120 },
            { dayOfWeek: 1, startMinute: 180, endMinute: 240 },
            { dayOfWeek: 1, startMinute: 300, endMinute: 360 },
            { dayOfWeek: 1, startMinute: 420, endMinute: 480 },
            { dayOfWeek: 1, startMinute: 540, endMinute: 600 },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('Maximum 4');
    });

    it('rejects invalid time bounds (start >= end, < 0, > 1440, dayOfWeek out of 0-6)', async () => {
      const invalidCases = [
        { hours: [{ dayOfWeek: 1, startMinute: 600, endMinute: 600 }] },
        { hours: [{ dayOfWeek: 1, startMinute: 700, endMinute: 600 }] },
        { hours: [{ dayOfWeek: 1, startMinute: -10, endMinute: 600 }] },
        { hours: [{ dayOfWeek: 1, startMinute: 600, endMinute: 1441 }] },
        { hours: [{ dayOfWeek: 7, startMinute: 540, endMinute: 720 }] },
        { hours: [{ dayOfWeek: -1, startMinute: 540, endMinute: 720 }] },
      ];

      for (const body of invalidCases) {
        const res = await request(app)
          .put(`/api/doctors/${doctorId}/working-hours`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('rejects unknown fields in body or block (.strict()) with 400', async () => {
      const resOuter = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ hours: [], organizationId: otherOrgId });
      expect(resOuter.status).toBe(400);

      const resInner = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          hours: [{ dayOfWeek: 1, startMinute: 540, endMinute: 720, extra: true }],
        });
      expect(resInner.status).toBe(400);
    });

    it('returns 403 for non-ORG_ADMIN roles', async () => {
      for (const token of [doctorToken, receptionistToken, staffToken, patientToken]) {
        const res = await request(app)
          .put(`/api/doctors/${doctorId}/working-hours`)
          .set('Authorization', `Bearer ${token}`)
          .send({ hours: [] });
        expect(res.status).toBe(403);
      }
    });

    it('returns 401 when unauthenticated', async () => {
      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .send({ hours: [] });
      expect(res.status).toBe(401);
    });

    it('returns 404 across tenants (org B admin targeting org A doctor)', async () => {
      mockTx.doctor.findFirst.mockResolvedValue(null);

      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${otherOrgAdminToken}`)
        .send({ hours: [{ dayOfWeek: 1, startMinute: 540, endMinute: 720 }] });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(mockTx.doctor.findFirst).toHaveBeenCalledWith({
        where: { id: doctorId, organizationId: otherOrgId },
        select: { id: true },
      });
      expect(mockTx.doctorWorkingHours.deleteMany).not.toHaveBeenCalled();
    });

    it('succeeds even if logAudit fails', async () => {
      mockTx.doctor.findFirst.mockResolvedValue({ id: doctorId });
      mockTx.doctorWorkingHours.deleteMany.mockResolvedValue({ count: 0 });
      mockTx.doctorWorkingHours.findMany.mockResolvedValue([]);
      (prisma.auditLog.create as jest.Mock).mockRejectedValue(new Error('Audit DB error'));
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const res = await request(app)
        .put(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ hours: [] });

      expect(res.status).toBe(200);
      consoleSpy.mockRestore();
    });
  });

  describe('GET /api/doctors/:doctorId/working-hours', () => {
    it('allows ORG_ADMIN, DOCTOR, RECEPTIONIST, STAFF, and PATIENT (200)', async () => {
      const mockHours = [
        {
          id: 'wh-1',
          organizationId: orgId,
          doctorId,
          dayOfWeek: 1,
          startMinute: 540,
          endMinute: 1020,
        },
      ];

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organizationId: orgId,
      });
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue(mockHours);

      for (const token of [adminToken, doctorToken, receptionistToken, staffToken, patientToken]) {
        const res = await request(app)
          .get(`/api/doctors/${doctorId}/working-hours`)
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.hours).toHaveLength(1);
      }
    });

    it('returns 404 across tenants', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get(`/api/doctors/${doctorId}/working-hours`)
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.doctor.findFirst).toHaveBeenCalledWith({
        where: { id: doctorId, organizationId: otherOrgId },
        select: { id: true, organizationId: true },
      });
    });
  });

  describe('POST /api/doctors/:doctorId/time-off', () => {
    const validTimeOffPayload = {
      startsAt: '2026-12-24T00:00:00.000Z',
      endsAt: '2026-12-26T00:00:00.000Z',
      reason: 'Holiday leave',
    };

    it('allows ORG_ADMIN to create doctor time-off and logs audit (201)', async () => {
      const created = {
        id: 'to-1',
        organizationId: orgId,
        doctorId,
        startsAt: new Date(validTimeOffPayload.startsAt),
        endsAt: new Date(validTimeOffPayload.endsAt),
        reason: 'Holiday leave',
        createdAt: new Date(),
      };

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organizationId: orgId,
      });
      (prisma.doctorTimeOff.create as jest.Mock).mockResolvedValue(created);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validTimeOffPayload);

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('to-1');
      expect(res.body.reason).toBe('Holiday leave');
      expect(prisma.doctorTimeOff.create).toHaveBeenCalledWith({
        data: {
          organizationId: orgId,
          doctorId,
          startsAt: new Date(validTimeOffPayload.startsAt),
          endsAt: new Date(validTimeOffPayload.endsAt),
          reason: 'Holiday leave',
        },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'DOCTOR_TIME_OFF_CREATED',
            resourceType: 'DoctorTimeOff',
            resourceId: 'to-1',
          }),
        })
      );
    });

    it('rejects endsAt <= startsAt with 400 VALIDATION_ERROR', async () => {
      const equalRes = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          startsAt: '2026-12-24T09:00:00.000Z',
          endsAt: '2026-12-24T09:00:00.000Z',
        });
      expect(equalRes.status).toBe(400);
      expect(equalRes.body.error.code).toBe('VALIDATION_ERROR');
      expect(equalRes.body.error.message).toContain('endsAt must be after startsAt');

      const beforeRes = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          startsAt: '2026-12-25T09:00:00.000Z',
          endsAt: '2026-12-24T09:00:00.000Z',
        });
      expect(beforeRes.status).toBe(400);
      expect(beforeRes.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects invalid ISO date strings and extra fields (.strict()) with 400', async () => {
      const badDate = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          startsAt: 'not-a-date',
          endsAt: '2026-12-26T00:00:00.000Z',
        });
      expect(badDate.status).toBe(400);
      expect(badDate.body.error.code).toBe('VALIDATION_ERROR');

      const extraField = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...validTimeOffPayload,
          organizationId: otherOrgId,
        });
      expect(extraField.status).toBe(400);
      expect(extraField.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 403 for DOCTOR, RECEPTIONIST, STAFF, PATIENT', async () => {
      for (const token of [doctorToken, receptionistToken, staffToken, patientToken]) {
        const res = await request(app)
          .post(`/api/doctors/${doctorId}/time-off`)
          .set('Authorization', `Bearer ${token}`)
          .send(validTimeOffPayload);
        expect(res.status).toBe(403);
      }
    });

    it('returns 404 across tenants', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${otherOrgAdminToken}`)
        .send(validTimeOffPayload);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.doctorTimeOff.create).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/doctors/:doctorId/time-off', () => {
    it('returns paginated time-off list with optional ?from=&to= filters', async () => {
      const mockItems = [
        {
          id: 'to-1',
          organizationId: orgId,
          doctorId,
          startsAt: new Date('2026-12-24T00:00:00.000Z'),
          endsAt: new Date('2026-12-26T00:00:00.000Z'),
          reason: 'Holiday',
          createdAt: new Date(),
        },
      ];

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organizationId: orgId,
      });
      (prisma.doctorTimeOff.count as jest.Mock).mockResolvedValue(1);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue(mockItems);

      const res = await request(app)
        .get(
          `/api/doctors/${doctorId}/time-off?page=1&limit=10&from=2026-12-20T00:00:00.000Z&to=2026-12-31T23:59:59.000Z`
        )
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta).toEqual({ page: 1, limit: 10, total: 1 });
      expect(prisma.doctorTimeOff.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: orgId,
          doctorId,
          endsAt: { gte: new Date('2026-12-20T00:00:00.000Z') },
          startsAt: { lte: new Date('2026-12-31T23:59:59.000Z') },
        },
        skip: 0,
        take: 10,
        orderBy: { startsAt: 'asc' },
      });
    });

    it('allows ORG_ADMIN, DOCTOR, RECEPTIONIST, STAFF and rejects PATIENT with 403', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organizationId: orgId,
      });
      (prisma.doctorTimeOff.count as jest.Mock).mockResolvedValue(0);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);

      for (const token of [adminToken, doctorToken, receptionistToken, staffToken]) {
        const res = await request(app)
          .get(`/api/doctors/${doctorId}/time-off`)
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
      }

      const patientRes = await request(app)
        .get(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${patientToken}`);
      expect(patientRes.status).toBe(403);
    });

    it('rejects invalid ?from=&to= query params with 400 VALIDATION_ERROR', async () => {
      const res = await request(app)
        .get(`/api/doctors/${doctorId}/time-off?from=2026-12-31T00:00:00Z&to=2026-12-01T00:00:00Z`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 404 across tenants', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get(`/api/doctors/${doctorId}/time-off`)
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });

  describe('DELETE /api/doctors/:doctorId/time-off/:timeOffId', () => {
    it('allows ORG_ADMIN to delete time-off and logs audit (204)', async () => {
      const existing = {
        id: 'to-1',
        organizationId: orgId,
        doctorId,
      };

      (prisma.doctorTimeOff.findFirst as jest.Mock).mockResolvedValue(existing);
      (prisma.doctorTimeOff.delete as jest.Mock).mockResolvedValue(existing);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .delete(`/api/doctors/${doctorId}/time-off/to-1`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(204);
      expect(prisma.doctorTimeOff.findFirst).toHaveBeenCalledWith({
        where: { id: 'to-1', doctorId, organizationId: orgId },
      });
      expect(prisma.doctorTimeOff.delete).toHaveBeenCalledWith({
        where: { id: 'to-1' },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'DOCTOR_TIME_OFF_DELETED',
            resourceType: 'DoctorTimeOff',
            resourceId: 'to-1',
          }),
        })
      );
    });

    it('returns 404 across tenants', async () => {
      (prisma.doctorTimeOff.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .delete(`/api/doctors/${doctorId}/time-off/to-1`)
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.doctorTimeOff.findFirst).toHaveBeenCalledWith({
        where: { id: 'to-1', doctorId, organizationId: otherOrgId },
      });
      expect(prisma.doctorTimeOff.delete).not.toHaveBeenCalled();
    });

    it('returns 404 across doctors in the same org', async () => {
      (prisma.doctorTimeOff.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .delete(`/api/doctors/${otherDoctorId}/time-off/to-1`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.doctorTimeOff.findFirst).toHaveBeenCalledWith({
        where: { id: 'to-1', doctorId: otherDoctorId, organizationId: orgId },
      });
      expect(prisma.doctorTimeOff.delete).not.toHaveBeenCalled();
    });

    it('returns 403 for DOCTOR, RECEPTIONIST, STAFF, PATIENT', async () => {
      for (const token of [doctorToken, receptionistToken, staffToken, patientToken]) {
        const res = await request(app)
          .delete(`/api/doctors/${doctorId}/time-off/to-1`)
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(403);
      }
    });
  });
});
