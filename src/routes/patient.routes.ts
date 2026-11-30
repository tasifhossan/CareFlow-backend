import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { create, getAll, getMe, getById, update, remove } from '../controllers/patient.controller';

const router = Router();

// All patient endpoints require authentication
router.use(authenticate);

router.post('/', authorize(Role.ORG_ADMIN, Role.RECEPTIONIST), create);
router.get('/', authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF), getAll);
// Register /me BEFORE /:id so the route does not shadow it
router.get('/me', authorize(Role.PATIENT), getMe);
router.get('/:id', authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF), getById);
router.patch('/:id', authorize(Role.ORG_ADMIN, Role.RECEPTIONIST), update);
router.delete('/:id', authorize(Role.ORG_ADMIN), remove);

export default router;
