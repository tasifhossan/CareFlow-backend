import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';

const ISO_DATE_TIME_WITH_TZ_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

const ISO_DATE_OR_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const scheduledAtSchema = z
  .string({ message: 'scheduledAt is required' })
  .trim()
  .refine((val) => ISO_DATE_TIME_WITH_TZ_REGEX.test(val) && !isNaN(Date.parse(val)), {
    message:
      'scheduledAt must be a valid ISO-8601 datetime string with timezone (e.g. Z or +06:00)',
  })
  .transform((val) => new Date(val));

const durationMinutesSchema = z
  .number({ message: 'durationMinutes must be a number' })
  .int('durationMinutes must be an integer')
  .min(5, 'durationMinutes must be between 5 and 240')
  .max(240, 'durationMinutes must be between 5 and 240')
  .refine((n) => n % 5 === 0, {
    message: 'durationMinutes must be a multiple of 5',
  });

const queryIsoDateSchema = (fieldName: string) =>
  z
    .string()
    .trim()
    .refine((val) => ISO_DATE_OR_DATETIME_REGEX.test(val) && !isNaN(Date.parse(val)), {
      message: `${fieldName} must be a valid ISO date/time string`,
    })
    .transform((val) => new Date(val));

export const createAppointmentSchema = z
  .object({
    doctorId: z.string().trim().min(1, 'doctorId is required'),
    patientId: z.string().trim().min(1, 'patientId cannot be empty').optional(),
    scheduledAt: scheduledAtSchema,
    durationMinutes: durationMinutesSchema.default(30),
    reason: z
      .string()
      .trim()
      .min(1, 'reason cannot be empty')
      .max(500, 'reason must be at most 500 characters')
      .optional(),
  })
  .strict();

export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;

export const listAppointmentsQuerySchema = z
  .object({
    doctorId: z.string().trim().min(1).optional(),
    patientId: z.string().trim().min(1).optional(),
    status: z.nativeEnum(AppointmentStatus).optional(),
    from: queryIsoDateSchema('from').optional(),
    to: queryIsoDateSchema('to').optional(),
  })
  .refine(
    (data) => {
      if (data.from instanceof Date && data.to instanceof Date) {
        return data.to.getTime() >= data.from.getTime();
      }
      return true;
    },
    {
      path: ['to'],
      message: 'to must be on or after from',
    }
  );

export type ListAppointmentsQueryInput = z.infer<typeof listAppointmentsQuerySchema>;

export const rescheduleAppointmentSchema = z
  .object({
    scheduledAt: scheduledAtSchema,
    durationMinutes: durationMinutesSchema.optional(),
  })
  .strict();

export type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;
