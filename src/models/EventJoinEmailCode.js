/** Pending email code (then join ticket), one per event and address. See migrations/sql/20261224-event-join-email.sql. */
module.exports = (sequelize, DataTypes) => sequelize.define(
    'EventJoinEmailCode',
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        email: { type: DataTypes.STRING(255), allowNull: false },
        code_hash: { type: DataTypes.STRING(100), allowNull: true },
        expires_at: { type: DataTypes.DATE, allowNull: true },
        attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        last_sent_at: { type: DataTypes.DATE, allowNull: true },
        ticket_hash: { type: DataTypes.CHAR(64), allowNull: true },
        ticket_expires_at: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: 'event_join_email_codes', timestamps: true, underscored: true },
);
