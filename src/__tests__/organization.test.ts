import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import organizationRouter from '../routes/organization.routes';
import { errorHandler } from '../middleware/errorHandler';
import { hashPassword } from '../lib/hash';

// Mock transaction client
const mockTx = {
  organization: {
    create: jest.fn(),
  },
  user: {
    create: jest.fn(),
  },
};

// Mock Prisma client with $transaction executing callback against mocked client
jest.mock('../lib/prisma', () => ({
  prisma: {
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
app.use(errorHandler);

describe('Organization Onboarding Tests', () => {
  const validPayload = {
    organizationName: 'City General Clinic',
    slug: 'city-general',
    adminName: 'Dr. Jane Admin',
    adminEmail: 'admin@citygeneral.com',
    adminPassword: 'Password123!',
  };

  const mockOrgId = 'org-cuid-999';
  const mockAdminId = 'user-cuid-888';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/organizations/onboard', () => {
    it('successful onboarding returns 201 with organization and admin, and contains no passwordHash', async () => {
      const hashedPassword = await hashPassword(validPayload.adminPassword);

      mockTx.organization.create.mockResolvedValue({
        id: mockOrgId,
        name: validPayload.organizationName,
        slug: validPayload.slug,
      });

      mockTx.user.create.mockResolvedValue({
        id: mockAdminId,
        organizationId: mockOrgId,
        email: validPayload.adminEmail.toLowerCase(),
        passwordHash: hashedPassword,
        name: validPayload.adminName,
        role: Role.ORG_ADMIN,
      });

      const response = await request(app).post('/api/organizations/onboard').send(validPayload);

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        organization: {
          id: mockOrgId,
          name: validPayload.organizationName,
          slug: validPayload.slug,
        },
        admin: {
          id: mockAdminId,
          email: validPayload.adminEmail.toLowerCase(),
          name: validPayload.adminName,
          role: Role.ORG_ADMIN,
        },
      });
      expect(response.body).not.toHaveProperty('admin.passwordHash');
      expect(response.body).not.toHaveProperty('passwordHash');
    });

    it('the created admin has role ORG_ADMIN and the organizationId of the new organization', async () => {
      const hashedPassword = await hashPassword(validPayload.adminPassword);

      mockTx.organization.create.mockResolvedValue({
        id: mockOrgId,
        name: validPayload.organizationName,
        slug: validPayload.slug,
      });

      mockTx.user.create.mockResolvedValue({
        id: mockAdminId,
        organizationId: mockOrgId,
        email: validPayload.adminEmail.toLowerCase(),
        passwordHash: hashedPassword,
        name: validPayload.adminName,
        role: Role.ORG_ADMIN,
      });

      const response = await request(app).post('/api/organizations/onboard').send(validPayload);

      expect(response.status).toBe(201);
      expect(mockTx.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: mockOrgId,
          role: Role.ORG_ADMIN,
        }),
      });
      expect(response.body.admin.role).toBe(Role.ORG_ADMIN);
    });

    it('duplicate slug returns 409 SLUG_EXISTS', async () => {
      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
        meta: { target: ['slug'] },
      });

      mockTx.organization.create.mockRejectedValue(p2002Error);

      const response = await request(app).post('/api/organizations/onboard').send(validPayload);

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Organization with this slug already exists',
        code: 'SLUG_EXISTS',
      });
    });

    it('invalid slug (uppercase, spaces, too short) returns 400', async () => {
      // Slug with uppercase
      const resUppercase = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          slug: 'CITY-GENERAL',
        });
      expect(resUppercase.status).toBe(400);
      expect(resUppercase.body.error).toHaveProperty('code', 'VALIDATION_ERROR');

      // Slug with spaces
      const resSpaces = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          slug: 'city general',
        });
      expect(resSpaces.status).toBe(400);
      expect(resSpaces.body.error).toHaveProperty('code', 'VALIDATION_ERROR');

      // Slug too short (< 3 chars)
      const resTooShort = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          slug: 'cg',
        });
      expect(resTooShort.status).toBe(400);
      expect(resTooShort.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('accepts a valid optional IANA timezone and passes it to organization creation', async () => {
      const hashedPassword = await hashPassword(validPayload.adminPassword);

      mockTx.organization.create.mockResolvedValue({
        id: mockOrgId,
        name: validPayload.organizationName,
        slug: validPayload.slug,
        timezone: 'America/New_York',
      });

      mockTx.user.create.mockResolvedValue({
        id: mockAdminId,
        organizationId: mockOrgId,
        email: validPayload.adminEmail.toLowerCase(),
        passwordHash: hashedPassword,
        name: validPayload.adminName,
        role: Role.ORG_ADMIN,
      });

      const response = await request(app)
        .post('/api/organizations/onboard')
        .send({ ...validPayload, timezone: 'America/New_York' });

      expect(response.status).toBe(201);
      expect(mockTx.organization.create).toHaveBeenCalledWith({
        data: {
          name: validPayload.organizationName,
          slug: validPayload.slug,
          timezone: 'America/New_York',
        },
      });
      expect(response.body.organization.timezone).toBe('America/New_York');
    });

    it('rejects an invalid IANA timezone with 400 VALIDATION_ERROR', async () => {
      const response = await request(app)
        .post('/api/organizations/onboard')
        .send({ ...validPayload, timezone: 'Mars/Olympus_Mons' });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
      expect(mockTx.organization.create).not.toHaveBeenCalled();
    });

    it('a body with an extra field such as role returns 400', async () => {
      const response = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          role: 'SUPER_ADMIN',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('if user creation fails inside the transaction, the error propagates and no success response is sent', async () => {
      mockTx.organization.create.mockResolvedValue({
        id: mockOrgId,
        name: validPayload.organizationName,
        slug: validPayload.slug,
      });

      mockTx.user.create.mockRejectedValue(new Error('User creation database failure'));

      const response = await request(app).post('/api/organizations/onboard').send(validPayload);

      expect(response.status).toBe(500);
      expect(response.body).not.toHaveProperty('organization');
      expect(response.body).not.toHaveProperty('admin');
      expect(response.body.error).toHaveProperty('code', 'INTERNAL_SERVER_ERROR');
    });
  });
});
