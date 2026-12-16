import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import {
  createAppointmentSchema,
  listAppointmentsQuerySchema,
  rescheduleAppointmentSchema,
} from '../validators/appointment.validator';
import {
  createAppointment,
  getAppointments,
  getAppointmentById,
  rescheduleAppointment,
  checkInAppointment,
  startAppointment,
  completeAppointment,
  markAppointmentNoShow,
  cancelAppointment,
  TransitionAppointmentParams,
} from '../services/appointment.service';
import { parsePagination } from '../lib/pagination';

const nonEmptyQueryString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
};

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

export const getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const validatedQuery = listAppointmentsQuerySchema.parse({
      doctorId: nonEmptyQueryString(req.query.doctorId),
      patientId: nonEmptyQueryString(req.query.patientId),
      status: nonEmptyQueryString(req.query.status),
      from: nonEmptyQueryString(req.query.from),
      to: nonEmptyQueryString(req.query.to),
    });

    const result = await getAppointments({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      role: req.user!.role as Role,
      doctorId: validatedQuery.doctorId,
      patientId: validatedQuery.patientId,
      status: validatedQuery.status,
      from: validatedQuery.from,
      to: validatedQuery.to,
      ...pagination,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const appointment = await getAppointmentById({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      role: req.user!.role as Role,
      id: req.params.id,
    });

    res.status(200).json(appointment);
  } catch (error) {
    next(error);
  }
};

export const reschedule = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = rescheduleAppointmentSchema.parse(req.body);
    const updated = await rescheduleAppointment({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      role: req.user!.role as Role,
      id: req.params.id,
      scheduledAt: validated.scheduledAt,
      durationMinutes: validated.durationMinutes,
    });

    res.status(200).json(updated);
  } catch (error) {
    next(error);
  }
};

const makeTransitionHandler =
  (transitionFn: (params: TransitionAppointmentParams) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const updated = await transitionFn({
        organizationId: req.user!.organizationId,
        userId: req.user!.userId,
        role: req.user!.role as Role,
        id: req.params.id,
      });

      res.status(200).json(updated);
    } catch (error) {
      next(error);
    }
  };

export const checkIn = makeTransitionHandler(checkInAppointment);
export const start = makeTransitionHandler(startAppointment);
export const complete = makeTransitionHandler(completeAppointment);
export const noShow = makeTransitionHandler(markAppointmentNoShow);
export const cancel = makeTransitionHandler(cancelAppointment);
