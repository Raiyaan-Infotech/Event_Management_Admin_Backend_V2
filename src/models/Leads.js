const { DataTypes } = require('sequelize');

/**
 * Lead Management (2026-12-28): participants of the mobile app who want an event of their own and
 * sent the enquiry form. Staff work on them as on Contact Messages (services/inbox/).
 * Tables: database/ensureLeads.js. Not ClientSalesEnquiry: that is about paid plans.
 */
module.exports = (sequelize) => {
    const Lead = sequelize.define('Lead', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        // As they were in the account when the form was sent.
        name: { type: DataTypes.STRING(150), allowNull: false },
        email: { type: DataTypes.STRING(255), allowNull: true },
        phone: { type: DataTypes.STRING(50), allowNull: true },
        event_category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        event_category: { type: DataTypes.STRING(100), allowNull: false }, // its name then: categories get renamed
        event_date: { type: DataTypes.DATEONLY, allowNull: false },
        event_location: { type: DataTypes.STRING(255), allowNull: false },
        status: { type: DataTypes.STRING(50), allowNull: false, defaultValue: 'new' },
        opened_at: { type: DataTypes.DATE, allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: true },
    }, {
        tableName: 'leads',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });

    const work = require('./inboxTables')(sequelize, {
        name: 'Lead',
        fk: 'lead_id',
        tables: { followUps: 'lead_follow_ups', notes: 'lead_notes', replies: 'lead_replies', events: 'lead_events' },
        Message: Lead,
    });

    return { Lead, ...work };
};
