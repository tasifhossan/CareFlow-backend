import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import organizationRouter from '../routes/organization.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { hashPassword } from '../lib/hash';

// Mock Prisma client
jest.mock('../lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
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

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/organizations/onboard', () => {
    it('should onboard organization and create first ORG_ADMIN (201)', async () => {
      const mockOrgId = 'org-cuid-999';
      const mockAdminId = 'user-cuid-888';
      const hashedPassword = await hashPassword(validPayload.adminPassword);

      (prisma.$transaction as jest.Mock).mockImplementation(async (callback) => {
        const txMock = {
          organization: {
            create: jest.fn().mockResolvedValue({
              id: mockOrgId,
              name: validPayload.organizationName,
              slug: validPayload.slug,
            }),
          },
          user: {
            create: jest.fn().mockResolvedValue({
              id: mockAdminId,
              organizationId: mockOrgId,
              email: validPayload.adminEmail.toLowerCase(),
              passwordHash: hashedPassword,
              name: validPayload.adminName,
              role: Role.ORG_ADMIN,
            }),
          },
        };
        return callback(txMock);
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
    });

    it('should return 409 Conflict when organization slug already exists', async () => {
      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
        meta: { target: ['slug'] },
      });

      (prisma.$transaction as jest.Mock).mockRejectedValue(p2002Error);

      const response = await request(app).post('/api/organizations/onboard').send(validPayload);

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'Organization with this slug already exists',
        code: 'SLUG_EXISTS',
      });
    });

    it('should return 400 Bad Request when slug is invalid (contains uppercase or special chars)', async () => {
      const response = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          slug: 'Invalid_Slug!',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('should return 400 Bad Request when extra unknown fields are supplied (.strict())', async () => {
      const response = await request(app)
        .post('/api/organizations/onboard')
        .send({
          ...validPayload,
          extraField: 'not-allowed',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });
});
