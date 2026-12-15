import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { createAppointmentSchema } from '../validators/appointment.validator';
import { createAppointment } from '../services/appointment.service';

export const create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validated = createAppointmentSchema.parse(req.body);
    const appointment = await createAppointment({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      role: req.user!.role as Role,
      doctorId: validated.doctorId,
      patientId: validated.patientId,
      scheduledAt: validated.scheduledAt,
      durationMinutes: validated.durationMinutes,
      reason: validated.reason,
    });

    res.status(201).json(appointment);
  } catch (error) {
    next(error);
  }
};
