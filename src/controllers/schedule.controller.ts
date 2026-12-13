import { Request, Response, NextFunction } from 'express';
import {
  putWorkingHoursSchema,
  createTimeOffSchema,
  getTimeOffQuerySchema,
  getAvailabilityQuerySchema,
} from '../validators/schedule.validator';
import {
  replaceDoctorWorkingHours,
  getDoctorWorkingHours,
  createDoctorTimeOff,
  getDoctorTimeOffs,
  deleteDoctorTimeOff,
  getDoctorAvailability,
} from '../services/schedule.service';
import { parsePagination } from '../lib/pagination';

export const putWorkingHours = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = putWorkingHoursSchema.parse(req.body);
    const result = await replaceDoctorWorkingHours({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      doctorId: req.params.doctorId,
      hours: validated.hours,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const getWorkingHours = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await getDoctorWorkingHours({
      organizationId: req.user!.organizationId,
      doctorId: req.params.doctorId,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const createTimeOff = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = createTimeOffSchema.parse(req.body);
    const timeOff = await createDoctorTimeOff({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      doctorId: req.params.doctorId,
      startsAt: validated.startsAt,
      endsAt: validated.endsAt,
      reason: validated.reason,
    });

    res.status(201).json(timeOff);
  } catch (error) {
    next(error);
  }
};

export const getTimeOffs = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const validatedQuery = getTimeOffQuerySchema.parse({
      from:
        typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from : undefined,
      to: typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to : undefined,
    });

    const result = await getDoctorTimeOffs({
      organizationId: req.user!.organizationId,
      doctorId: req.params.doctorId,
      from: validatedQuery.from,
      to: validatedQuery.to,
      ...pagination,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const removeTimeOff = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await deleteDoctorTimeOff({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      doctorId: req.params.doctorId,
      timeOffId: req.params.timeOffId,
    });

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const getAvailability = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validatedQuery = getAvailabilityQuerySchema.parse({
      date: req.query.date,
      durationMinutes: req.query.durationMinutes,
      slotMinutes: req.query.slotMinutes,
    });

    const result = await getDoctorAvailability({
      organizationId: req.user!.organizationId,
      doctorId: req.params.doctorId,
      date: validatedQuery.date,
      durationMinutes: validatedQuery.durationMinutes,
      slotMinutes: validatedQuery.slotMinutes,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};
