const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { isAuthenticated } = require('../middleware/auth');
const { extractCompanyContext } = require('../middleware/company');
const { authLimiter, codeLimiter, refreshLimiter } = require('../middleware/rateLimit');

// Public routes
// Self-registration DISABLED for multi-tenant SaaS
// Users must be created by higher-authority admins within their company
// router.post('/register', authController.register);

router.post('/login', authLimiter, authController.login);
router.post('/refresh', refreshLimiter, authController.refresh);
router.post('/refresh-token', refreshLimiter, authController.refresh);
router.post('/forgot-password', authLimiter, authController.forgotPassword);
router.post('/verify-reset-otp', codeLimiter, authController.verifyResetOTP);
router.post('/reset-password', codeLimiter, authController.resetPassword);

// Protected routes
router.use(isAuthenticated);
router.use(extractCompanyContext);

router.post('/logout', authController.logout);
router.get('/me', authController.me);
router.put('/change-password', authController.changePassword);
router.put('/update-profile', authController.updateProfile);
module.exports = router;