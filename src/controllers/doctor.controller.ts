import { Request, Response, NextFunction } from 'express';
import { createDoctorSchema, updateDoctorSchema } from '../validators/doctor.validator';
import {
  createDoctor,
  getDoctors,
  getDoctorById,
  updateDoctor,
  deleteDoctor,
} from '../services/doctor.service';
import { parsePagination } from '../lib/pagination';

export const create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = createDoctorSchema.parse(req.body);
    const doctor = await createDoctor({
      organizationId: req.user!.organizationId,
      adminUserId: req.user!.userId,
      ...validatedInput,
    });

    res.status(201).json(doctor);
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const departmentId =
      typeof req.query.departmentId === 'string' ? req.query.departmentId.trim() : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

    const result = await getDoctors({
      organizationId: req.user!.organizationId,
      departmentId,
      search,
      ...pagination,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const doctor = await getDoctorById({
      organizationId: req.user!.organizationId,
      id: req.params.id,
    });

    res.status(200).json(doctor);
  } catch (error) {
    next(error);
  }
};

export const update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = updateDoctorSchema.parse(req.body);
    const doctor = await updateDoctor({
      organizationId: req.user!.organizationId,
      adminUserId: req.user!.userId,
      id: req.params.id,
      ...validatedInput,
    });

    res.status(200).json(doctor);
  } catch (error) {
    next(error);
  }
};

export const remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await deleteDoctor({
      organizationId: req.user!.organizationId,
      adminUserId: req.user!.userId,
      id: req.params.id,
    });

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
