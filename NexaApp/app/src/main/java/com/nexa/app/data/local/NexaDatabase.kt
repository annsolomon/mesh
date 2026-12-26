package com.nexa.app.data.local

import androidx.room.Database
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.nexa.app.data.local.dao.DeviceDao
import com.nexa.app.data.local.dao.FeedCacheDao
import com.nexa.app.data.local.dao.MessageDeliveryDao
import com.nexa.app.data.local.dao.OutboxDao
import com.nexa.app.data.local.dao.PostDao
import com.nexa.app.data.local.entity.DeviceEntity
import com.nexa.app.data.local.entity.FeedCacheEntity
import com.nexa.app.data.local.entity.MessageDeliveryEntity
import com.nexa.app.data.local.entity.OutboxEntity
import com.nexa.app.data.local.entity.PostEntity

@Database(
    entities = [PostEntity::class, DeviceEntity::class, MessageDeliveryEntity::class, OutboxEntity::class, FeedCacheEntity::class],
    version = 2,
    exportSchema = false
)
abstract class NexaDatabase : RoomDatabase() {
    abstract fun postDao(): PostDao
    abstract fun deviceDao(): DeviceDao
    abstract fun messageDeliveryDao(): MessageDeliveryDao
    abstract fun outboxDao(): OutboxDao
    abstract fun feedCacheDao(): FeedCacheDao

    companion object {
        /**
         * v1 (mesh MVP) → v2 (social + cloud sync). Keeps every post already on the phone;
         * they start as PENDING so the first sign-in uploads what the mesh carried.
         */
        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                MIGRATION_1_2_SQL.forEach { db.execSQL(it) }
            }
        }

        val MIGRATION_1_2_SQL = listOf(
            "ALTER TABLE posts ADD COLUMN authorLabel TEXT",
            "ALTER TABLE posts ADD COLUMN publicKey TEXT",
            "ALTER TABLE posts ADD COLUMN place TEXT",
            "ALTER TABLE posts ADD COLUMN topic TEXT NOT NULL DEFAULT 'GENERAL'",
            "ALTER TABLE posts ADD COLUMN severity TEXT NOT NULL DEFAULT 'LOW'",
            "ALTER TABLE posts ADD COLUMN intent TEXT NOT NULL DEFAULT 'OBSERVATION'",
            "ALTER TABLE posts ADD COLUMN signalSuggested INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE posts ADD COLUMN signatureState TEXT NOT NULL DEFAULT 'UNSIGNED'",
            "ALTER TABLE posts ADD COLUMN receivedFrom TEXT",
            "ALTER TABLE posts ADD COLUMN syncState TEXT NOT NULL DEFAULT 'PENDING'",
            "ALTER TABLE posts ADD COLUMN syncError TEXT",
            "CREATE TABLE IF NOT EXISTS `outbox` (`id` TEXT NOT NULL, `kind` TEXT NOT NULL, `payload` TEXT NOT NULL, " +
                "`attempts` INTEGER NOT NULL, `nextAttemptAt` INTEGER NOT NULL, `lastError` TEXT, `createdAt` INTEGER NOT NULL, PRIMARY KEY(`id`))",
            "CREATE TABLE IF NOT EXISTS `feed_cache` (`key` TEXT NOT NULL, `json` TEXT NOT NULL, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`key`))",
        )
    }
}
