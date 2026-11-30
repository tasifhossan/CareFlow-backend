import { z } from 'zod';

export const createDepartmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Department name is required')
      .max(100, 'Department name must be at most 100 characters long'),
  })
  .strict();

export type CreateDepartmentInput = z.infer<typeof createDepartmentSchema>;

export const updateDepartmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Department name is required')
      .max(100, 'Department name must be at most 100 characters long'),
  })
  .strict();

export type UpdateDepartmentInput = z.infer<typeof updateDepartmentSchema>;
