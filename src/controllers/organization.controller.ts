import { Request, Response, NextFunction } from 'express';
import { onboardOrganizationSchema } from '../validators/organization.validator';
import { onboardOrganization } from '../services/organization.service';

export const onboard = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedInput = onboardOrganizationSchema.parse(req.body);
    const result = await onboardOrganization(validatedInput);

    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};
