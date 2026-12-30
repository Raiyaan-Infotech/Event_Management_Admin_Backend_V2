const { DataTypes } = require('sequelize');

/**
 * One row per WhatsApp message MSG91 accepted (2026-12-30): what is needed to count, and later
 * charge, messages per event, a resend included. No phone number is kept here. Written by
 * whatsappInvitation.service; it outlives a deleted invitation.
 */
module.exports = (sequelize) => sequelize.define('WhatsappMessage', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    invitation_send_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    template_name: { type: DataTypes.STRING(100), allowNull: false },
    /** Meta's price depends on the country: '91', '971'. */
    country_code: { type: DataTypes.STRING(4), allowNull: false },
    /** MSG91's id of the message (a delivery webhook would name it). */
    request_id: { type: DataTypes.STRING(64), allowNull: true },
}, {
    tableName: 'whatsapp_messages',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: false,
});
