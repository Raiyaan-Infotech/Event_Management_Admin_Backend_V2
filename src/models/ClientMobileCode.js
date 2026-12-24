/** Pending code for changing / confirming a mobile, one per account. See migrations/sql/20261224-mobile-proof.sql. */
module.exports = (sequelize, DataTypes) => sequelize.define(
    'ClientMobileCode',
    {
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
        dial_code: { type: DataTypes.STRING(8), allowNull: false },
        mobile: { type: DataTypes.STRING(20), allowNull: false },
        code_hash: { type: DataTypes.STRING(100), allowNull: true },
        expires_at: { type: DataTypes.DATE, allowNull: true },
        attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        last_sent_at: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: 'client_mobile_codes', timestamps: true, underscored: true },
);
