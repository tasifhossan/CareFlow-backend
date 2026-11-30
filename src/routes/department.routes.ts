import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { create, getAll, getById, update, remove } from '../controllers/department.controller';

const router = Router();

// All department endpoints require authentication
router.use(authenticate);

router.post('/', authorize(Role.ORG_ADMIN), create);
router.get('/', authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF), getAll);
router.get('/:id', authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF), getById);
router.patch('/:id', authorize(Role.ORG_ADMIN), update);
router.delete('/:id', authorize(Role.ORG_ADMIN), remove);

export default router;
