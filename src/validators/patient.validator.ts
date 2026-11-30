import { z } from 'zod';

export const createPatientSchema = z
  .object({
    fullName: z.string().trim().min(1, 'Full name is required'),
    dateOfBirth: z.coerce
      .date()
      .refine((date) => !isNaN(date.getTime()), { message: 'Invalid date format' })
      .refine((date) => date <= new Date(), {
        message: 'Date of birth cannot be in the future',
      }),
    phone: z.string().trim().min(1, 'Phone number is required'),
    bloodGroup: z.string().trim().min(1, 'Blood group cannot be empty').optional(),
  })
  .strict();

export type CreatePatientInput = z.infer<typeof createPatientSchema>;

export const updatePatientSchema = z
  .object({
    fullName: z.string().trim().min(1, 'Full name cannot be empty').optional(),
    dateOfBirth: z.coerce
      .date()
      .refine((date) => !isNaN(date.getTime()), { message: 'Invalid date format' })
      .refine((date) => date <= new Date(), {
        message: 'Date of birth cannot be in the future',
      })
      .optional(),
    phone: z.string().trim().min(1, 'Phone number cannot be empty').optional(),
    bloodGroup: z.string().trim().min(1, 'Blood group cannot be empty').optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.fullName !== undefined ||
      data.dateOfBirth !== undefined ||
      data.phone !== undefined ||
      data.bloodGroup !== undefined,
    {
      message: 'At least one field must be provided for update',
    }
  );

export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;
