import { z } from 'zod';

const organizationIdentifierFields = {
  organizationId: z.string().trim().min(1, 'Organization ID cannot be empty').optional(),
  organizationSlug: z.string().trim().min(1, 'Organization slug cannot be empty').optional(),
};

const hasExactlyOneOrgIdentifier = (data: {
  organizationId?: string;
  organizationSlug?: string;
}): boolean => Boolean(data.organizationId) !== Boolean(data.organizationSlug);

const orgIdentifierError = {
  message: 'Provide exactly one of organizationId or organizationSlug',
};

export const registerSchema = z
  .object({
    ...organizationIdentifierFields,
    email: z.string().email('Invalid email address'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters long')
      .max(72, 'Password must be at most 72 characters long'),
    name: z.string().min(1, 'Name is required'),
  })
  .strict()
  .refine(hasExactlyOneOrgIdentifier, orgIdentifierError);

export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z
  .object({
    ...organizationIdentifierFields,
    email: z.string().email('Invalid email address'),
    password: z.string().min(1, 'Password is required'),
  })
  .strict()
  .refine(hasExactlyOneOrgIdentifier, orgIdentifierError);

export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export type RefreshInput = z.infer<typeof refreshSchema>;

export const logoutSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export type LogoutInput = z.infer<typeof logoutSchema>;
