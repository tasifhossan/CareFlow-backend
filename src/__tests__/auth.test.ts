import request from 'supertest';
import express, { Express } from 'express';
import { Prisma, Role } from '@prisma/client';
import healthRouter from '../routes/health.routes';
import authRouter from '../routes/auth.routes';
import { errorHandler } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { hashPassword, hashToken } from '../lib/hash';
import { signAccessToken, signRefreshToken, verifyAccessToken } from '../lib/jwt';

// Mock Prisma client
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

describe('Authentication Flow Integration Tests', () => {
  const mockOrgId = 'org-cuid-123';
  const mockUserId = 'user-cuid-456';
  const mockEmail = 'doctor@careflow.com';
  const rawPassword = 'Password123!';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/auth/register', () => {
    it('should register a new user successfully with PATIENT role (201)', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({
        id: mockOrgId,
        name: 'CareFlow Hospital',
        slug: 'careflow-hospital',
      });

      const hashedPassword = await hashPassword(rawPassword);
      (prisma.user.create as jest.Mock).mockResolvedValue({
        id: mockUserId,
        organizationId: mockOrgId,
        email: mockEmail,
        passwordHash: hashedPassword,
        name: 'Jane Doe',
        role: Role.PATIENT,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const response = await request(app).post('/api/auth/register').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });

      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('message', 'User registered successfully');
      expect(response.body.user).toHaveProperty('id', mockUserId);
      expect(response.body.user).toHaveProperty('email', mockEmail);
      expect(response.body.user).toHaveProperty('role', Role.PATIENT);
      expect(response.body.user).not.toHaveProperty('passwordHash');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: mockOrgId,
          email: mockEmail,
          role: Role.PATIENT,
        }),
      });
    });

    it('should return 409 Conflict for duplicate email in the same organization', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({
        id: mockOrgId,
        name: 'CareFlow Hospital',
        slug: 'careflow-hospital',
      });

      const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
      });
      (prisma.user.create as jest.Mock).mockRejectedValue(p2002Error);

      const response = await request(app).post('/api/auth/register').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });

      expect(response.status).toBe(409);
      expect(response.body.error).toEqual({
        message: 'User with this email already exists in this organization',
        code: 'EMAIL_EXISTS',
      });
    });

    it('should reject registration with 400 when role is provided in request body', async () => {
      const response = await request(app).post('/api/auth/register').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
        role: 'SUPER_ADMIN',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('should reject registration with 400 when password exceeds 72 characters', async () => {
      const longPassword = 'a'.repeat(73);
      const response = await request(app).post('/api/auth/register').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: longPassword,
        name: 'Jane Doe',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    it('should register a new user by organizationSlug (lowercased) with PATIENT role (201)', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({
        id: mockOrgId,
      });

      const hashedPassword = await hashPassword(rawPassword);
      (prisma.user.create as jest.Mock).mockResolvedValue({
        id: mockUserId,
        organizationId: mockOrgId,
        email: mockEmail,
        passwordHash: hashedPassword,
        name: 'Jane Doe',
        role: Role.PATIENT,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const response = await request(app).post('/api/auth/register').send({
        organizationSlug: '  CareFlow-Hospital  ',
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });

      expect(response.status).toBe(201);
      expect(prisma.organization.findUnique).toHaveBeenCalledWith({
        where: { slug: 'careflow-hospital' },
        select: { id: true },
      });
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: mockOrgId,
          role: Role.PATIENT,
        }),
      });
    });

    it('should return 404 ORGANIZATION_NOT_FOUND when registering with unknown organizationSlug', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue(null);

      const response = await request(app).post('/api/auth/register').send({
        organizationSlug: 'nonexistent-clinic',
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });

      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        message: 'Organization not found',
        code: 'ORGANIZATION_NOT_FOUND',
      });
    });

    it('should return 400 VALIDATION_ERROR when both or neither organizationId/organizationSlug are sent on register', async () => {
      const bothRes = await request(app).post('/api/auth/register').send({
        organizationId: mockOrgId,
        organizationSlug: 'careflow-hospital',
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });
      expect(bothRes.status).toBe(400);
      expect(bothRes.body.error).toHaveProperty('code', 'VALIDATION_ERROR');

      const neitherRes = await request(app).post('/api/auth/register').send({
        email: mockEmail,
        password: rawPassword,
        name: 'Jane Doe',
      });
      expect(neitherRes.status).toBe(400);
      expect(neitherRes.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('POST /api/auth/login', () => {
    it('should log in successfully with valid credentials (200)', async () => {
      const hashedPassword = await hashPassword(rawPassword);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: mockUserId,
        organizationId: mockOrgId,
        email: mockEmail,
        passwordHash: hashedPassword,
        name: 'Dr. Sarah',
        role: 'DOCTOR',
      });

      (prisma.refreshToken.create as jest.Mock).mockResolvedValue({
        id: 'token-id-1',
        userId: mockUserId,
        tokenHash: 'hashed-refresh-token',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: new Date(),
        revokedAt: null,
      });

      const response = await request(app).post('/api/auth/login').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: rawPassword,
      });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('accessToken');
      expect(response.body).toHaveProperty('refreshToken');
      expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    });

    it('should return 401 Unauthorized for wrong password', async () => {
      const hashedPassword = await hashPassword(rawPassword);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: mockUserId,
        organizationId: mockOrgId,
        email: mockEmail,
        passwordHash: hashedPassword,
        role: 'DOCTOR',
      });

      const response = await request(app).post('/api/auth/login').send({
        organizationId: mockOrgId,
        email: mockEmail,
        password: 'WrongPassword!',
      });

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('should log in successfully by organizationSlug (lowercased) and embed organizationId in JWT (200)', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue({
        id: mockOrgId,
      });

      const hashedPassword = await hashPassword(rawPassword);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: mockUserId,
        organizationId: mockOrgId,
        email: mockEmail,
        passwordHash: hashedPassword,
        name: 'Dr. Sarah',
        role: Role.DOCTOR,
      });
      (prisma.refreshToken.create as jest.Mock).mockResolvedValue({
        id: 'token-id-2',
        userId: mockUserId,
        tokenHash: 'hashed-refresh-token',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: new Date(),
        revokedAt: null,
      });

      const response = await request(app).post('/api/auth/login').send({
        organizationSlug: '  CareFlow-Hospital  ',
        email: mockEmail,
        password: rawPassword,
      });

      expect(response.status).toBe(200);
      expect(prisma.organization.findUnique).toHaveBeenCalledWith({
        where: { slug: 'careflow-hospital' },
        select: { id: true },
      });
      const decoded = verifyAccessToken(response.body.accessToken);
      expect(decoded).toEqual(
        expect.objectContaining({
          userId: mockUserId,
          organizationId: mockOrgId,
          role: Role.DOCTOR,
        })
      );
    });

    it('should return the same 401 INVALID_CREDENTIALS for an unknown organizationSlug as for a wrong password', async () => {
      (prisma.organization.findUnique as jest.Mock).mockResolvedValue(null);

      const response = await request(app).post('/api/auth/login').send({
        organizationSlug: 'unknown-clinic',
        email: mockEmail,
        password: rawPassword,
      });

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('should return 400 VALIDATION_ERROR when both or neither organizationId/organizationSlug are sent on login', async () => {
      const bothRes = await request(app).post('/api/auth/login').send({
        organizationId: mockOrgId,
        organizationSlug: 'careflow-hospital',
        email: mockEmail,
        password: rawPassword,
      });
      expect(bothRes.status).toBe(400);
      expect(bothRes.body.error).toHaveProperty('code', 'VALIDATION_ERROR');

      const neitherRes = await request(app).post('/api/auth/login').send({
        email: mockEmail,
        password: rawPassword,
      });
      expect(neitherRes.status).toBe(400);
      expect(neitherRes.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('GET /api/auth/me (Authenticate Middleware)', () => {
    it('should reject request without Authorization header (401)', async () => {
      const response = await request(app).get('/api/auth/me');

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Authentication token missing or malformed',
        code: 'UNAUTHORIZED',
      });
    });

    it('should reject request with malformed or invalid token (401)', async () => {
      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer invalid.token.value');

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Invalid or expired authentication token',
        code: 'UNAUTHORIZED',
      });
    });

    it('should accept valid access token and return user payload (200)', async () => {
      const tokenPayload = {
        userId: mockUserId,
        organizationId: mockOrgId,
        role: 'DOCTOR',
      };
      const validAccessToken = signAccessToken(tokenPayload);

      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${validAccessToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(tokenPayload);
    });
  });

  describe('POST /api/auth/refresh & Rotation', () => {
    it('should successfully refresh tokens with token rotation (200)', async () => {
      const tokenPayload = {
        userId: mockUserId,
        organizationId: mockOrgId,
        role: 'DOCTOR',
      };
      const validRefreshToken = signRefreshToken(tokenPayload);
      const incomingHash = hashToken(validRefreshToken);

      (prisma.refreshToken.findUnique as jest.Mock).mockResolvedValue({
        id: 'token-row-1',
        userId: mockUserId,
        tokenHash: incomingHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        revokedAt: null,
      });

      (prisma.$transaction as jest.Mock).mockImplementation((operations) =>
        Promise.all(operations)
      );

      const response = await request(app).post('/api/auth/refresh').send({
        refreshToken: validRefreshToken,
      });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('accessToken');
      expect(response.body).toHaveProperty('refreshToken');
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'token-row-1' },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('should reject reuse of a revoked refresh token (401)', async () => {
      const tokenPayload = {
        userId: mockUserId,
        organizationId: mockOrgId,
        role: 'DOCTOR',
      };
      const validRefreshToken = signRefreshToken(tokenPayload);
      const incomingHash = hashToken(validRefreshToken);

      (prisma.refreshToken.findUnique as jest.Mock).mockResolvedValue({
        id: 'token-row-1',
        userId: mockUserId,
        tokenHash: incomingHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        revokedAt: new Date(Date.now() - 3600000), // Already revoked 1 hour ago
      });

      const response = await request(app).post('/api/auth/refresh').send({
        refreshToken: validRefreshToken,
      });

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Refresh token has been revoked',
        code: 'UNAUTHORIZED',
      });
    });
  });

  describe('POST /api/auth/logout', () => {
    it('should successfully revoke token on logout (204)', async () => {
      const tokenPayload = {
        userId: mockUserId,
        organizationId: mockOrgId,
        role: 'DOCTOR',
      };
      const validRefreshToken = signRefreshToken(tokenPayload);
      const incomingHash = hashToken(validRefreshToken);

      (prisma.refreshToken.findUnique as jest.Mock).mockResolvedValue({
        id: 'token-row-1',
        userId: mockUserId,
        tokenHash: incomingHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        revokedAt: null,
      });

      (prisma.refreshToken.update as jest.Mock).mockResolvedValue({});

      const response = await request(app).post('/api/auth/logout').send({
        refreshToken: validRefreshToken,
      });

      expect(response.status).toBe(204);
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'token-row-1' },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('should reject refresh attempts after logout (401)', async () => {
      const tokenPayload = {
        userId: mockUserId,
        organizationId: mockOrgId,
        role: 'DOCTOR',
      };
      const validRefreshToken = signRefreshToken(tokenPayload);
      const incomingHash = hashToken(validRefreshToken);

      // Simulate state after logout: revokedAt is set
      (prisma.refreshToken.findUnique as jest.Mock).mockResolvedValue({
        id: 'token-row-1',
        userId: mockUserId,
        tokenHash: incomingHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        revokedAt: new Date(),
      });

      const response = await request(app).post('/api/auth/refresh').send({
        refreshToken: validRefreshToken,
      });

      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({
        message: 'Refresh token has been revoked',
        code: 'UNAUTHORIZED',
      });
    });
  });
});
