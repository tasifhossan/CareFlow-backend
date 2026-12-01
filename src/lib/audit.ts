import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

export interface AuditLogParams {
  organizationId: string;
  userId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Prisma.InputJsonValue;
}

export const logAudit = async (params: AuditLogParams): Promise<void> => {
  try {
    await prisma.auditLog.create({
      data: {
        organizationId: params.organizationId,
        userId: params.userId ?? null,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
      },
    });
  } catch (error) {
    console.error('[AuditLog Error]: Failed to create audit log entry:', error);
  }
};
