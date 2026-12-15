import { Request, Response, NextFunction } from 'express';
import { createPatientSchema, updatePatientSchema } from '../validators/patient.validator';
import {
  createPatient,
  createMyPatientProfile,
  getPatients,
  getMyPatientProfile,
  getPatientById,
  updatePatient,
  deletePatient,
} from '../services/patient.service';
import { parsePagination } from '../lib/pagination';

export const create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = createPatientSchema.parse(req.body);
    const patient = await createPatient({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      fullName: validatedInput.fullName,
      dateOfBirth: validatedInput.dateOfBirth,
      phone: validatedInput.phone,
      bloodGroup: validatedInput.bloodGroup,
    });

    res.status(201).json(patient);
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

    const result = await getPatients({
      organizationId: req.user!.organizationId,
      search,
      ...pagination,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const createMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = createPatientSchema.parse(req.body);
    const patient = await createMyPatientProfile({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      fullName: validatedInput.fullName,
      dateOfBirth: validatedInput.dateOfBirth,
      phone: validatedInput.phone,
      bloodGroup: validatedInput.bloodGroup,
    });

    res.status(201).json(patient);
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const patient = await getMyPatientProfile({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
    });

    res.status(200).json(patient);
  } catch (error) {
    next(error);
  }
};

export const getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const patient = await getPatientById({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      id: req.params.id,
    });

    res.status(200).json(patient);
  } catch (error) {
    next(error);
  }
};

export const update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = updatePatientSchema.parse(req.body);
    const patient = await updatePatient({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      id: req.params.id,
      fullName: validatedInput.fullName,
      dateOfBirth: validatedInput.dateOfBirth,
      phone: validatedInput.phone,
      bloodGroup: validatedInput.bloodGroup,
    });

    res.status(200).json(patient);
  } catch (error) {
    next(error);
  }
};

export const remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await deletePatient({
      organizationId: req.user!.organizationId,
      userId: req.user!.userId,
      id: req.params.id,
    });

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
