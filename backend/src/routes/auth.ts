import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { login, signup } from '../services/authService.js';

export const authRouter = Router();

authRouter.post('/signup', async (req, res, next) => {
  try {
    const result = await signup(req.body);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const result = await login(req.body);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.status(200).json({ user: req.user });
});
