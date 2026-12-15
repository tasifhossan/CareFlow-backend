import { z } from 'zod';

const ISO_DATE_TIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export const createAppointmentSchema = z
  .object({
    doctorId: z.string().trim().min(1, 'doctorId is required'),
    patientId: z.string().trim().min(1, 'patientId cannot be empty').optional(),
    scheduledAt: z
      .string({ message: 'scheduledAt is required' })
      .trim()
      .refine((val) => ISO_DATE_TIME_REGEX.test(val) && !isNaN(Date.parse(val)), {
        message:
          'scheduledAt must be a valid ISO-8601 datetime string with timezone (e.g. Z or +06:00)',
      })
      .transform((val) => new Date(val)),
    durationMinutes: z
      .number({ message: 'durationMinutes must be a number' })
      .int('durationMinutes must be an integer')
      .min(5, 'durationMinutes must be between 5 and 240')
      .max(240, 'durationMinutes must be between 5 and 240')
      .refine((n) => n % 5 === 0, {
        message: 'durationMinutes must be a multiple of 5',
      })
      .default(30),
    reason: z
      .string()
      .trim()
      .min(1, 'reason cannot be empty')
      .max(500, 'reason must be at most 500 characters')
      .optional(),
  })
  .strict();

export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;
