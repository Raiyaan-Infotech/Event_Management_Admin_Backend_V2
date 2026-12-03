const authService = require('../services/auth.service');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');
const { generateAccessToken, generateRefreshToken, setTokenCookies, clearTokenCookies } = require('../utils/jwt');
const { RefreshToken } = require('../models');

/**
 * Register new user
 * POST /api/v1/auth/register
 */
const register = asyncHandler(async (req, res) => {
  const { full_name, email, password, phone } = req.body;

  const user = await authService.register({
    full_name,
    email,
    password,
    phone,
  });

  logger.logRequest(req, 'User registration');
  return ApiResponse.created(res, { user }, 'Registration successful. Please wait for admin approval.');
});

/**
 * Login user
 * POST /api/v1/auth/login
 */
const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await authService.login(email, password, req);

  // Generate JWT tokens
  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);

  // Store refresh token in DB
  await RefreshToken.create({
    token: refreshToken,
    user_id: user.id,
    ip_address: req.ip,
    user_agent: req.get('User-Agent'),
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
  });

  // Set as HttpOnly cookies
  setTokenCookies(res, accessToken, refreshToken);

  logger.logRequest(req, 'User login');
  return ApiResponse.success(res, { user }, 'Login successful');
});

/**
 * Refresh access token
 * POST /api/v1/auth/refresh
 */
const refresh = asyncHandler(async (req, res) => {
  const refreshToken = req.cookies.refresh_token || req.body?.refreshToken || req.body?.refresh_token;

  if (!refreshToken) {
    return ApiResponse.unauthorized(res, 'Refresh token required');
  }

  const { verifyRefreshToken, generateAccessToken, setTokenCookies } = require('../utils/jwt');
  const { User, Role } = require('../models');

  const refreshDecoded = verifyRefreshToken(refreshToken);
  if (!refreshDecoded) {
    return ApiResponse.unauthorized(res, 'Invalid or expired refresh token');
  }

  const storedToken = await RefreshToken.findOne({
    where: {
      token: refreshToken,
      user_id: refreshDecoded.userId,
      is_active: [1, true],
    },
  });

  if (!storedToken || new Date(storedToken.expires_at) <= new Date()) {
    return ApiResponse.unauthorized(res, 'Refresh token revoked or expired');
  }

  const user = await User.findByPk(refreshDecoded.userId, {
    include: [{ model: Role, as: 'role' }],
  });

  if (!user || (user.is_active !== 1 && user.is_active !== true)) {
    return ApiResponse.unauthorized(res, 'User inactive or not found');
  }

  const newAccessToken = generateAccessToken(user);
  setTokenCookies(res, newAccessToken, refreshToken);

  logger.logRequest(req, 'Token refresh successful');
  return ApiResponse.success(res, { accessToken: newAccessToken, token: newAccessToken }, 'Token refreshed successfully');
});

/**
 * Logout user
 * POST /api/v1/auth/logout
 */
const logout = asyncHandler(async (req, res) => {
  await authService.logout(req.user.id, req);

  // Invalidate refresh token in DB
  const refreshToken = req.cookies.refresh_token;
  if (refreshToken) {
    await RefreshToken.update(
      { is_active: false },
      { where: { token: refreshToken, user_id: req.user.id } }
    );
  }

  // Clear JWT cookies
  clearTokenCookies(res);

  logger.logRequest(req, 'User logout');
  return ApiResponse.success(res, null, 'Logout successful');
});

/**
 * Get current user profile
 * GET /api/v1/auth/me
 */
const me = asyncHandler(async (req, res) => {
  const user = await authService.getProfile(req.user.id);
  // Sent on every admin page load. The role's permissions came with every column + the full
  // join row (~34 KB); the portal checks them by slug only (hooks/use-permission). Keep the
  // fields anything reads, drop the rest (performance, 2026-12-04).
  // Deep plain copy: User.toJSON leaves the nested role as a model instance, and assigning to
  // its `permissions` did not change what was serialized.
  const plain = user ? JSON.parse(JSON.stringify(user)) : user;
  if (plain?.role?.permissions) {
    plain.role.permissions = plain.role.permissions.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      module: p.module,
      module_id: p.module_id,
      RolePermission: p.RolePermission ? { requires_approval: p.RolePermission.requires_approval } : undefined,
    }));
  }
  return ApiResponse.success(res, { user: plain });
});

/**
 * Change password
 * PUT /api/v1/auth/change-password
 */
const changePassword = asyncHandler(async (req, res) => {
  const { current_password, new_password } = req.body;

  await authService.changePassword(req.user.id, current_password, new_password);

  logger.logRequest(req, 'Password changed');
  return ApiResponse.success(res, null, 'Password changed successfully');
});

/**
 * Update profile
 * PUT /api/v1/auth/update-profile
 */
const updateProfile = asyncHandler(async (req, res) => {
  const { full_name, phone, avatar, timezone } = req.body;

  const user = await authService.updateProfile(req.user.id, {
    full_name,
    phone,
    avatar,
    timezone,
  });

  logger.logRequest(req, 'Profile updated');
  return ApiResponse.success(res, { user }, 'Profile updated successfully');
});

/**
 * Forgot password - Send OTP
 * POST /api/v1/auth/forgot-password
 */
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  const result = await authService.forgotPassword(email);

  logger.logRequest(req, 'Password reset OTP requested');
  return ApiResponse.success(res, null, result.message);
});

/**
 * Verify OTP for password reset
 * POST /api/v1/auth/verify-reset-otp
 */
const verifyResetOTP = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;

  const result = await authService.verifyResetOTP(email, otp);

  logger.logRequest(req, 'Password reset OTP verified');
  return ApiResponse.success(res, null, result.message);
});

/**
 * Reset password with OTP
 * POST /api/v1/auth/reset-password
 */
const resetPassword = asyncHandler(async (req, res) => {
  const { email, otp, password } = req.body;

  const result = await authService.resetPassword(email, otp, password);

  logger.logRequest(req, 'Password reset completed');
  return ApiResponse.success(res, null, result.message);
});

module.exports = {
  register,
  login,
  refresh,
  logout,
  me,
  changePassword,
  updateProfile,
  forgotPassword,
  verifyResetOTP,
  resetPassword,
};
