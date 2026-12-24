/** Pending code for deleting an account, one per account. See migrations/sql/20261224-account-deletion.sql. */
module.exports = (sequelize, DataTypes) => sequelize.define(
    'ClientDeletionCode',
    {
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
        sent_to: { type: DataTypes.STRING(255), allowNull: false },
        code_hash: { type: DataTypes.STRING(100), allowNull: true },
        expires_at: { type: DataTypes.DATE, allowNull: true },
        attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        last_sent_at: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: 'client_deletion_codes', timestamps: true, underscored: true },
);
