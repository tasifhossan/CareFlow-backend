import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { hashPassword } from '../lib/hash';
import { AppError } from '../middleware/errorHandler';
import { OnboardOrganizationInput } from '../validators/organization.validator';

// SUPER_ADMIN accounts are never created through the API (they will come from a seed script), and this public endpoint should get rate limiting in the production-hardening phase.
export const onboardOrganization = async (input: OnboardOrganizationInput) => {
  const hashedPassword = await hashPassword(input.adminPassword);
  const normalizedEmail = input.adminEmail.toLowerCase().trim();
  const normalizedSlug = input.slug.toLowerCase().trim();

  try {
    const result = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({
        data: {
          name: input.organizationName.trim(),
          slug: normalizedSlug,
          ...(input.timezone ? { timezone: input.timezone } : {}),
        },
      });

      const admin = await tx.user.create({
        data: {
          organizationId: organization.id,
          email: normalizedEmail,
          passwordHash: hashedPassword,
          name: input.adminName.trim(),
          role: Role.ORG_ADMIN,
        },
      });

      return {
        organization: {
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          timezone: organization.timezone,
        },
        admin: {
          id: admin.id,
          email: admin.email,
          name: admin.name,
          role: admin.role,
        },
      };
    });

    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError('Organization with this slug already exists', 409, 'SLUG_EXISTS');
    }
    throw error;
  }
};
