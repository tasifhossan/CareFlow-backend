import { z } from 'zod';

const isValidIanaTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
};

export const onboardOrganizationSchema = z
  .object({
    organizationName: z.string().min(1, 'Organization name is required'),
    slug: z
      .string()
      .min(3, 'Slug must be at least 3 characters long')
      .max(40, 'Slug must be at most 40 characters long')
      .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, digits, and hyphens'),
    timezone: z
      .string()
      .trim()
      .min(1, 'Timezone cannot be empty')
      .refine(isValidIanaTimeZone, 'Invalid IANA timezone')
      .optional(),
    adminName: z.string().min(1, 'Admin name is required'),
    adminEmail: z.string().email('Invalid admin email address'),
    adminPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters long')
      .max(72, 'Password must be at most 72 characters long'),
  })
  .strict();

export type OnboardOrganizationInput = z.infer<typeof onboardOrganizationSchema>;
