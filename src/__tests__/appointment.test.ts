import request from 'supertest';
import express, { Express } from 'express';
import { AppointmentStatus, Prisma, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import appointmentRouter from '../routes/appointment.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    patient: {
      findFirst: jest.fn(),
    },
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
      create: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
  },
}));

const app: Express = express();
app.use(express.json());
app.use('/api/appointments', appointmentRouter);
app.use(errorHandler);

describe('Appointment Booking Tests (POST /api/appointments)', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-999';
  const doctorId = 'doc-cuid-1';
  const patientId = 'pat-cuid-1';

  const adminId = 'user-admin-1';
  const receptionistId = 'user-recep-1';
  const doctorUserId = 'user-doc-1';
  const staffUserId = 'user-staff-1';
  const patientUserId = 'user-patient-1';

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

  const doctorToken = signAccessToken({
    userId: doctorUserId,
    organizationId: orgId,
    role: Role.DOCTOR,
  });

  const staffToken = signAccessToken({
    userId: staffUserId,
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

  // Always pick a future date in Asia/Dhaka so tests never expire
  const futureLocalDay = DateTime.now().setZone('Asia/Dhaka').plus({ days: 5 }).startOf('day');
  const futureDayOfWeek = futureLocalDay.weekday % 7;
  // 09:00 Asia/Dhaka (UTC+6) === 03:00 UTC
  const validScheduledAtIso = futureLocalDay
    .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
    .toUTC()
    .toISO()!;
  const validEndsAt30 = new Date(new Date(validScheduledAtIso).getTime() + 30 * 60_000);
  const validEndsAt45 = new Date(new Date(validScheduledAtIso).getTime() + 45 * 60_000);

  const setupAvailableDoctorMocks = () => {
    (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
      id: doctorId,
      organization: { timezone: 'Asia/Dhaka' },
    });
    (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
      { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 720 }, // 09:00 - 12:00 Asia/Dhaka
    ]);
    (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Role paths & happy-path booking', () => {
    it('allows ORG_ADMIN to book an appointment with patientId, returns 201 with doctor & patient names, and logs audit', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      setupAvailableDoctorMocks();

      const mockCreated = {
        id: 'appt-1',
        organizationId: orgId,
        doctorId,
        patientId,
        scheduledAt: new Date(validScheduledAtIso),
        endsAt: validEndsAt45,
        durationMinutes: 45,
        status: AppointmentStatus.SCHEDULED,
        reason: 'Follow-up checkup',
        checkedInAt: null,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        doctor: {
          id: doctorId,
          specialization: 'Cardiology',
          user: { id: doctorUserId, name: 'Dr. Gregory House' },
        },
        patient: {
          id: patientId,
          fullName: 'Jane Doe',
        },
      };

      (prisma.appointment.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          durationMinutes: 45,
          reason: 'Follow-up checkup',
        });

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('appt-1');
      expect(res.body.status).toBe(AppointmentStatus.SCHEDULED);
      expect(res.body.doctor.user.name).toBe('Dr. Gregory House');
      expect(res.body.patient.fullName).toBe('Jane Doe');
      expect(prisma.appointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            organizationId: orgId,
            doctorId,
            patientId,
            scheduledAt: new Date(validScheduledAtIso),
            endsAt: validEndsAt45,
            durationMinutes: 45,
            status: AppointmentStatus.SCHEDULED,
            reason: 'Follow-up checkup',
          },
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: adminId,
            action: 'APPOINTMENT_CREATED',
            resourceType: 'Appointment',
            resourceId: 'appt-1',
          }),
        })
      );
    });

    it('allows RECEPTIONIST to book with default durationMinutes (30)', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      setupAvailableDoctorMocks();

      const mockCreated = {
        id: 'appt-2',
        organizationId: orgId,
        doctorId,
        patientId,
        scheduledAt: new Date(validScheduledAtIso),
        endsAt: validEndsAt30,
        durationMinutes: 30,
        status: AppointmentStatus.SCHEDULED,
        reason: null,
        doctor: {
          id: doctorId,
          specialization: 'Cardiology',
          user: { id: doctorUserId, name: 'Dr. House' },
        },
        patient: { id: patientId, fullName: 'Walk-in Patient' },
      };

      (prisma.appointment.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
        });

      expect(res.status).toBe(201);
      expect(res.body.durationMinutes).toBe(30);
      expect(prisma.appointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            durationMinutes: 30,
            endsAt: validEndsAt30,
            status: AppointmentStatus.SCHEDULED,
          }),
        })
      );
    });

    it('allows PATIENT to book without patientId using their own Patient profile (201)', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: 'pat-own-1' });
      setupAvailableDoctorMocks();

      const mockCreated = {
        id: 'appt-3',
        organizationId: orgId,
        doctorId,
        patientId: 'pat-own-1',
        scheduledAt: new Date(validScheduledAtIso),
        endsAt: validEndsAt30,
        durationMinutes: 30,
        status: AppointmentStatus.SCHEDULED,
        reason: 'Annual physical',
        doctor: {
          id: doctorId,
          specialization: 'Cardiology',
          user: { id: doctorUserId, name: 'Dr. House' },
        },
        patient: { id: 'pat-own-1', fullName: 'Self Patient' },
      };

      (prisma.appointment.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId,
          scheduledAt: validScheduledAtIso,
          reason: 'Annual physical',
        });

      expect(res.status).toBe(201);
      expect(prisma.patient.findFirst).toHaveBeenCalledWith({
        where: { userId: patientUserId, organizationId: orgId },
        select: { id: true },
      });
      expect(prisma.appointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            patientId: 'pat-own-1',
            organizationId: orgId,
          }),
        })
      );
    });

    it('returns 403 for DOCTOR and STAFF roles, and 401 when unauthenticated', async () => {
      for (const token of [doctorToken, staffToken]) {
        const res = await request(app)
          .post('/api/appointments')
          .set('Authorization', `Bearer ${token}`)
          .send({ doctorId, patientId, scheduledAt: validScheduledAtIso });
        expect(res.status).toBe(403);
      }

      const unauthRes = await request(app)
        .post('/api/appointments')
        .send({ doctorId, patientId, scheduledAt: validScheduledAtIso });
      expect(unauthRes.status).toBe(401);
    });
  });

  describe('Patient profile & role parameter rules', () => {
    it('returns 400 when PATIENT sends patientId in body', async () => {
      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(prisma.patient.findFirst).not.toHaveBeenCalled();
      expect(prisma.appointment.create).not.toHaveBeenCalled();
    });

    it('returns 400 when ORG_ADMIN or RECEPTIONIST omits patientId', async () => {
      for (const token of [adminToken, receptionistToken]) {
        const res = await request(app)
          .post('/api/appointments')
          .set('Authorization', `Bearer ${token}`)
          .send({
            doctorId,
            scheduledAt: validScheduledAtIso,
          });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('returns 409 PATIENT_PROFILE_REQUIRED when PATIENT has no Patient profile', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId,
          scheduledAt: validScheduledAtIso,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PATIENT_PROFILE_REQUIRED');
      expect(prisma.appointment.create).not.toHaveBeenCalled();
    });
  });

  describe('Cross-tenant 404 isolation', () => {
    it('returns 404 when patientId belongs to another org', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.patient.findFirst).toHaveBeenCalledWith({
        where: { id: patientId, organizationId: otherOrgId },
        select: { id: true },
      });
    });

    it('returns 404 when doctorId belongs to another org', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.doctor.findFirst).toHaveBeenCalledWith({
        where: { id: doctorId, organizationId: otherOrgId },
        select: { id: true, organization: { select: { timezone: true } } },
      });
    });
  });

  describe('Availability checks (409 SLOT_NOT_AVAILABLE)', () => {
    it('returns 409 SLOT_NOT_AVAILABLE when requested time is outside working hours', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organization: { timezone: 'Asia/Dhaka' },
      });
      // Doctor works 14:00 - 17:00 Asia/Dhaka, NOT 09:00
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
        { dayOfWeek: futureDayOfWeek, startMinute: 840, endMinute: 1020 },
      ]);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          durationMinutes: 30,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SLOT_NOT_AVAILABLE');
      expect(prisma.appointment.create).not.toHaveBeenCalled();
    });

    it('returns 409 SLOT_NOT_AVAILABLE when requested time overlaps doctor time off', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      setupAvailableDoctorMocks();
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([
        {
          startsAt: new Date(validScheduledAtIso),
          endsAt: validEndsAt30,
        },
      ]);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          durationMinutes: 30,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SLOT_NOT_AVAILABLE');
      expect(prisma.appointment.create).not.toHaveBeenCalled();
    });

    it('returns 409 SLOT_NOT_AVAILABLE when requested time is in the past', async () => {
      const pastLocalDay = DateTime.now().setZone('Asia/Dhaka').minus({ days: 2 }).startOf('day');
      const pastIso = pastLocalDay
        .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
        .toUTC()
        .toISO()!;

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue({
        id: doctorId,
        organization: { timezone: 'Asia/Dhaka' },
      });
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
        { dayOfWeek: pastLocalDay.weekday % 7, startMinute: 540, endMinute: 720 },
      ]);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: pastIso,
          durationMinutes: 30,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SLOT_NOT_AVAILABLE');
    });
  });

  describe('Database exclusion-constraint race mappings (23P01)', () => {
    it('maps doctor exclusion constraint violation to 409 SLOT_TAKEN', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      setupAvailableDoctorMocks();

      const pgDoctorConflict = new Prisma.PrismaClientUnknownRequestError(
        'ConnectorError(QueryError(PostgresError { code: "23P01", message: "conflicting key value violates exclusion constraint \\"Appointment_no_overlapping_active_per_doctor\\"" }))',
        { clientVersion: '5.22.0' }
      );
      (prisma.appointment.create as jest.Mock).mockRejectedValue(pgDoctorConflict);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          durationMinutes: 30,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SLOT_TAKEN');
    });

    it('maps patient exclusion constraint violation to 409 PATIENT_DOUBLE_BOOKED', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue({ id: patientId });
      setupAvailableDoctorMocks();

      const pgPatientConflict = new Prisma.PrismaClientUnknownRequestError(
        'ConnectorError(QueryError(PostgresError { code: "23P01", message: "conflicting key value violates exclusion constraint \\"Appointment_no_overlapping_active_per_patient\\"" }))',
        { clientVersion: '5.22.0' }
      );
      (prisma.appointment.create as jest.Mock).mockRejectedValue(pgPatientConflict);

      const res = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          durationMinutes: 30,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PATIENT_DOUBLE_BOOKED');
    });
  });

  describe('Validation 400s', () => {
    it('rejects invalid scheduledAt, invalid durationMinutes, and extra unknown fields (.strict())', async () => {
      const badPayloads = [
        { doctorId, patientId, scheduledAt: 'not-a-date' },
        { doctorId, patientId, scheduledAt: '2026-12-20' }, // date only, missing time/timezone
        { doctorId, patientId, scheduledAt: validScheduledAtIso, durationMinutes: 17 },
        { doctorId, patientId, scheduledAt: validScheduledAtIso, durationMinutes: 0 },
        { doctorId, patientId, scheduledAt: validScheduledAtIso, durationMinutes: 245 },
        {
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          organizationId: otherOrgId,
        },
        {
          doctorId,
          patientId,
          scheduledAt: validScheduledAtIso,
          status: AppointmentStatus.COMPLETED,
        },
      ];

      for (const payload of badPayloads) {
        const res = await request(app)
          .post('/api/appointments')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(payload);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });
  });
});
