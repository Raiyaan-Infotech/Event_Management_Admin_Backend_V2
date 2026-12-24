const { verifyAccessToken, verifyRefreshToken, generateVendorAccessToken } = require('../utils/jwt');
const { Vendor } = require('../models');
const { isProductionLike } = require('../utils/env');

const isVendorAuthenticated = async (req, res, next) => {
    try {
        const accessToken  = req.cookies.vendor_access_token;
        const refreshToken = req.cookies.vendor_refresh_token;

        let decoded = null;

        if (accessToken) {
            decoded = verifyAccessToken(accessToken);
        }

        // Access token missing/expired — try refresh token
        if (!decoded && refreshToken) {
            const refreshDecoded = verifyRefreshToken(refreshToken);
            if (refreshDecoded && refreshDecoded.type === 'vendor') {
                const newAccessToken = generateVendorAccessToken({ id: refreshDecoded.id, email: refreshDecoded.email });
                res.cookie('vendor_access_token', newAccessToken, {
                    httpOnly: true,
                    secure: isProductionLike(),
                    sameSite: isProductionLike() ? 'none' : 'lax',
                    maxAge: 15 * 60 * 1000,
                });
                decoded = verifyAccessToken(newAccessToken);
            }
        }

        if (!decoded || decoded.type !== 'vendor') {
            return res.status(401).json({ success: false, message: 'Vendor authentication required.' });
        }

        const vendor = await Vendor.findByPk(decoded.id);
        if (!vendor || vendor.status !== 'active') {
            return res.status(403).json({ success: false, message: 'Vendor account is inactive.' });
        }

        if (vendor.password_changed_at && decoded.iat) {
            if (vendor.password_changed_at.getTime() > decoded.iat * 1000) {
                return res.status(401).json({ success: false, message: 'Your password was changed. Please login again.' });
            }
        }

        if (vendor.plan_changed_at && decoded.iat) {
            if (vendor.plan_changed_at.getTime() > decoded.iat * 1000) {
                return res.status(401).json({ success: false, message: 'Your plan was updated by admin. Please login again.' });
            }
        }

        req.vendor = vendor;
        next();
    } catch (error) {
        return res.status(401).json({ success: false, message: 'Vendor authentication required.' });
    }
};

module.exports = { isVendorAuthenticated };
