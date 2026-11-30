import { Request, Response, NextFunction } from 'express';
import { createDepartmentSchema, updateDepartmentSchema } from '../validators/department.validator';
import {
  createDepartment,
  getDepartments,
  getDepartmentById,
  updateDepartment,
  deleteDepartment,
} from '../services/department.service';
import { parsePagination } from '../lib/pagination';

export const create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = createDepartmentSchema.parse(req.body);
    const department = await createDepartment({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      name: validatedInput.name,
    });

    res.status(201).json(department);
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

    const result = await getDepartments({
      organizationId: req.user!.organizationId,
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
    const department = await getDepartmentById({
      organizationId: req.user!.organizationId,
      id: req.params.id,
    });

    res.status(200).json(department);
  } catch (error) {
    next(error);
  }
};

export const update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = updateDepartmentSchema.parse(req.body);
    const department = await updateDepartment({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      id: req.params.id,
      name: validatedInput.name,
    });

    res.status(200).json(department);
  } catch (error) {
    next(error);
  }
};

export const remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await deleteDepartment({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      id: req.params.id,
    });

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
