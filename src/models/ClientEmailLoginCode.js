/** Pending email login code, one per account. See migrations/sql/20261223-client-email-login.sql. */
module.exports = (sequelize, DataTypes) => sequelize.define(
    'ClientEmailLoginCode',
    {
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
        email: { type: DataTypes.STRING(255), allowNull: false },
        code_hash: { type: DataTypes.STRING(100), allowNull: true },
        expires_at: { type: DataTypes.DATE, allowNull: true },
        attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        last_sent_at: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: 'client_email_login_codes', timestamps: true, underscored: true },
);
