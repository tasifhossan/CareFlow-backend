import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import organizationRouter from '../routes/organization.routes';
import departmentRouter from '../routes/department.routes';
import doctorRouter from '../routes/doctor.routes';
import patientRouter from '../routes/patient.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    patient: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    appointment: {
      count: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn(async (callback) => {
      if (typeof callback === 'function') {
        return callback(prisma);
      }
      return Promise.all(callback);
    }),
  },
}));

// Setup Express Test App
const app: Express = express();
app.use(express.json());
app.use('/', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/organizations', organizationRouter);
app.use('/api/departments', departmentRouter);
app.use('/api/doctors', doctorRouter);
app.use('/api/patients', patientRouter);
app.use(errorHandler);

describe('Patient CRUD Tests', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-200';
  const adminId = 'user-admin-1';
  const receptionistId = 'user-recep-1';
  const doctorId = 'user-doc-1';
  const staffId = 'user-staff-1';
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
    userId: doctorId,
    organizationId: orgId,
    role: Role.DOCTOR,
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
    userId: 'user-admin-other',
    organizationId: otherOrgId,
    role: Role.ORG_ADMIN,
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/patients', () => {
    const validPatientPayload = {
      fullName: 'John Doe',
      dateOfBirth: '1990-05-15',
      phone: '+1234567890',
      bloodGroup: 'O+',
    };

    it('should create a walk-in patient with userId: null (ORG_ADMIN)', async () => {
      const mockCreated = {
        id: 'patient-1',
        userId: null,
        organizationId: orgId,
        fullName: 'John Doe',
        dateOfBirth: new Date('1990-05-15'),
        phone: '+1234567890',
        bloodGroup: 'O+',
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPatientPayload);

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('patient-1');
      expect(res.body.fullName).toBe('John Doe');
      expect(res.body.userId).toBeNull();
      expect(prisma.patient.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: null,
            fullName: 'John Doe',
            phone: '+1234567890',
            bloodGroup: 'O+',
          }),
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: adminId,
            action: 'PATIENT_CREATED',
            resourceType: 'Patient',
            resourceId: 'patient-1',
          }),
        })
      );
    });

    it('should allow RECEPTIONIST to create patient', async () => {
      const mockCreated = {
        id: 'patient-2',
        userId: null,
        organizationId: orgId,
        fullName: 'Jane Doe',
        dateOfBirth: new Date('1995-02-10'),
        phone: '+1987654321',
        bloodGroup: null,
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          fullName: 'Jane Doe',
          dateOfBirth: '1995-02-10',
          phone: '+1987654321',
        });

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('patient-2');
    });

    it('should succeed with 201 even when logAudit fails during creation', async () => {
      const mockCreated = {
        id: 'patient-audit-fail',
        userId: null,
        organizationId: orgId,
        fullName: 'Audit Fail Patient',
        dateOfBirth: new Date('1990-01-01'),
        phone: '+1112223334',
        bloodGroup: null,
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockRejectedValue(new Error('Audit DB down'));
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPatientPayload);

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('patient-audit-fail');
      consoleSpy.mockRestore();
    });

    it('should reject future date of birth with 400', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...validPatientPayload,
          dateOfBirth: futureDate.toISOString().split('T')[0],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('Date of birth cannot be in the future');
    });

    it('should reject extra fields in body (.strict()) with 400', async () => {
      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...validPatientPayload,
          role: 'ADMIN',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should reject missing required fields with 400', async () => {
      const res = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          fullName: 'John Doe',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should return 403 for DOCTOR or PATIENT', async () => {
      const res1 = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send(validPatientPayload);
      expect(res1.status).toBe(403);

      const res2 = await request(app)
        .post('/api/patients')
        .set('Authorization', `Bearer ${patientToken}`)
        .send(validPatientPayload);
      expect(res2.status).toBe(403);
    });

    it('should return 401 if unauthenticated', async () => {
      const res = await request(app).post('/api/patients').send(validPatientPayload);
      expect(res.status).toBe(401);
    });
  });

  describe('GET /api/patients', () => {
    it('should return paginated list of patients', async () => {
      const mockPatients = [
        {
          id: 'patient-1',
          fullName: 'John Doe',
          phone: '+1234567890',
          organizationId: orgId,
          dateOfBirth: new Date('1990-05-15'),
          bloodGroup: 'O+',
          createdAt: new Date(),
          user: null,
        },
      ];

      (prisma.patient.count as jest.Mock).mockResolvedValue(1);
      (prisma.patient.findMany as jest.Mock).mockResolvedValue(mockPatients);

      const res = await request(app)
        .get('/api/patients?page=1&limit=10')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta).toEqual({
        page: 1,
        limit: 10,
        total: 1,
      });
      expect(prisma.patient.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: orgId },
          skip: 0,
          take: 10,
        })
      );
    });

    it('should support search by fullName or phone', async () => {
      (prisma.patient.count as jest.Mock).mockResolvedValue(0);
      (prisma.patient.findMany as jest.Mock).mockResolvedValue([]);

      await request(app)
        .get('/api/patients?search=John')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(prisma.patient.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: orgId,
            OR: [
              { fullName: { contains: 'John', mode: 'insensitive' } },
              { phone: { contains: 'John', mode: 'insensitive' } },
            ],
          },
        })
      );
    });

    it('should allow ORG_ADMIN, DOCTOR, RECEPTIONIST, STAFF', async () => {
      (prisma.patient.count as jest.Mock).mockResolvedValue(0);
      (prisma.patient.findMany as jest.Mock).mockResolvedValue([]);

      for (const token of [adminToken, doctorToken, receptionistToken, staffToken]) {
        const res = await request(app).get('/api/patients').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
      }
    });

    it('should reject PATIENT role with 403', async () => {
      const res = await request(app)
        .get('/api/patients')
        .set('Authorization', `Bearer ${patientToken}`);
      expect(res.status).toBe(403);
    });
  });

  describe('POST /api/patients/me', () => {
    const validSelfPayload = {
      fullName: 'Self Registered Patient',
      dateOfBirth: '1992-08-20',
      phone: '+1555666777',
      bloodGroup: 'A+',
    };

    it('creates a patient profile linked to req.user.userId in caller org and logs PATIENT_PROFILE_CREATED (201)', async () => {
      const mockCreated = {
        id: 'patient-me-1',
        userId: patientUserId,
        organizationId: orgId,
        fullName: 'Self Registered Patient',
        dateOfBirth: new Date('1992-08-20'),
        phone: '+1555666777',
        bloodGroup: 'A+',
        createdAt: new Date(),
        user: {
          id: patientUserId,
          name: 'Self Patient',
          email: 'patient@example.com',
          role: Role.PATIENT,
        },
      };

      (prisma.patient.create as jest.Mock).mockResolvedValue(mockCreated);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send(validSelfPayload);

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('patient-me-1');
      expect(res.body.userId).toBe(patientUserId);
      expect(res.body.organizationId).toBe(orgId);
      expect(prisma.patient.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            organizationId: orgId,
            userId: patientUserId,
            fullName: 'Self Registered Patient',
            dateOfBirth: new Date('1992-08-20'),
            phone: '+1555666777',
            bloodGroup: 'A+',
          },
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: patientUserId,
            action: 'PATIENT_PROFILE_CREATED',
            resourceType: 'Patient',
            resourceId: 'patient-me-1',
          }),
        })
      );
    });

    it('returns 409 PATIENT_PROFILE_EXISTS when the user already has a patient profile (P2002 on userId)', async () => {
      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
        meta: { target: ['userId'] },
      });

      (prisma.patient.create as jest.Mock).mockRejectedValue(p2002Error);

      const res = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send(validSelfPayload);

      expect(res.status).toBe(409);
      expect(res.body.error).toEqual({
        message: 'Patient profile already exists for this user',
        code: 'PATIENT_PROFILE_EXISTS',
      });
    });

    it('returns 403 for non-PATIENT roles (ORG_ADMIN, DOCTOR, RECEPTIONIST, STAFF)', async () => {
      for (const token of [adminToken, doctorToken, receptionistToken, staffToken]) {
        const res = await request(app)
          .post('/api/patients/me')
          .set('Authorization', `Bearer ${token}`)
          .send(validSelfPayload);
        expect(res.status).toBe(403);
      }
      expect(prisma.patient.create).not.toHaveBeenCalled();
    });

    it('returns 401 when unauthenticated', async () => {
      const res = await request(app).post('/api/patients/me').send(validSelfPayload);
      expect(res.status).toBe(401);
    });

    it('returns 400 VALIDATION_ERROR for future dateOfBirth, invalid dateOfBirth, or missing fields', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const futureRes = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          ...validSelfPayload,
          dateOfBirth: futureDate.toISOString().split('T')[0],
        });
      expect(futureRes.status).toBe(400);
      expect(futureRes.body.error.code).toBe('VALIDATION_ERROR');

      const invalidDateRes = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          ...validSelfPayload,
          dateOfBirth: 'not-a-date',
        });
      expect(invalidDateRes.status).toBe(400);
      expect(invalidDateRes.body.error.code).toBe('VALIDATION_ERROR');

      const missingRes = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ fullName: 'Only Name' });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('ensures organizationId comes only from the token (rejects organizationId/userId in body via strict Zod)', async () => {
      const resWithOrg = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          ...validSelfPayload,
          organizationId: otherOrgId,
        });
      expect(resWithOrg.status).toBe(400);
      expect(resWithOrg.body.error.code).toBe('VALIDATION_ERROR');

      const resWithUser = await request(app)
        .post('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          ...validSelfPayload,
          userId: 'someone-else',
        });
      expect(resWithUser.status).toBe(400);
      expect(resWithUser.body.error.code).toBe('VALIDATION_ERROR');

      expect(prisma.patient.create).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/patients/me', () => {
    it('should return patient profile linked to caller userId (PATIENT)', async () => {
      const mockPatient = {
        id: 'patient-me-id',
        userId: patientUserId,
        organizationId: orgId,
        fullName: 'Self Patient',
        dateOfBirth: new Date('1992-08-20'),
        phone: '+1555666777',
        bloodGroup: 'A+',
        createdAt: new Date(),
        user: {
          id: patientUserId,
          name: 'Self Patient',
          email: 'patient@example.com',
          role: Role.PATIENT,
        },
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(mockPatient);

      const res = await request(app)
        .get('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('patient-me-id');
      expect(res.body.userId).toBe(patientUserId);
      expect(prisma.patient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: patientUserId,
            organizationId: orgId,
          },
        })
      );
    });

    it('should return 404 if patient profile does not exist for the patient user', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('should return 403 for non-PATIENT roles calling /me', async () => {
      const res = await request(app)
        .get('/api/patients/me')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(403);
    });

    it('should verify /me route is NOT shadowed by /:id', async () => {
      // If /me were shadowed by /:id, a PATIENT calling /me would hit authorize(ORG_ADMIN, DOCTOR, RECEPTIONIST, STAFF)
      // and get 403, OR it would query findFirst with { id: 'me' }.
      // Here we verify it correctly queries { userId: patientUserId } and returns 200.
      const mockPatient = {
        id: 'patient-me-id',
        userId: patientUserId,
        organizationId: orgId,
        fullName: 'Self Patient',
        dateOfBirth: new Date('1992-08-20'),
        phone: '+1555666777',
        bloodGroup: 'A+',
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(mockPatient);

      const res = await request(app)
        .get('/api/patients/me')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(prisma.patient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: patientUserId,
            organizationId: orgId,
          },
        })
      );
    });
  });

  describe('GET /api/patients/:id', () => {
    it('should return patient and log VIEW audit for authorized staff', async () => {
      const mockPatient = {
        id: 'patient-123',
        userId: null,
        organizationId: orgId,
        fullName: 'Jane Patient',
        dateOfBirth: new Date('1985-04-12'),
        phone: '+1444333222',
        bloodGroup: 'B-',
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(mockPatient);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .get('/api/patients/patient-123')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('patient-123');
      expect(prisma.patient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'patient-123',
            organizationId: orgId,
          },
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: orgId,
            userId: doctorId,
            action: 'VIEW',
            resourceType: 'Patient',
            resourceId: 'patient-123',
          }),
        })
      );
    });

    it('should return 404 across tenants', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get('/api/patients/patient-123')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(prisma.patient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'patient-123',
            organizationId: otherOrgId,
          },
        })
      );
    });

    it('should return 403 for PATIENT role', async () => {
      const res = await request(app)
        .get('/api/patients/patient-123')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(403);
    });
  });

  describe('PATCH /api/patients/:id', () => {
    it('should update patient details (ORG_ADMIN)', async () => {
      const existingPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'Old Name',
        phone: '+1111111111',
      };
      const updatedPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'Updated Name',
        phone: '+9999999999',
        dateOfBirth: new Date('1990-01-01'),
        bloodGroup: 'AB+',
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(existingPatient);
      (prisma.patient.update as jest.Mock).mockResolvedValue(updatedPatient);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          fullName: 'Updated Name',
          phone: '+9999999999',
          bloodGroup: 'AB+',
        });

      expect(res.status).toBe(200);
      expect(res.body.fullName).toBe('Updated Name');
      expect(prisma.patient.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'patient-1' },
          data: expect.objectContaining({
            fullName: 'Updated Name',
            phone: '+9999999999',
            bloodGroup: 'AB+',
          }),
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'PATIENT_UPDATED',
            resourceType: 'Patient',
            resourceId: 'patient-1',
          }),
        })
      );
    });

    it('should allow RECEPTIONIST to update patient', async () => {
      const existingPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'Old Name',
      };
      const updatedPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'New Phone Added',
        phone: '+1231231234',
        createdAt: new Date(),
        user: null,
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(existingPatient);
      (prisma.patient.update as jest.Mock).mockResolvedValue(updatedPatient);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ phone: '+1231231234' });

      expect(res.status).toBe(200);
    });

    it('should return 400 if body is empty', async () => {
      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should return 400 if dateOfBirth is in the future', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ dateOfBirth: futureDate.toISOString().split('T')[0] });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should reject extra fields like organizationId in PATCH body (.strict()) with 400', async () => {
      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ fullName: 'New Name', organizationId: otherOrgId });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should return 404 across tenants', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`)
        .send({ fullName: 'Other Org Patient' });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('should return 403 for DOCTOR role', async () => {
      const res = await request(app)
        .patch('/api/patients/patient-1')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ fullName: 'Doctor Update Attempt' });

      expect(res.status).toBe(403);
    });
  });

  describe('DELETE /api/patients/:id', () => {
    it('should delete patient with 204 if no appointments exist (ORG_ADMIN)', async () => {
      const existingPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'To Delete',
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(existingPatient);
      (prisma.appointment.count as jest.Mock).mockResolvedValue(0);
      (prisma.patient.delete as jest.Mock).mockResolvedValue(existingPatient);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const res = await request(app)
        .delete('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(204);
      expect(prisma.patient.delete).toHaveBeenCalledWith({
        where: { id: 'patient-1' },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'PATIENT_DELETED',
            resourceType: 'Patient',
            resourceId: 'patient-1',
          }),
        })
      );
    });

    it('should return 409 PATIENT_HAS_APPOINTMENTS if appointments exist', async () => {
      const existingPatient = {
        id: 'patient-1',
        organizationId: orgId,
        fullName: 'Has Appointments',
      };

      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(existingPatient);
      (prisma.appointment.count as jest.Mock).mockResolvedValue(3);

      const res = await request(app)
        .delete('/api/patients/patient-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PATIENT_HAS_APPOINTMENTS');
      expect(prisma.patient.delete).not.toHaveBeenCalled();
    });

    it('should return 404 across tenants', async () => {
      (prisma.patient.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .delete('/api/patients/patient-1')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('should return 403 for RECEPTIONIST, DOCTOR, STAFF, PATIENT', async () => {
      for (const token of [receptionistToken, doctorToken, staffToken, patientToken]) {
        const res = await request(app)
          .delete('/api/patients/patient-1')
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(403);
      }
    });
  });
});
