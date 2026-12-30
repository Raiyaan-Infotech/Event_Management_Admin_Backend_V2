const { DataTypes } = require('sequelize');

/**
 * One invitation sent to one guest (Invitations flow step 3, 2026-11-18).
 * See migrations/sql/20261118-invitation-sends.sql. Written and read by
 * clientInvitationSend.service.
 *
 * `status`: 'recorded' (being sent; on WhatsApp without `provider`: only saved) | 'scheduled' |
 * 'sent' | 'delivered' | 'failed'.
 */
module.exports = (sequelize) => {
    const InvitationSend = sequelize.define('InvitationSend', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        guest_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        batch_key: { type: DataTypes.STRING(40), allowNull: false },
        /** Invitation History: the send's name (Review step), the same on every row of a batch. */
        campaign_name: { type: DataTypes.STRING(120), allowNull: true },
        channel: { type: DataTypes.STRING(20), allowNull: false },
        /** 'msg91' = a WhatsApp invitation made for real sending. NULL on WhatsApp = an old saved row: never send it. */
        provider: { type: DataTypes.STRING(20), allowNull: true },
        subject: { type: DataTypes.STRING(255), allowNull: true },
        message: { type: DataTypes.TEXT, allowNull: false },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'recorded' },
        scheduled_at: { type: DataTypes.DATE, allowNull: true },
        sent_at: { type: DataTypes.DATE, allowNull: true },
        delivered_at: { type: DataTypes.DATE, allowNull: true },
        /** Email: tracking pixel. In App: guest read it. Push: guest tapped it. */
        opened_at: { type: DataTypes.DATE, allowNull: true },
        /** Email: a link clicked. In App: the button tapped. Push: tapped (= opened). */
        clicked_at: { type: DataTypes.DATE, allowNull: true },
        failed_reason: { type: DataTypes.STRING(255), allowNull: true },
        /**
         * Send Invitation redesign (2026-12-15): the channel's extra fields —
         * In App { title, short_message, image, button_label, destination },
         * Push { title, image, destination, sound, badge }, all { timezone }.
         * Added by database/ensureInvitationSendPayload.js.
         */
        payload: { type: DataTypes.JSON, allowNull: true },
        /** The invitation template (themes.code) the send used. */
        template_code: { type: DataTypes.STRING(60), allowNull: true },
    }, {
        tableName: 'invitation_sends',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });

    // No associations: the service reads the guests of a page in one query by id.
    return InvitationSend;
};
