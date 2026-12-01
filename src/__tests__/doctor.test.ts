import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import organizationRouter from '../routes/organization.routes';
import departmentRouter from '../routes/department.routes';
import doctorRouter from '../routes/doctor.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';

// Mock transaction client
const mockTx = {
  department: {
    findFirst: jest.fn(),
  },
  user: {
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  refreshToken: {
    deleteMany: jest.fn(),
  },
  doctor: {
    create: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  appointment: {
    count: jest.fn(),
  },
};

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    department: {
      findFirst: jest.fn(),
    },
    user: {
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctor: {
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
        return callback(mockTx);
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
app.use(errorHandler);

describe('Doctor CRUD Tests', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-999';
  const adminId = 'user-admin-1';
  const doctorUserId = 'user-doctor-2';
  const receptionistId = 'user-receptionist-3';
  const staffId = 'user-staff-4';
  const patientId = 'user-patient-5';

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
    userId: patientId,
    organizationId: orgId,
    role: Role.PATIENT,
  });

  const otherOrgAdminToken = signAccessToken({
    userId: 'user-other-admin',
    organizationId: otherOrgId,
    role: Role.ORG_ADMIN,
  });

  const validDoctorPayload = {
    name: 'Dr. Gregory House',
    email: 'ghouse@careflow.com',
    password: 'SuperSecurePassword123!',
    specialization: 'Diagnostic Medicine',
    departmentId: 'dept-cuid-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/doctors', () => {
    it('should allow ORG_ADMIN to create doctor in transaction (201)', async () => {
      const mockDept = { id: 'dept-cuid-1', organizationId: orgId, name: 'Diagnostics' };
      const mockCreatedUser = {
        id: 'user-cuid-house',
        organizationId: orgId,
        email: 'ghouse@careflow.com',
        name: 'Dr. Gregory House',
        role: Role.DOCTOR,
      };
      const mockCreatedDoctor = {
        id: 'doc-cuid-1',
        userId: mockCreatedUser.id,
        organizationId: orgId,
        departmentId: 'dept-cuid-1',
        specialization: 'Diagnostic Medicine',
        user: {
          id: mockCreatedUser.id,
          name: mockCreatedUser.name,
          email: mockCreatedUser.email,
          role: Role.DOCTOR,
        },
        department: {
          id: mockDept.id,
          name: mockDept.name,
        },
      };

      mockTx.department.findFirst.mockResolvedValue(mockDept);
      mockTx.user.create.mockResolvedValue(mockCreatedUser);
      mockTx.doctor.create.mockResolvedValue(mockCreatedDoctor);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validDoctorPayload);

      expect(response.status).toBe(201);
      expect(response.body).toEqual(
        expect.objectContaining({
          id: 'doc-cuid-1',
          specialization: 'Diagnostic Medicine',
        })
      );
      expect(response.body.user).toEqual({
        id: 'user-cuid-house',
        name: 'Dr. Gregory House',
        email: 'ghouse@careflow.com',
        role: Role.DOCTOR,
      });
      expect(response.body).not.toHaveProperty('passwordHash');
      expect(response.body.user).not.toHaveProperty('passwordHash');

      expect(mockTx.department.findFirst).toHaveBeenCalledWith({
        where: { id: 'dept-cuid-1', organizationId: orgId },
      });
      expect(mockTx.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: orgId,
          email: 'ghouse@careflow.com',
          name: 'Dr. Gregory House',
          role: Role.DOCTOR,
        }),
      });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('should return 404 DEPARTMENT_NOT_FOUND when departmentId is from another org or does not exist', async () => {
      mockTx.department.findFirst.mockResolvedValue(null);

      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validDoctorPayload);

      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        message: 'Department not found in this organization',
        code: 'DEPARTMENT_NOT_FOUND',
      });
    });

    it('should return 409 EMAIL_EXISTS when duplicate email in the org', async () => {
      mockTx.department.findFirst.mockResolvedValue({ id: 'dept-cuid-1', organizationId: orgId });

      const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
      });
      mockTx.user.create.mockRejectedValue(p2002);

      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validDoctorPayload);

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'User with this email already exists in this organization',
        code: 'EMAIL_EXISTS',
      });
    });

    it('should succeed with 201 even when logAudit fails during creation', async () => {
      const mockDept = { id: 'dept-cuid-1', organizationId: orgId, name: 'Diagnostics' };
      const mockCreatedUser = {
        id: 'user-cuid-audit-fail',
        organizationId: orgId,
        email: 'auditfail@careflow.com',
        name: 'Dr. Audit Fail',
        role: Role.DOCTOR,
      };
      const mockCreatedDoctor = {
        id: 'doc-cuid-audit-fail',
        userId: mockCreatedUser.id,
        organizationId: orgId,
        departmentId: 'dept-cuid-1',
        specialization: 'Neurology',
        user: {
          id: mockCreatedUser.id,
          name: mockCreatedUser.name,
          email: mockCreatedUser.email,
          role: Role.DOCTOR,
        },
        department: { id: mockDept.id, name: mockDept.name },
      };

      mockTx.department.findFirst.mockResolvedValue(mockDept);
      mockTx.user.create.mockResolvedValue(mockCreatedUser);
      mockTx.doctor.create.mockResolvedValue(mockCreatedDoctor);
      (prisma.auditLog.create as jest.Mock).mockRejectedValue(new Error('Audit DB failure'));
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ...validDoctorPayload, email: 'auditfail@careflow.com' });

      expect(response.status).toBe(201);
      expect(response.body.id).toBe('doc-cuid-audit-fail');
      consoleSpy.mockRestore();
    });

    it('should return 403 Forbidden when DOCTOR tries to create a doctor', async () => {
      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send(validDoctorPayload);

      expect(response.status).toBe(403);
    });

    it('should return 403 Forbidden when RECEPTIONIST tries to create a doctor', async () => {
      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send(validDoctorPayload);

      expect(response.status).toBe(403);
    });

    it('should reject extra fields like organizationId in body (.strict()) with 400', async () => {
      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ...validDoctorPayload, organizationId: otherOrgId });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('should return 400 VALIDATION_ERROR when password length is invalid', async () => {
      const response = await request(app)
        .post('/api/doctors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ...validDoctorPayload, password: 'short' });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('GET /api/doctors', () => {
    it('should return paginated doctors with user and department details for DOCTOR or ORG_ADMIN', async () => {
      const doctorsList = [
        {
          id: 'doc-1',
          userId: 'user-1',
          organizationId: orgId,
          departmentId: 'dept-1',
          specialization: 'Cardiology',
          user: { id: 'user-1', name: 'Dr. Smith', email: 'smith@careflow.com', role: Role.DOCTOR },
          department: { id: 'dept-1', name: 'Cardiology' },
        },
      ];

      (prisma.doctor.count as jest.Mock).mockResolvedValue(1);
      (prisma.doctor.findMany as jest.Mock).mockResolvedValue(doctorsList);

      const response = await request(app)
        .get('/api/doctors?page=1&limit=20&search=Smith&departmentId=dept-1')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.meta).toEqual({ page: 1, limit: 20, total: 1 });
      expect(prisma.doctor.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: orgId,
          departmentId: 'dept-1',
          OR: [
            {
              user: {
                name: {
                  contains: 'Smith',
                  mode: 'insensitive',
                },
              },
            },
            {
              specialization: {
                contains: 'Smith',
                mode: 'insensitive',
              },
            },
          ],
        },
        skip: 0,
        take: 20,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, name: true, email: true, role: true },
          },
          department: {
            select: { id: true, name: true },
          },
        },
      });
    });

    it('should allow RECEPTIONIST and STAFF to list doctors (200)', async () => {
      (prisma.doctor.count as jest.Mock).mockResolvedValue(0);
      (prisma.doctor.findMany as jest.Mock).mockResolvedValue([]);

      for (const token of [receptionistToken, staffToken]) {
        const response = await request(app)
          .get('/api/doctors')
          .set('Authorization', `Bearer ${token}`);
        expect(response.status).toBe(200);
      }
    });

    it('should return 403 Forbidden for PATIENT role', async () => {
      const response = await request(app)
        .get('/api/doctors')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(response.status).toBe(403);
    });
  });

  describe('GET /api/doctors/:id', () => {
    it('should return doctor details when in caller org', async () => {
      const mockDoctor = {
        id: 'doc-1',
        userId: 'user-1',
        organizationId: orgId,
        departmentId: 'dept-1',
        specialization: 'Neurology',
        user: { id: 'user-1', name: 'Dr. House', email: 'house@careflow.com', role: Role.DOCTOR },
        department: { id: 'dept-1', name: 'Neurology' },
      };

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(mockDoctor);

      const response = await request(app)
        .get('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(mockDoctor);
      expect(prisma.doctor.findFirst).toHaveBeenCalledWith({
        where: { id: 'doc-1', organizationId: orgId },
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
          department: { select: { id: true, name: true } },
        },
      });
    });

    it('should return 404 NOT_FOUND across tenants', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .get('/api/doctors/doc-other-tenant')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        message: 'Doctor not found',
        code: 'NOT_FOUND',
      });
    });
  });

  describe('PATCH /api/doctors/:id', () => {
    it('should allow ORG_ADMIN to update specialization, departmentId, and name (200)', async () => {
      const existingDoctor = {
        id: 'doc-1',
        userId: 'user-1',
        organizationId: orgId,
        departmentId: 'dept-1',
        specialization: 'General',
      };
      const updatedDoctor = {
        ...existingDoctor,
        departmentId: 'dept-2',
        specialization: 'Cardiology',
        user: {
          id: 'user-1',
          name: 'Dr. Renamed',
          email: 'doctor@careflow.com',
          role: Role.DOCTOR,
        },
        department: { id: 'dept-2', name: 'Cardiology' },
      };

      mockTx.doctor.findFirst.mockResolvedValue(existingDoctor);
      mockTx.department.findFirst.mockResolvedValue({ id: 'dept-2', organizationId: orgId });
      mockTx.user.update.mockResolvedValue({ id: 'user-1', name: 'Dr. Renamed' });
      mockTx.doctor.update.mockResolvedValue(updatedDoctor);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .patch('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Dr. Renamed',
          specialization: 'Cardiology',
          departmentId: 'dept-2',
        });

      expect(response.status).toBe(200);
      expect(response.body.specialization).toBe('Cardiology');
      expect(response.body.user.name).toBe('Dr. Renamed');
      expect(mockTx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { name: 'Dr. Renamed' },
      });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('should return 404 DEPARTMENT_NOT_FOUND when updating to department from another org', async () => {
      const existingDoctor = {
        id: 'doc-1',
        userId: 'user-1',
        organizationId: orgId,
        departmentId: 'dept-1',
      };

      mockTx.doctor.findFirst.mockResolvedValue(existingDoctor);
      mockTx.department.findFirst.mockResolvedValue(null);

      const response = await request(app)
        .patch('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ departmentId: 'dept-other-org' });

      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        message: 'Department not found in this organization',
        code: 'DEPARTMENT_NOT_FOUND',
      });
    });

    it('should return 404 when updating doctor from another org', async () => {
      mockTx.doctor.findFirst.mockResolvedValue(null);

      const response = await request(app)
        .patch('/api/doctors/doc-foreign')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ specialization: 'Pediatrics' });

      expect(response.status).toBe(404);
    });

    it('should return 403 when DOCTOR tries to update a doctor profile', async () => {
      const response = await request(app)
        .patch('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ specialization: 'Neurology' });

      expect(response.status).toBe(403);
    });

    it('should return 403 when RECEPTIONIST tries to update a doctor profile', async () => {
      const response = await request(app)
        .patch('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ specialization: 'Neurology' });

      expect(response.status).toBe(403);
    });

    it('should reject extra fields like organizationId in PATCH body (.strict()) with 400', async () => {
      const response = await request(app)
        .patch('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ specialization: 'Neurology', organizationId: otherOrgId });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('DELETE /api/doctors/:id', () => {
    it('should allow ORG_ADMIN to delete doctor and user when no appointments exist (204)', async () => {
      const existingDoctor = {
        id: 'doc-1',
        userId: 'user-1',
        organizationId: orgId,
      };

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(existingDoctor);
      (prisma.appointment.count as jest.Mock).mockResolvedValue(0);
      mockTx.refreshToken.deleteMany.mockResolvedValue({ count: 1 });
      mockTx.doctor.delete.mockResolvedValue(existingDoctor);
      mockTx.user.delete.mockResolvedValue({ id: 'user-1' });
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .delete('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(204);
      expect(mockTx.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
      expect(mockTx.doctor.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
      expect(mockTx.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('regression: should clean up refresh tokens before deleting user and preserve AuditLog via nullable SetNull FK', async () => {
      const existingDoctor = {
        id: 'doc-fk-1',
        userId: 'user-fk-1',
        organizationId: orgId,
      };

      const callOrder: string[] = [];
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(existingDoctor);
      (prisma.appointment.count as jest.Mock).mockResolvedValue(0);
      mockTx.refreshToken.deleteMany.mockImplementation(async () => {
        callOrder.push('refreshToken.deleteMany');
        return { count: 2 };
      });
      mockTx.doctor.delete.mockImplementation(async () => {
        callOrder.push('doctor.delete');
        return existingDoctor;
      });
      mockTx.user.delete.mockImplementation(async () => {
        callOrder.push('user.delete');
        return { id: 'user-fk-1' };
      });
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .delete('/api/doctors/doc-fk-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(204);
      expect(callOrder).toEqual(['refreshToken.deleteMany', 'doctor.delete', 'user.delete']);

      // Verify schema FK rules so AuditLog history survives user deletion without FK violations
      const auditLogModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'AuditLog');
      const userIdField = auditLogModel?.fields.find((f) => f.name === 'userId');
      const userRelationField = auditLogModel?.fields.find((f) => f.name === 'user');

      expect(userIdField?.isRequired).toBe(false);
      expect(userRelationField?.isRequired).toBe(false);
      expect(userRelationField?.relationOnDelete).toBe('SetNull');
    });

    it('should return 409 DOCTOR_HAS_APPOINTMENTS if appointments reference the doctor', async () => {
      const existingDoctor = { id: 'doc-1', userId: 'user-1', organizationId: orgId };

      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(existingDoctor);
      (prisma.appointment.count as jest.Mock).mockResolvedValue(2); // 2 appointments exist

      const response = await request(app)
        .delete('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Cannot delete doctor because there are associated appointments',
        code: 'DOCTOR_HAS_APPOINTMENTS',
      });
      expect(mockTx.doctor.delete).not.toHaveBeenCalled();
    });

    it('should return 404 when deleting doctor from another org', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .delete('/api/doctors/doc-foreign')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
    });

    it('should return 403 when DOCTOR tries to delete a doctor', async () => {
      const response = await request(app)
        .delete('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(403);
    });

    it('should return 403 when RECEPTIONIST tries to delete a doctor', async () => {
      const response = await request(app)
        .delete('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${receptionistToken}`);

      expect(response.status).toBe(403);
    });

    it('should return 404 when org B admin tries to delete org A doctor (cross-tenant)', async () => {
      (prisma.doctor.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .delete('/api/doctors/doc-1')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(response.status).toBe(404);
      expect(prisma.doctor.findFirst).toHaveBeenCalledWith({
        where: { id: 'doc-1', organizationId: otherOrgId },
      });
    });
  });
});
