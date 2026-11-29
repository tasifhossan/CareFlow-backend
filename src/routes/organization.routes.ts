import { Router } from 'express';
import { onboard } from '../controllers/organization.controller';

const router = Router();

router.post('/onboard', onboard);

export default router;
