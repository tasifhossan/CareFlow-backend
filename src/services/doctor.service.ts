import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { hashPassword } from '../lib/hash';
import { logAudit } from '../lib/audit';
import { buildPaginatedResponse, PaginatedResponse } from '../lib/pagination';
import { AppError } from '../middleware/errorHandler';

export interface CreateDoctorParams {
  organizationId: string;
  adminUserId: string;
  name: string;
  email: string;
  password: string;
  specialization: string;
  departmentId: string;
}

export interface GetDoctorsParams {
  organizationId: string;
  departmentId?: string;
  search?: string;
  page: number;
  limit: number;
  skip: number;
}

export interface GetDoctorByIdParams {
  organizationId: string;
  id: string;
}

export interface UpdateDoctorParams {
  organizationId: string;
  adminUserId: string;
  id: string;
  name?: string;
  specialization?: string;
  departmentId?: string;
}

export interface DeleteDoctorParams {
  organizationId: string;
  adminUserId: string;
  id: string;
}

export const createDoctor = async (params: CreateDoctorParams) => {
  const hashedPassword = await hashPassword(params.password);
  const normalizedEmail = params.email.toLowerCase().trim();

  try {
    const doctor = await prisma.$transaction(async (tx) => {
      const department = await tx.department.findFirst({
        where: {
          id: params.departmentId,
          organizationId: params.organizationId,
        },
      });

      if (!department) {
        throw new AppError(
          'Department not found in this organization',
          404,
          'DEPARTMENT_NOT_FOUND'
        );
      }

      const user = await tx.user.create({
        data: {
          organizationId: params.organizationId,
          email: normalizedEmail,
          passwordHash: hashedPassword,
          name: params.name.trim(),
          role: Role.DOCTOR,
        },
      });

      const newDoctor = await tx.doctor.create({
        data: {
          userId: user.id,
          organizationId: params.organizationId,
          departmentId: params.departmentId,
          specialization: params.specialization.trim(),
        },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
            },
          },
          department: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      return newDoctor;
    });

    await logAudit({
      organizationId: params.organizationId,
      userId: params.adminUserId,
      action: 'DOCTOR_CREATED',
      resourceType: 'Doctor',
      resourceId: doctor.id,
      metadata: {
        doctorId: doctor.id,
        userId: doctor.userId,
        departmentId: params.departmentId,
        specialization: doctor.specialization,
      },
    });

    return doctor;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(
        'User with this email already exists in this organization',
        409,
        'EMAIL_EXISTS'
      );
    }
    throw error;
  }
};

export const getDoctors = async (params: GetDoctorsParams): Promise<PaginatedResponse<unknown>> => {
  const where: Prisma.DoctorWhereInput = {
    organizationId: params.organizationId,
    ...(params.departmentId ? { departmentId: params.departmentId } : {}),
    ...(params.search
      ? {
          OR: [
            {
              user: {
                name: {
                  contains: params.search,
                  mode: 'insensitive',
                },
              },
            },
            {
              specialization: {
                contains: params.search,
                mode: 'insensitive',
              },
            },
          ],
        }
      : {}),
  };

  const [total, doctors] = await Promise.all([
    prisma.doctor.count({ where }),
    prisma.doctor.findMany({
      where,
      skip: params.skip,
      take: params.limit,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        },
        department: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    }),
  ]);

  return buildPaginatedResponse(doctors, total, params.page, params.limit);
};

export const getDoctorById = async (params: GetDoctorByIdParams) => {
  const doctor = await prisma.doctor.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
        },
      },
      department: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  });

  if (!doctor) {
    throw new AppError('Doctor not found', 404, 'NOT_FOUND');
  }

  return doctor;
};

export const updateDoctor = async (params: UpdateDoctorParams) => {
  const doctor = await prisma.$transaction(async (tx) => {
    const existingDoctor = await tx.doctor.findFirst({
      where: {
        id: params.id,
        organizationId: params.organizationId,
      },
      include: { user: true },
    });

    if (!existingDoctor) {
      throw new AppError('Doctor not found', 404, 'NOT_FOUND');
    }

    if (params.departmentId && params.departmentId !== existingDoctor.departmentId) {
      const department = await tx.department.findFirst({
        where: {
          id: params.departmentId,
          organizationId: params.organizationId,
        },
      });

      if (!department) {
        throw new AppError(
          'Department not found in this organization',
          404,
          'DEPARTMENT_NOT_FOUND'
        );
      }
    }

    if (params.name) {
      await tx.user.update({
        where: { id: existingDoctor.userId },
        data: { name: params.name.trim() },
      });
    }

    const updated = await tx.doctor.update({
      where: { id: existingDoctor.id },
      data: {
        ...(params.specialization ? { specialization: params.specialization.trim() } : {}),
        ...(params.departmentId ? { departmentId: params.departmentId } : {}),
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        },
        department: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return updated;
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.adminUserId,
    action: 'DOCTOR_UPDATED',
    resourceType: 'Doctor',
    resourceId: doctor.id,
    metadata: {
      doctorId: doctor.id,
      name: params.name,
      specialization: params.specialization,
      departmentId: params.departmentId,
    },
  });

  return doctor;
};

export const deleteDoctor = async (params: DeleteDoctorParams): Promise<void> => {
  const existingDoctor = await prisma.doctor.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!existingDoctor) {
    throw new AppError('Doctor not found', 404, 'NOT_FOUND');
  }

  const appointmentsCount = await prisma.appointment.count({
    where: {
      doctorId: existingDoctor.id,
      organizationId: params.organizationId,
    },
  });

  if (appointmentsCount > 0) {
    throw new AppError(
      'Cannot delete doctor because there are associated appointments',
      409,
      'DOCTOR_HAS_APPOINTMENTS'
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.refreshToken.deleteMany({
      where: { userId: existingDoctor.userId },
    });

    await tx.doctor.delete({
      where: { id: existingDoctor.id },
    });

    await tx.user.delete({
      where: { id: existingDoctor.userId },
    });
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.adminUserId,
    action: 'DOCTOR_DELETED',
    resourceType: 'Doctor',
    resourceId: existingDoctor.id,
    metadata: {
      doctorId: existingDoctor.id,
      userId: existingDoctor.userId,
    },
  });
};
