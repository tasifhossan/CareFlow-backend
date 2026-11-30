import { z } from 'zod';

export const createDoctorSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required'),
    email: z.string().email('Invalid email address'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters long')
      .max(72, 'Password must be at most 72 characters long'),
    specialization: z.string().trim().min(1, 'Specialization is required'),
    departmentId: z.string().min(1, 'Department ID is required'),
  })
  .strict();

export type CreateDoctorInput = z.infer<typeof createDoctorSchema>;

export const updateDoctorSchema = z
  .object({
    name: z.string().trim().min(1, 'Name cannot be empty').optional(),
    specialization: z.string().trim().min(1, 'Specialization cannot be empty').optional(),
    departmentId: z.string().min(1, 'Department ID cannot be empty').optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.specialization !== undefined ||
      data.departmentId !== undefined,
    {
      message:
        'At least one field (name, specialization, or departmentId) must be provided for update',
    }
  );

export type UpdateDoctorInput = z.infer<typeof updateDoctorSchema>;
