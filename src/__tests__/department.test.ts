import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import organizationRouter from '../routes/organization.routes';
import departmentRouter from '../routes/department.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { signAccessToken } from '../lib/jwt';
import { parsePagination } from '../lib/pagination';
import { logAudit } from '../lib/audit';

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    department: {
      create: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctor: {
      count: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
  },
}));

// Setup Express Test App
const app: Express = express();
app.use(express.json());
app.use('/', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/organizations', organizationRouter);
app.use('/api/departments', departmentRouter);
app.use(errorHandler);

describe('Department CRUD & Shared Helpers Tests', () => {
  const orgId = 'org-cuid-100';
  const otherOrgId = 'org-cuid-999';
  const adminId = 'user-admin-1';
  const doctorId = 'user-doctor-2';
  const receptionistId = 'user-receptionist-3';
  const staffId = 'user-staff-4';
  const patientId = 'user-patient-5';

  const adminToken = signAccessToken({
    userId: adminId,
    organizationId: orgId,
    role: Role.ORG_ADMIN,
  });

  const doctorToken = signAccessToken({
    userId: doctorId,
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

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Shared Helpers', () => {
    it('parsePagination should apply default page 1, limit 20 and calculate skip', () => {
      const result = parsePagination();
      expect(result).toEqual({ page: 1, limit: 20, skip: 0 });
    });

    it('parsePagination should parse query values and clamp max limit to 100', () => {
      const result = parsePagination({ page: '3', limit: '250' });
      expect(result).toEqual({ page: 3, limit: 100, skip: 200 });
    });

    it('parsePagination should handle invalid inputs gracefully', () => {
      const result = parsePagination({ page: '-5', limit: 'invalid' });
      expect(result).toEqual({ page: 1, limit: 20, skip: 0 });
    });

    it('logAudit should never throw an error into the request', async () => {
      (prisma.auditLog.create as jest.Mock).mockRejectedValue(new Error('Audit DB failure'));
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      await expect(
        logAudit({
          organizationId: orgId,
          userId: adminId,
          action: 'TEST_ACTION',
          resourceType: 'TestResource',
          resourceId: 'test-id',
        })
      ).resolves.toBeUndefined();

      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('POST /api/departments', () => {
    it('should allow ORG_ADMIN to create a department (201)', async () => {
      const mockDept = {
        id: 'dept-1',
        organizationId: orgId,
        name: 'Cardiology',
        createdAt: new Date(),
      };

      (prisma.department.create as jest.Mock).mockResolvedValue(mockDept);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Cardiology' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual(expect.objectContaining({ id: 'dept-1', name: 'Cardiology' }));
      expect(prisma.department.create).toHaveBeenCalledWith({
        data: {
          organizationId: orgId,
          name: 'Cardiology',
        },
      });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('should return 409 DEPARTMENT_EXISTS when department name already exists in org', async () => {
      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
        meta: { target: ['organizationId', 'name'] },
      });

      (prisma.department.create as jest.Mock).mockRejectedValue(p2002Error);

      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Cardiology' });

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Department with this name already exists in this organization',
        code: 'DEPARTMENT_EXISTS',
      });
    });

    it('should succeed with 201 even when logAudit fails during creation', async () => {
      const mockDept = {
        id: 'dept-audit-fail',
        organizationId: orgId,
        name: 'Radiology',
        createdAt: new Date(),
      };

      (prisma.department.create as jest.Mock).mockResolvedValue(mockDept);
      (prisma.auditLog.create as jest.Mock).mockRejectedValue(new Error('Audit DB down'));
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Radiology' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual(
        expect.objectContaining({ id: 'dept-audit-fail', name: 'Radiology' })
      );
      consoleSpy.mockRestore();
    });

    it('should return 403 Forbidden when DOCTOR tries to create department', async () => {
      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ name: 'Neurology' });

      expect(response.status).toBe(403);
    });

    it('should return 403 Forbidden when RECEPTIONIST tries to create department', async () => {
      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ name: 'Neurology' });

      expect(response.status).toBe(403);
    });

    it('should return 400 VALIDATION_ERROR on empty or invalid name', async () => {
      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: '' });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('should return 400 VALIDATION_ERROR when extra unknown fields are sent (.strict())', async () => {
      const response = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Pediatrics', organizationId: otherOrgId });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('GET /api/departments', () => {
    it('should return paginated departments scoped to caller org for DOCTOR and ORG_ADMIN', async () => {
      const depts = [
        { id: 'dept-1', organizationId: orgId, name: 'Cardiology', createdAt: new Date() },
        { id: 'dept-2', organizationId: orgId, name: 'Pediatrics', createdAt: new Date() },
      ];

      (prisma.department.count as jest.Mock).mockResolvedValue(2);
      (prisma.department.findMany as jest.Mock).mockResolvedValue(depts);

      const response = await request(app)
        .get('/api/departments?page=1&limit=10&search=Cardio')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(2);
      expect(response.body.meta).toEqual({ page: 1, limit: 10, total: 2 });
      expect(prisma.department.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: orgId,
          name: {
            contains: 'Cardio',
            mode: 'insensitive',
          },
        },
        skip: 0,
        take: 10,
        orderBy: { createdAt: 'desc' },
      });
    });

    it('should allow RECEPTIONIST and STAFF to list departments (200)', async () => {
      (prisma.department.count as jest.Mock).mockResolvedValue(0);
      (prisma.department.findMany as jest.Mock).mockResolvedValue([]);

      for (const token of [receptionistToken, staffToken]) {
        const response = await request(app)
          .get('/api/departments')
          .set('Authorization', `Bearer ${token}`);
        expect(response.status).toBe(200);
      }
    });

    it('should return 403 Forbidden for PATIENT role', async () => {
      const response = await request(app)
        .get('/api/departments')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(response.status).toBe(403);
    });
  });

  describe('GET /api/departments/:id', () => {
    it('should return department by id when it belongs to caller org', async () => {
      const mockDept = {
        id: 'dept-1',
        organizationId: orgId,
        name: 'Cardiology',
        createdAt: new Date(),
      };

      (prisma.department.findFirst as jest.Mock).mockResolvedValue(mockDept);

      const response = await request(app)
        .get('/api/departments/dept-1')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({ id: 'dept-1', name: 'Cardiology' }));
      expect(prisma.department.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'dept-1',
          organizationId: orgId,
        },
      });
    });

    it('should return 404 NOT_FOUND when department belongs to another tenant', async () => {
      (prisma.department.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .get('/api/departments/dept-other-org')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        message: 'Department not found',
        code: 'NOT_FOUND',
      });
    });
  });

  describe('PATCH /api/departments/:id', () => {
    it('should allow ORG_ADMIN to rename department (200)', async () => {
      const existingDept = {
        id: 'dept-1',
        organizationId: orgId,
        name: 'Cardio',
        createdAt: new Date(),
      };
      const updatedDept = { ...existingDept, name: 'Cardiology & Vascular' };

      (prisma.department.findFirst as jest.Mock).mockResolvedValue(existingDept);
      (prisma.department.update as jest.Mock).mockResolvedValue(updatedDept);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .patch('/api/departments/dept-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Cardiology & Vascular' });

      expect(response.status).toBe(200);
      expect(response.body.name).toBe('Cardiology & Vascular');
      expect(prisma.department.update).toHaveBeenCalledWith({
        where: { id: 'dept-1' },
        data: { name: 'Cardiology & Vascular' },
      });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('should return 409 DEPARTMENT_EXISTS when rename conflicts with another department', async () => {
      const existingDept = { id: 'dept-1', organizationId: orgId, name: 'Cardio' };
      (prisma.department.findFirst as jest.Mock).mockResolvedValue(existingDept);

      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
      });
      (prisma.department.update as jest.Mock).mockRejectedValue(p2002Error);

      const response = await request(app)
        .patch('/api/departments/dept-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Pediatrics' });

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Department with this name already exists in this organization',
        code: 'DEPARTMENT_EXISTS',
      });
    });

    it('should return 404 when renaming a department from another org', async () => {
      (prisma.department.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .patch('/api/departments/dept-foreign')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Renamed' });

      expect(response.status).toBe(404);
    });

    it('should return 403 when DOCTOR tries to rename department', async () => {
      const response = await request(app)
        .patch('/api/departments/dept-1')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ name: 'Renamed' });

      expect(response.status).toBe(403);
    });

    it('should return 403 when RECEPTIONIST tries to rename department', async () => {
      const response = await request(app)
        .patch('/api/departments/dept-1')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ name: 'Renamed' });

      expect(response.status).toBe(403);
    });

    it('should reject extra fields like organizationId in PATCH body (.strict()) with 400', async () => {
      const response = await request(app)
        .patch('/api/departments/dept-1')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Renamed', organizationId: otherOrgId });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('DELETE /api/departments/:id', () => {
    it('should allow ORG_ADMIN to delete department when no doctors reference it (204)', async () => {
      const existingDept = { id: 'dept-1', organizationId: orgId, name: 'Empty Dept' };

      (prisma.department.findFirst as jest.Mock).mockResolvedValue(existingDept);
      (prisma.doctor.count as jest.Mock).mockResolvedValue(0);
      (prisma.department.delete as jest.Mock).mockResolvedValue(existingDept);
      (prisma.auditLog.create as jest.Mock).mockResolvedValue({});

      const response = await request(app)
        .delete('/api/departments/dept-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(204);
      expect(prisma.department.delete).toHaveBeenCalledWith({ where: { id: 'dept-1' } });
      expect(prisma.auditLog.create).toHaveBeenCalled();
    });

    it('should return 409 DEPARTMENT_IN_USE if doctors reference the department', async () => {
      const existingDept = { id: 'dept-1', organizationId: orgId, name: 'Busy Dept' };

      (prisma.department.findFirst as jest.Mock).mockResolvedValue(existingDept);
      (prisma.doctor.count as jest.Mock).mockResolvedValue(3); // 3 doctors reference it

      const response = await request(app)
        .delete('/api/departments/dept-1')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Cannot delete department because it is currently assigned to one or more doctors',
        code: 'DEPARTMENT_IN_USE',
      });
      expect(prisma.department.delete).not.toHaveBeenCalled();
    });

    it('should return 404 when deleting department from another org', async () => {
      (prisma.department.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .delete('/api/departments/dept-foreign')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
    });

    it('should return 403 when DOCTOR tries to delete department', async () => {
      const response = await request(app)
        .delete('/api/departments/dept-1')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(403);
    });

    it('should return 403 when RECEPTIONIST tries to delete department', async () => {
      const response = await request(app)
        .delete('/api/departments/dept-1')
        .set('Authorization', `Bearer ${receptionistToken}`);

      expect(response.status).toBe(403);
    });

    it('should return 404 when org B admin tries to delete org A department (cross-tenant)', async () => {
      (prisma.department.findFirst as jest.Mock).mockResolvedValue(null);

      const response = await request(app)
        .delete('/api/departments/dept-1')
        .set('Authorization', `Bearer ${otherOrgAdminToken}`);

      expect(response.status).toBe(404);
      expect(prisma.department.findFirst).toHaveBeenCalledWith({
        where: { id: 'dept-1', organizationId: otherOrgId },
      });
    });
  });
});
