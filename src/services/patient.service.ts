import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logAudit } from '../lib/audit';
import { buildPaginatedResponse, PaginatedResponse } from '../lib/pagination';
import { AppError } from '../middleware/errorHandler';

export interface CreatePatientParams {
  organizationId: string;
  userId: string;
  fullName: string;
  dateOfBirth: Date;
  phone: string;
  bloodGroup?: string;
}

export interface GetPatientsParams {
  organizationId: string;
  search?: string;
  page: number;
  limit: number;
  skip: number;
}

export interface GetMyPatientProfileParams {
  organizationId: string;
  userId: string;
}

export interface GetPatientByIdParams {
  organizationId: string;
  userId: string;
  id: string;
}

export interface UpdatePatientParams {
  organizationId: string;
  userId: string;
  id: string;
  fullName?: string;
  dateOfBirth?: Date;
  phone?: string;
  bloodGroup?: string;
}

export interface DeletePatientParams {
  organizationId: string;
  userId: string;
  id: string;
}

const patientUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
};

export const createPatient = async (params: CreatePatientParams) => {
  const patient = await prisma.patient.create({
    data: {
      organizationId: params.organizationId,
      userId: null, // Walk-in patients have no User account
      fullName: params.fullName.trim(),
      dateOfBirth: params.dateOfBirth,
      phone: params.phone.trim(),
      bloodGroup: params.bloodGroup ? params.bloodGroup.trim() : null,
    },
    include: {
      user: {
        select: patientUserSelect,
      },
    },
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'PATIENT_CREATED',
    resourceType: 'Patient',
    resourceId: patient.id,
    metadata: {
      fullName: patient.fullName,
    },
  });

  return patient;
};

export const getPatients = async (
  params: GetPatientsParams
): Promise<PaginatedResponse<unknown>> => {
  const where: Prisma.PatientWhereInput = {
    organizationId: params.organizationId,
    ...(params.search
      ? {
          OR: [
            {
              fullName: {
                contains: params.search,
                mode: 'insensitive',
              },
            },
            {
              phone: {
                contains: params.search,
                mode: 'insensitive',
              },
            },
          ],
        }
      : {}),
  };

  const [total, patients] = await Promise.all([
    prisma.patient.count({ where }),
    prisma.patient.findMany({
      where,
      skip: params.skip,
      take: params.limit,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: patientUserSelect,
        },
      },
    }),
  ]);

  return buildPaginatedResponse(patients, total, params.page, params.limit);
};

export const createMyPatientProfile = async (params: CreatePatientParams) => {
  try {
    const patient = await prisma.patient.create({
      data: {
        organizationId: params.organizationId,
        userId: params.userId,
        fullName: params.fullName.trim(),
        dateOfBirth: params.dateOfBirth,
        phone: params.phone.trim(),
        bloodGroup: params.bloodGroup ? params.bloodGroup.trim() : null,
      },
      include: {
        user: {
          select: patientUserSelect,
        },
      },
    });

    await logAudit({
      organizationId: params.organizationId,
      userId: params.userId,
      action: 'PATIENT_PROFILE_CREATED',
      resourceType: 'Patient',
      resourceId: patient.id,
      metadata: {
        fullName: patient.fullName,
      },
    });

    return patient;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      const isUserIdConflict =
        !target ||
        (Array.isArray(target) ? target.includes('userId') : String(target).includes('userId'));
      if (isUserIdConflict) {
        throw new AppError(
          'Patient profile already exists for this user',
          409,
          'PATIENT_PROFILE_EXISTS'
        );
      }
    }
    throw error;
  }
};

export const getMyPatientProfile = async (params: GetMyPatientProfileParams) => {
  const patient = await prisma.patient.findFirst({
    where: {
      userId: params.userId,
      organizationId: params.organizationId,
    },
    include: {
      user: {
        select: patientUserSelect,
      },
    },
  });

  if (!patient) {
    throw new AppError('Patient profile not found', 404, 'NOT_FOUND');
  }

  return patient;
};

export const getPatientById = async (params: GetPatientByIdParams) => {
  const patient = await prisma.patient.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
    include: {
      user: {
        select: patientUserSelect,
      },
    },
  });

  if (!patient) {
    throw new AppError('Patient not found', 404, 'NOT_FOUND');
  }

  // Sensitive medical record: log VIEW action
  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'VIEW',
    resourceType: 'Patient',
    resourceId: patient.id,
    metadata: {
      fullName: patient.fullName,
    },
  });

  return patient;
};

export const updatePatient = async (params: UpdatePatientParams) => {
  const existingPatient = await prisma.patient.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!existingPatient) {
    throw new AppError('Patient not found', 404, 'NOT_FOUND');
  }

  const updatedPatient = await prisma.patient.update({
    where: { id: existingPatient.id },
    data: {
      ...(params.fullName !== undefined ? { fullName: params.fullName.trim() } : {}),
      ...(params.dateOfBirth !== undefined ? { dateOfBirth: params.dateOfBirth } : {}),
      ...(params.phone !== undefined ? { phone: params.phone.trim() } : {}),
      ...(params.bloodGroup !== undefined ? { bloodGroup: params.bloodGroup.trim() } : {}),
    },
    include: {
      user: {
        select: patientUserSelect,
      },
    },
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'PATIENT_UPDATED',
    resourceType: 'Patient',
    resourceId: updatedPatient.id,
    metadata: {
      fullName: updatedPatient.fullName,
    },
  });

  return updatedPatient;
};

export const deletePatient = async (params: DeletePatientParams): Promise<void> => {
  const existingPatient = await prisma.patient.findFirst({
    where: {
      id: params.id,
      organizationId: params.organizationId,
    },
  });

  if (!existingPatient) {
    throw new AppError('Patient not found', 404, 'NOT_FOUND');
  }

  const appointmentsCount = await prisma.appointment.count({
    where: {
      patientId: existingPatient.id,
      organizationId: params.organizationId,
    },
  });

  if (appointmentsCount > 0) {
    throw new AppError(
      'Cannot delete patient because there are associated appointments',
      409,
      'PATIENT_HAS_APPOINTMENTS'
    );
  }

  await prisma.patient.delete({
    where: { id: existingPatient.id },
  });

  await logAudit({
    organizationId: params.organizationId,
    userId: params.userId,
    action: 'PATIENT_DELETED',
    resourceType: 'Patient',
    resourceId: existingPatient.id,
    metadata: {
      fullName: existingPatient.fullName,
    },
  });
};
