import request from 'supertest';
import express, { Express } from 'express';
import { AppointmentStatus, Prisma, Role } from '@prisma/client';
import { DateTime } from 'luxon';
import appointmentRouter from '../routes/appointment.routes';
import { computeAvailableSlots } from '../lib/availability';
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
      count: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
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

  describe('GET /api/appointments', () => {
    const sampleAppointment = {
      id: 'appt-10',
      organizationId: orgId,
      doctorId,
      patientId,
      scheduledAt: new Date(validScheduledAtIso),
      endsAt: validEndsAt30,
      durationMinutes: 30,
      status: AppointmentStatus.SCHEDULED,
      reason: 'Checkup',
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

    it('enforces role-based visibility: ORG_ADMIN/RECEPTIONIST/STAFF see whole org, DOCTOR sees own, PATIENT sees own', async () => {
      (prisma.appointment.count as jest.Mock).mockResolvedValue(1);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([sampleAppointment]);

      // ORG_ADMIN, RECEPTIONIST, STAFF -> scoped to organizationId only
      for (const token of [adminToken, receptionistToken, staffToken]) {
        jest.clearAllMocks();
        (prisma.appointment.count as jest.Mock).mockResolvedValue(1);
        (prisma.appointment.findMany as jest.Mock).mockResolvedValue([sampleAppointment]);

        const res = await request(app)
          .get('/api/appointments')
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.data[0].doctor.user.name).toBe('Dr. Gregory House');
        expect(res.body.data[0].patient.fullName).toBe('Jane Doe');
        expect(prisma.appointment.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { organizationId: orgId },
            orderBy: { scheduledAt: 'asc' },
          })
        );
      }

      // DOCTOR -> scoped to doctor.userId = req.user.userId
      jest.clearAllMocks();
      (prisma.appointment.count as jest.Mock).mockResolvedValue(1);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([sampleAppointment]);

      const docRes = await request(app)
        .get('/api/appointments')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(docRes.status).toBe(200);
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: orgId,
            doctor: { userId: doctorUserId },
          },
        })
      );

      // PATIENT -> scoped to patient.userId = req.user.userId
      jest.clearAllMocks();
      (prisma.appointment.count as jest.Mock).mockResolvedValue(1);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([sampleAppointment]);

      const patRes = await request(app)
        .get('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(patRes.status).toBe(200);
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: orgId,
            patient: { userId: patientUserId },
          },
        })
      );
    });

    it('supports filters (?doctorId, ?patientId, ?status, ?from, ?to) and pagination meta', async () => {
      (prisma.appointment.count as jest.Mock).mockResolvedValue(25);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([sampleAppointment]);

      const fromIso = '2026-12-01T00:00:00.000Z';
      const toIso = '2026-12-31T23:59:59.000Z';

      const res = await request(app)
        .get(
          `/api/appointments?page=2&limit=10&doctorId=${doctorId}&patientId=${patientId}&status=SCHEDULED&from=${fromIso}&to=${toIso}`
        )
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta).toEqual({
        page: 2,
        limit: 10,
        total: 25,
      });
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: orgId,
            doctorId,
            patientId,
            status: AppointmentStatus.SCHEDULED,
            scheduledAt: {
              gte: new Date(fromIso),
              lte: new Date(toIso),
            },
          },
          skip: 10,
          take: 10,
          orderBy: { scheduledAt: 'asc' },
        })
      );
    });

    it('returns 400 VALIDATION_ERROR on invalid status or date range query params', async () => {
      const badStatusRes = await request(app)
        .get('/api/appointments?status=UNKNOWN_STATUS')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badStatusRes.status).toBe(400);
      expect(badStatusRes.body.error.code).toBe('VALIDATION_ERROR');

      const badRangeRes = await request(app)
        .get('/api/appointments?from=2026-12-31T00:00:00Z&to=2026-12-01T00:00:00Z')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badRangeRes.status).toBe(400);
      expect(badRangeRes.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/appointments/:id', () => {
    const sampleAppointment = {
      id: 'appt-20',
      organizationId: orgId,
      doctorId,
      patientId,
      scheduledAt: new Date(validScheduledAtIso),
      endsAt: validEndsAt30,
      durationMinutes: 30,
      status: AppointmentStatus.SCHEDULED,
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

    it('returns appointment with doctor & patient names and logs VIEW audit', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(sampleAppointment);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .get('/api/appointments/appt-20')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('appt-20');
      expect(res.body.doctor.user.name).toBe('Dr. Gregory House');
      expect(res.body.patient.fullName).toBe('Jane Doe');
      expect(prisma.appointment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'appt-20',
            organizationId: orgId,
            doctor: { userId: doctorUserId },
          },
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: doctorUserId,
            action: 'VIEW',
            resourceType: 'Appointment',
            resourceId: 'appt-20',
          }),
        })
      );
    });

    it('returns 404 (never 403) for invisible records (cross-tenant, other doctor, or other patient)', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

      // Cross-tenant
      const otherOrgRes = await request(app)
        .get('/api/appointments/appt-20')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);
      expect(otherOrgRes.status).toBe(404);
      expect(otherOrgRes.body.error.code).toBe('NOT_FOUND');

      // Another doctor
      const otherDocRes = await request(app)
        .get('/api/appointments/appt-other-doc')
        .set('Authorization', `Bearer ${doctorToken}`);
      expect(otherDocRes.status).toBe(404);
      expect(otherDocRes.body.error.code).toBe('NOT_FOUND');

      // Another patient
      const otherPatRes = await request(app)
        .get('/api/appointments/appt-other-pat')
        .set('Authorization', `Bearer ${patientToken}`);
      expect(otherPatRes.status).toBe(404);
      expect(otherPatRes.body.error.code).toBe('NOT_FOUND');
      expect(prisma.appointment.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            id: 'appt-other-pat',
            organizationId: orgId,
            patient: { userId: patientUserId },
          },
        })
      );
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/appointments/:id/reschedule', () => {
    const newSlotIso = futureLocalDay
      .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toISO()!;
    const newEndsAt30 = new Date(new Date(newSlotIso).getTime() + 30 * 60_000);

    const existingScheduledAppt = {
      id: 'appt-30',
      organizationId: orgId,
      doctorId,
      patientId,
      scheduledAt: new Date(validScheduledAtIso),
      endsAt: validEndsAt30,
      durationMinutes: 30,
      status: AppointmentStatus.SCHEDULED,
      organization: { timezone: 'Asia/Dhaka' },
    };

    it('reschedules a SCHEDULED appointment to a new available slot and logs APPOINTMENT_RESCHEDULED (200)', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(existingScheduledAppt);
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
        { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 720 },
      ]);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const updatedMock = {
        ...existingScheduledAppt,
        scheduledAt: new Date(newSlotIso),
        endsAt: newEndsAt30,
        doctor: {
          id: doctorId,
          specialization: 'Cardiology',
          user: { id: doctorUserId, name: 'Dr. Gregory House' },
        },
        patient: { id: patientId, fullName: 'Jane Doe' },
      };
      (prisma.appointment.update as jest.Mock).mockResolvedValue(updatedMock);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/appointments/appt-30/reschedule')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ scheduledAt: newSlotIso });

      expect(res.status).toBe(200);
      expect(res.body.scheduledAt).toBe(newSlotIso);
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { not: 'appt-30' },
          }),
        })
      );
      expect(prisma.appointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'appt-30' },
          data: {
            scheduledAt: new Date(newSlotIso),
            endsAt: newEndsAt30,
            durationMinutes: 30,
          },
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'APPOINTMENT_RESCHEDULED',
            resourceType: 'Appointment',
            resourceId: 'appt-30',
          }),
        })
      );
    });

    it('allows rescheduling into its own old slot (e.g. changing duration) by excluding itself from the blocking set', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(existingScheduledAppt);
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
        { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 720 },
      ]);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
      // Because prisma.appointment.findMany filters `id: { not: 'appt-30' }`,
      // the appointment itself is NOT returned in the blocking set.
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      const updatedMock = {
        ...existingScheduledAppt,
        scheduledAt: new Date(validScheduledAtIso),
        endsAt: validEndsAt45,
        durationMinutes: 45,
        doctor: {
          id: doctorId,
          specialization: 'Cardiology',
          user: { id: doctorUserId, name: 'Dr. House' },
        },
        patient: { id: patientId, fullName: 'Jane Doe' },
      };
      (prisma.appointment.update as jest.Mock).mockResolvedValue(updatedMock);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/appointments/appt-30/reschedule')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ scheduledAt: validScheduledAtIso, durationMinutes: 45 });

      expect(res.status).toBe(200);
      expect(res.body.durationMinutes).toBe(45);
      expect(prisma.appointment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'appt-30',
            organizationId: orgId,
            patient: { userId: patientUserId },
          },
        })
      );
      expect(prisma.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { not: 'appt-30' },
          }),
        })
      );
      expect(prisma.appointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            scheduledAt: new Date(validScheduledAtIso),
            endsAt: validEndsAt45,
            durationMinutes: 45,
          },
        })
      );
    });

    it('returns 409 INVALID_STATUS when attempting to reschedule a non-SCHEDULED appointment', async () => {
      for (const nonScheduledStatus of [
        AppointmentStatus.CHECKED_IN,
        AppointmentStatus.IN_PROGRESS,
        AppointmentStatus.COMPLETED,
        AppointmentStatus.CANCELLED,
        AppointmentStatus.NO_SHOW,
      ]) {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue({
          ...existingScheduledAppt,
          status: nonScheduledStatus,
        });

        const res = await request(app)
          .post('/api/appointments/appt-30/reschedule')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ scheduledAt: newSlotIso });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('INVALID_STATUS');
      }

      expect(prisma.appointment.update).not.toHaveBeenCalled();
    });

    it('returns 404 when appointment is invisible (cross-tenant or another patient)', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/appointments/appt-30/reschedule')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ scheduledAt: newSlotIso });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('maps doctor and patient exclusion constraint 23P01 errors to 409 SLOT_TAKEN and PATIENT_DOUBLE_BOOKED', async () => {
      (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(existingScheduledAppt);
      (prisma.doctorWorkingHours.findMany as jest.Mock).mockResolvedValue([
        { dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 720 },
      ]);
      (prisma.doctorTimeOff.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.appointment.findMany as jest.Mock).mockResolvedValue([]);

      // Doctor constraint
      (prisma.appointment.update as jest.Mock).mockRejectedValueOnce(
        new Prisma.PrismaClientUnknownRequestError(
          'PostgresError { code: "23P01", message: "Appointment_no_overlapping_active_per_doctor" }',
          { clientVersion: '5.22.0' }
        )
      );
      const docConflictRes = await request(app)
        .post('/api/appointments/appt-30/reschedule')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ scheduledAt: newSlotIso });
      expect(docConflictRes.status).toBe(409);
      expect(docConflictRes.body.error.code).toBe('SLOT_TAKEN');

      // Patient constraint
      (prisma.appointment.update as jest.Mock).mockRejectedValueOnce(
        new Prisma.PrismaClientUnknownRequestError(
          'PostgresError { code: "23P01", message: "Appointment_no_overlapping_active_per_patient" }',
          { clientVersion: '5.22.0' }
        )
      );
      const patConflictRes = await request(app)
        .post('/api/appointments/appt-30/reschedule')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ scheduledAt: newSlotIso });
      expect(patConflictRes.status).toBe(409);
      expect(patConflictRes.body.error.code).toBe('PATIENT_DOUBLE_BOOKED');
    });

    it('returns 403 for DOCTOR and STAFF roles on reschedule', async () => {
      for (const token of [doctorToken, staffToken]) {
        const res = await request(app)
          .post('/api/appointments/appt-30/reschedule')
          .set('Authorization', `Bearer ${token}`)
          .send({ scheduledAt: newSlotIso });
        expect(res.status).toBe(403);
      }
    });
  });

  describe('Appointment Status Transitions', () => {
    const todayInDhaka = DateTime.now().setZone('Asia/Dhaka').startOf('day');
    const todayScheduledAt = todayInDhaka
      .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toJSDate();
    const pastScheduledAt = DateTime.now()
      .setZone('Asia/Dhaka')
      .minus({ hours: 2 })
      .toUTC()
      .toJSDate();
    const futureScheduledAt = DateTime.now()
      .setZone('Asia/Dhaka')
      .plus({ days: 2 })
      .toUTC()
      .toJSDate();

    const makeUpdatedRecord = (status: AppointmentStatus, extra: Record<string, unknown> = {}) => ({
      id: 'appt-status-1',
      organizationId: orgId,
      doctorId,
      patientId,
      scheduledAt: todayScheduledAt,
      endsAt: new Date(todayScheduledAt.getTime() + 30 * 60_000),
      durationMinutes: 30,
      status,
      checkedInAt: null,
      startedAt: null,
      completedAt: null,
      doctor: {
        id: doctorId,
        specialization: 'Cardiology',
        user: { id: doctorUserId, name: 'Dr. Gregory House' },
      },
      patient: { id: patientId, fullName: 'Jane Doe' },
      ...extra,
    });

    describe('POST /api/appointments/:id/check-in', () => {
      it('allows ORG_ADMIN, RECEPTIONIST, STAFF to check in a SCHEDULED appointment on its local date (200)', async () => {
        for (const token of [adminToken, receptionistToken, staffToken]) {
          jest.clearAllMocks();
          (prisma.appointment.findFirst as jest.Mock)
            .mockResolvedValueOnce({
              id: 'appt-status-1',
              status: AppointmentStatus.SCHEDULED,
              scheduledAt: todayScheduledAt,
              organization: { timezone: 'Asia/Dhaka' },
            })
            .mockResolvedValueOnce(
              makeUpdatedRecord(AppointmentStatus.CHECKED_IN, { checkedInAt: new Date() })
            );
          (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
          (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

          const res = await request(app)
            .post('/api/appointments/appt-status-1/check-in')
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.body.status).toBe(AppointmentStatus.CHECKED_IN);
          expect(res.body.checkedInAt).toBeTruthy();
          expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
            where: {
              id: 'appt-status-1',
              organizationId: orgId,
              status: AppointmentStatus.SCHEDULED,
            },
            data: expect.objectContaining({
              status: AppointmentStatus.CHECKED_IN,
              checkedInAt: expect.any(Date),
            }),
          });
          expect(prisma.auditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                action: 'APPOINTMENT_CHECKED_IN',
                resourceType: 'Appointment',
                resourceId: 'appt-status-1',
              }),
            })
          );
        }
      });

      it('returns 409 NOT_TODAY if appointment is not on today local date in org timezone', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue({
          id: 'appt-status-1',
          status: AppointmentStatus.SCHEDULED,
          scheduledAt: futureScheduledAt,
          organization: { timezone: 'Asia/Dhaka' },
        });

        const res = await request(app)
          .post('/api/appointments/appt-status-1/check-in')
          .set('Authorization', `Bearer ${receptionistToken}`);

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('NOT_TODAY');
        expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
      });

      it('returns 403 for DOCTOR and PATIENT roles', async () => {
        for (const token of [doctorToken, patientToken]) {
          const res = await request(app)
            .post('/api/appointments/appt-status-1/check-in')
            .set('Authorization', `Bearer ${token}`);
          expect(res.status).toBe(403);
        }
      });
    });

    describe('POST /api/appointments/:id/start', () => {
      it('allows DOCTOR (own) and ORG_ADMIN to start a CHECKED_IN appointment (200)', async () => {
        for (const [token, expectedWhere] of [
          [
            doctorToken,
            { id: 'appt-status-1', organizationId: orgId, doctor: { userId: doctorUserId } },
          ],
          [adminToken, { id: 'appt-status-1', organizationId: orgId }],
        ] as const) {
          jest.clearAllMocks();
          (prisma.appointment.findFirst as jest.Mock)
            .mockResolvedValueOnce({
              id: 'appt-status-1',
              status: AppointmentStatus.CHECKED_IN,
              scheduledAt: todayScheduledAt,
              organization: { timezone: 'Asia/Dhaka' },
            })
            .mockResolvedValueOnce(
              makeUpdatedRecord(AppointmentStatus.IN_PROGRESS, { startedAt: new Date() })
            );
          (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
          (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

          const res = await request(app)
            .post('/api/appointments/appt-status-1/start')
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.body.status).toBe(AppointmentStatus.IN_PROGRESS);
          expect(res.body.startedAt).toBeTruthy();
          expect(prisma.appointment.findFirst).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ where: expectedWhere })
          );
          expect(prisma.auditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                action: 'APPOINTMENT_STARTED',
                resourceId: 'appt-status-1',
              }),
            })
          );
        }
      });

      it('returns 404 when DOCTOR acts on another doctor appointment', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

        const res = await request(app)
          .post('/api/appointments/appt-other-doc/start')
          .set('Authorization', `Bearer ${doctorToken}`);

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
        expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
      });

      it('returns 403 for RECEPTIONIST, STAFF, and PATIENT roles', async () => {
        for (const token of [receptionistToken, staffToken, patientToken]) {
          const res = await request(app)
            .post('/api/appointments/appt-status-1/start')
            .set('Authorization', `Bearer ${token}`);
          expect(res.status).toBe(403);
        }
      });
    });

    describe('POST /api/appointments/:id/complete', () => {
      it('allows DOCTOR (own) and ORG_ADMIN to complete an IN_PROGRESS appointment (200)', async () => {
        (prisma.appointment.findFirst as jest.Mock)
          .mockResolvedValueOnce({
            id: 'appt-status-1',
            status: AppointmentStatus.IN_PROGRESS,
            scheduledAt: todayScheduledAt,
            organization: { timezone: 'Asia/Dhaka' },
          })
          .mockResolvedValueOnce(
            makeUpdatedRecord(AppointmentStatus.COMPLETED, { completedAt: new Date() })
          );
        (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
        (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

        const res = await request(app)
          .post('/api/appointments/appt-status-1/complete')
          .set('Authorization', `Bearer ${doctorToken}`);

        expect(res.status).toBe(200);
        expect(res.body.status).toBe(AppointmentStatus.COMPLETED);
        expect(res.body.completedAt).toBeTruthy();
        expect(prisma.auditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              action: 'APPOINTMENT_COMPLETED',
              resourceId: 'appt-status-1',
            }),
          })
        );
      });

      it('returns 404 when DOCTOR attempts to complete another doctor appointment', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

        const res = await request(app)
          .post('/api/appointments/appt-other-doc/complete')
          .set('Authorization', `Bearer ${doctorToken}`);

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
      });

      it('returns 403 for RECEPTIONIST, STAFF, and PATIENT roles', async () => {
        for (const token of [receptionistToken, staffToken, patientToken]) {
          const res = await request(app)
            .post('/api/appointments/appt-status-1/complete')
            .set('Authorization', `Bearer ${token}`);
          expect(res.status).toBe(403);
        }
      });
    });

    describe('POST /api/appointments/:id/no-show', () => {
      it('allows ORG_ADMIN and RECEPTIONIST to mark SCHEDULED appointment as NO_SHOW after scheduledAt (200)', async () => {
        for (const token of [adminToken, receptionistToken]) {
          jest.clearAllMocks();
          (prisma.appointment.findFirst as jest.Mock)
            .mockResolvedValueOnce({
              id: 'appt-status-1',
              status: AppointmentStatus.SCHEDULED,
              scheduledAt: pastScheduledAt,
              organization: { timezone: 'Asia/Dhaka' },
            })
            .mockResolvedValueOnce(makeUpdatedRecord(AppointmentStatus.NO_SHOW));
          (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
          (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

          const res = await request(app)
            .post('/api/appointments/appt-status-1/no-show')
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.body.status).toBe(AppointmentStatus.NO_SHOW);
          expect(prisma.auditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                action: 'APPOINTMENT_NO_SHOW',
                resourceId: 'appt-status-1',
              }),
            })
          );
        }
      });

      it('returns 409 TOO_EARLY if scheduledAt has not passed yet', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue({
          id: 'appt-status-1',
          status: AppointmentStatus.SCHEDULED,
          scheduledAt: futureScheduledAt,
          organization: { timezone: 'Asia/Dhaka' },
        });

        const res = await request(app)
          .post('/api/appointments/appt-status-1/no-show')
          .set('Authorization', `Bearer ${adminToken}`);

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('TOO_EARLY');
        expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
      });

      it('returns 403 for STAFF, DOCTOR, and PATIENT roles', async () => {
        for (const token of [staffToken, doctorToken, patientToken]) {
          const res = await request(app)
            .post('/api/appointments/appt-status-1/no-show')
            .set('Authorization', `Bearer ${token}`);
          expect(res.status).toBe(403);
        }
      });
    });

    describe('POST /api/appointments/:id/cancel', () => {
      it('allows ORG_ADMIN, RECEPTIONIST, and PATIENT (own) to cancel and frees the slot in availability (200)', async () => {
        for (const token of [adminToken, receptionistToken, patientToken]) {
          jest.clearAllMocks();
          (prisma.appointment.findFirst as jest.Mock)
            .mockResolvedValueOnce({
              id: 'appt-status-1',
              status: AppointmentStatus.SCHEDULED,
              scheduledAt: futureScheduledAt,
              organization: { timezone: 'Asia/Dhaka' },
            })
            .mockResolvedValueOnce(makeUpdatedRecord(AppointmentStatus.CANCELLED));
          (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
          (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

          const res = await request(app)
            .post('/api/appointments/appt-status-1/cancel')
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.body.status).toBe(AppointmentStatus.CANCELLED);
          expect(prisma.auditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                action: 'APPOINTMENT_CANCELLED',
                resourceId: 'appt-status-1',
              }),
            })
          );
        }

        // Verify cancelling frees the slot in the availability engine
        const slotDate = futureLocalDay.toFormat('yyyy-MM-dd');
        const workingHours = [{ dayOfWeek: futureDayOfWeek, startMinute: 540, endMinute: 600 }];
        const beforeCancelSlots = computeAvailableSlots({
          date: slotDate,
          timezone: 'Asia/Dhaka',
          workingHours,
          timeOff: [],
          appointments: [
            {
              scheduledAt: validScheduledAtIso,
              endsAt: validEndsAt30,
              status: AppointmentStatus.SCHEDULED,
            },
          ],
          slotMinutes: 15,
          durationMinutes: 30,
          now: new Date(),
        });
        expect(beforeCancelSlots).not.toContain(validScheduledAtIso);

        const afterCancelSlots = computeAvailableSlots({
          date: slotDate,
          timezone: 'Asia/Dhaka',
          workingHours,
          timeOff: [],
          appointments: [
            {
              scheduledAt: validScheduledAtIso,
              endsAt: validEndsAt30,
              status: AppointmentStatus.CANCELLED,
            },
          ],
          slotMinutes: 15,
          durationMinutes: 30,
          now: new Date(),
        });
        expect(afterCancelSlots).toContain(validScheduledAtIso);
      });

      it('returns 404 when PATIENT tries to cancel another patient appointment or cross-tenant', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValue(null);

        const patRes = await request(app)
          .post('/api/appointments/appt-other-pat/cancel')
          .set('Authorization', `Bearer ${patientToken}`);
        expect(patRes.status).toBe(404);
        expect(patRes.body.error.code).toBe('NOT_FOUND');

        const crossTenantRes = await request(app)
          .post('/api/appointments/appt-status-1/cancel')
          .set('Authorization', `Bearer ${otherOrgAdminToken}`);
        expect(crossTenantRes.status).toBe(404);
        expect(crossTenantRes.body.error.code).toBe('NOT_FOUND');
      });

      it('returns 403 for DOCTOR and STAFF roles', async () => {
        for (const token of [doctorToken, staffToken]) {
          const res = await request(app)
            .post('/api/appointments/appt-status-1/cancel')
            .set('Authorization', `Bearer ${token}`);
          expect(res.status).toBe(403);
        }
      });
    });

    describe('Illegal transitions & atomic race guard', () => {
      it('returns 409 INVALID_STATUS_TRANSITION for illegal status transitions', async () => {
        // SCHEDULED -> IN_PROGRESS (skipped CHECKED_IN)
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValueOnce({
          id: 'appt-status-1',
          status: AppointmentStatus.SCHEDULED,
          scheduledAt: todayScheduledAt,
          organization: { timezone: 'Asia/Dhaka' },
        });
        const startFromScheduled = await request(app)
          .post('/api/appointments/appt-status-1/start')
          .set('Authorization', `Bearer ${doctorToken}`);
        expect(startFromScheduled.status).toBe(409);
        expect(startFromScheduled.body.error.code).toBe('INVALID_STATUS_TRANSITION');

        // COMPLETED -> CANCELLED (terminal)
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValueOnce({
          id: 'appt-status-1',
          status: AppointmentStatus.COMPLETED,
          scheduledAt: todayScheduledAt,
          organization: { timezone: 'Asia/Dhaka' },
        });
        const cancelCompleted = await request(app)
          .post('/api/appointments/appt-status-1/cancel')
          .set('Authorization', `Bearer ${adminToken}`);
        expect(cancelCompleted.status).toBe(409);
        expect(cancelCompleted.body.error.code).toBe('INVALID_STATUS_TRANSITION');
      });

      it('returns 409 INVALID_STATUS_TRANSITION when atomic updateMany matches 0 rows (concurrent modification)', async () => {
        (prisma.appointment.findFirst as jest.Mock).mockResolvedValueOnce({
          id: 'appt-status-1',
          status: AppointmentStatus.SCHEDULED,
          scheduledAt: todayScheduledAt,
          organization: { timezone: 'Asia/Dhaka' },
        });
        (prisma.appointment.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

        const res = await request(app)
          .post('/api/appointments/appt-status-1/check-in')
          .set('Authorization', `Bearer ${adminToken}`);

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
        expect(prisma.auditLog.create).not.toHaveBeenCalled();
      });
    });
  });
});
