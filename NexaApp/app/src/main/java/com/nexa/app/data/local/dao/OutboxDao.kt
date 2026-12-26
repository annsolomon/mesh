package com.nexa.app.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.nexa.app.data.local.entity.FeedCacheEntity
import com.nexa.app.data.local.entity.OutboxEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface OutboxDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun enqueue(item: OutboxEntity): Long

    @Query("SELECT * FROM outbox WHERE nextAttemptAt <= :now ORDER BY createdAt ASC LIMIT :limit")
    suspend fun due(now: Long, limit: Int): List<OutboxEntity>

    @Query("DELETE FROM outbox WHERE id = :id")
    suspend fun remove(id: String)

    @Query("UPDATE outbox SET attempts = attempts + 1, nextAttemptAt = :next, lastError = :error WHERE id = :id")
    suspend fun reschedule(id: String, next: Long, error: String?)

    @Query("SELECT COUNT(*) FROM outbox")
    fun observeCount(): Flow<Int>

    @Query("SELECT * FROM outbox ORDER BY createdAt DESC LIMIT 50")
    fun observeAll(): Flow<List<OutboxEntity>>
}

@Dao
interface FeedCacheDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(item: FeedCacheEntity)

    @Query("SELECT * FROM feed_cache WHERE `key` = :key LIMIT 1")
    suspend fun get(key: String): FeedCacheEntity?

    @Query("DELETE FROM feed_cache")
    suspend fun clear()
}
