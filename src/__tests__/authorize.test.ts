import request from 'supertest';
import express, { Express, Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import { AppError, errorHandler } from '../middleware/errorHandler';
import { authorize } from '../middleware/authorize';
import { signAccessToken } from '../lib/jwt';

// Mock Prisma client to keep setup identical to existing tests
jest.mock('../lib/prisma', () => ({
  prisma: {
    organization: {
      findUnique: jest.fn(),
    },
    user: {
      create: jest.fn(),
      findUnique: jest.fn(),
    },
    refreshToken: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

// Setup Express Test App
const app: Express = express();
app.use(express.json());
app.use('/', healthRouter);
app.use('/api/auth', authRouter);
app.use(errorHandler);

describe('RBAC Authorization Middleware Tests', () => {
  const mockOrgId = 'org-cuid-123';
  const mockUserId = 'user-cuid-456';

  describe('GET /api/auth/admin-only Integration Tests', () => {
    it('should return 403 Forbidden when a DOCTOR attempts to access admin-only route', async () => {
      const doctorToken = signAccessToken({
        userId: mockUserId,
        organizationId: mockOrgId,
        role: Role.DOCTOR,
      });

      const response = await request(app)
        .get('/api/auth/admin-only')
        .set('Authorization', `Bearer ${doctorToken}`);

      expect(response.status).toBe(403);
      expect(response.body.error).toEqual({
        message: 'You do not have permission to perform this action',
        code: 'FORBIDDEN',
      });
    });

    it('should return 200 OK when an ORG_ADMIN accesses admin-only route', async () => {
      const orgAdminToken = signAccessToken({
        userId: mockUserId,
        organizationId: mockOrgId,
        role: Role.ORG_ADMIN,
      });

      const response = await request(app)
        .get('/api/auth/admin-only')
        .set('Authorization', `Bearer ${orgAdminToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'You have admin access' });
    });

    it('should return 200 OK when a SUPER_ADMIN accesses admin-only route', async () => {
      const superAdminToken = signAccessToken({
        userId: mockUserId,
        organizationId: mockOrgId,
        role: Role.SUPER_ADMIN,
      });

      const response = await request(app)
        .get('/api/auth/admin-only')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'You have admin access' });
    });

    it('should return 401 Unauthorized (not 500) when no Authorization header is provided', async () => {
      const response = await request(app).get('/api/auth/admin-only');

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Authentication token missing or malformed',
        code: 'UNAUTHORIZED',
      });
    });
  });

  describe('authorize Middleware Unit Test (Developer Error Case)', () => {
    it('should throw a 500 AppError when used without authenticate in front of it', () => {
      const req = {} as Request; // req.user is undefined
      const res = {} as Response;
      const next: NextFunction = jest.fn();

      const middleware = authorize(Role.SUPER_ADMIN, Role.ORG_ADMIN);

      try {
        middleware(req, res, next);
        fail('Expected authorize middleware to throw an error when req.user is missing');
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        const appError = error as AppError;
        expect(appError.statusCode).toBe(500);
        expect(appError.code).toBe('INTERNAL_SERVER_ERROR');
        expect(appError.message).toBe(
          'Authentication required before authorization. Ensure authenticate middleware is executed first.'
        );
        expect(next).not.toHaveBeenCalled();
      }
    });
  });
});
