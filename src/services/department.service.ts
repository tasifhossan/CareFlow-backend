import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logAudit } from '../lib/audit';
import { buildPaginatedResponse, PaginatedResponse } from '../lib/pagination';
import { AppError } from '../middleware/errorHandler';

export interface CreateDepartmentParams {
  organizationId: string;
  userId: string;
  name: string;
}

export interface GetDepartmentsParams {
  organizationId: string;
  search?: string;
  page: number;
  limit: number;
  skip: number;
}

export interface GetDepartmentByIdParams {
  organizationId: string;
  id: string;
}

export interface UpdateDepartmentParams {
  organizationId: string;
  userId: string;
  id: string;
  name: string;
}

export interface DeleteDepartmentParams {
  organizationId: string;
  userId: string;
  id: string;
}

export const createDepartment = async (params: CreateDepartmentParams) => {
  const trimmedName = params.name.trim();

  try {
    const department = await prisma.department.create({
      data: {
        organizationId: params.organizationId,
        name: trimmedName,
      },
    });

    await logAudit({
      organizationId: params.organizationId,
      userId: params.userId,
      action: 'DEPARTMENT_CREATED',
      resourceType: 'Department',
      resourceId: department.id,
      metadata: { name: department.name },
    });

    return department;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(
        'Department with this name already exists in this organization',
        409,
        'DEPARTMENT_EXISTS'
      );
    }
    throw error;
  }
};

export const getDepartments = async (
  params: GetDepartmentsParams
): Promise<PaginatedResponse<unknown>> => {
  const where: Prisma.DepartmentWhereInput = {
    organizationId: params.organizationId,
    ...(params.search
      ? {
          name: {
            contains: params.search,
            mode: 'insensitive',
          },
        }
      : {}),
  };

  const [total, departments] = await Promise.all([
    prisma.department.count({ where }),
    prisma.department.findMany({
      where,
      skip: params.skip,
      take: params.limit,
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  return buildPaginatedResponse(departments, total, params.page, params.limit);
};

export const getDepartmentById = async (params: GetDepartmentByIdParams) => {
  const department = await prisma.department.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!department) {
    throw new AppError('Department not found', 404, 'NOT_FOUND');
  }

  return department;
};

export const updateDepartment = async (params: UpdateDepartmentParams) => {
  const existing = await prisma.department.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!existing) {
    throw new AppError('Department not found', 404, 'NOT_FOUND');
  }

  const trimmedName = params.name.trim();

  try {
    const updated = await prisma.department.update({
      where: { id: existing.id },
      data: { name: trimmedName },
    });

    await logAudit({
      organizationId: params.organizationId,
      userId: params.userId,
      action: 'DEPARTMENT_UPDATED',
      resourceType: 'Department',
      resourceId: updated.id,
      metadata: { previousName: existing.name, newName: updated.name },
    });

    return updated;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(
        'Department with this name already exists in this organization',
        409,
        'DEPARTMENT_EXISTS'
      );
    }
    throw error;
  }
};

export const deleteDepartment = async (params: DeleteDepartmentParams): Promise<void> => {
  const existing = await prisma.department.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!existing) {
    throw new AppError('Department not found', 404, 'NOT_FOUND');
  }

  const doctorsCount = await prisma.doctor.count({
    where: {
      departmentId: existing.id,
      organizationId: params.organizationId,
    },
  });

  if (doctorsCount > 0) {
    throw new AppError(
      'Cannot delete department because it is currently assigned to one or more doctors',
      409,
      'DEPARTMENT_IN_USE'
    );
  }

  try {
    await prisma.department.delete({
      where: { id: existing.id },
    });

    await logAudit({
      organizationId: params.organizationId,
      userId: params.userId,
      action: 'DEPARTMENT_DELETED',
      resourceType: 'Department',
      resourceId: existing.id,
      metadata: { name: existing.name },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      throw new AppError(
        'Cannot delete department because it is currently assigned to one or more doctors',
        409,
        'DEPARTMENT_IN_USE'
      );
    }
    throw error;
  }
};
