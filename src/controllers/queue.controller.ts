import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { getTodayQueue, getNextInQueue } from '../services/queue.service';

export const getToday = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const doctorId =
      typeof req.query.doctorId === 'string' && req.query.doctorId.trim().length > 0
        ? req.query.doctorId.trim()
        : undefined;

    const result = await getTodayQueue({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      role: req.user!.role as Role,
      doctorId,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const getNext = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const nextAppointment = await getNextInQueue({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
    });

    res.status(200).json(nextAppointment);
  } catch (error) {
    next(error);
  }
};
