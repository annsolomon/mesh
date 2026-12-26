package com.nexa.app.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.nexa.app.data.local.entity.PostEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface PostDao {
    /**
     * OnConflictStrategy.IGNORE against the postId primary key is the
     * database-level half of Nexa's duplicate-prevention guarantee: if a
     * message with this id already exists, this insert is a silent no-op
     * and returns -1.
     */
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(post: PostEntity): Long

    @Query("DELETE FROM posts WHERE postId LIKE :pattern")
    suspend fun deleteDemo(pattern: String): Int

    @Query("SELECT COUNT(*) FROM posts WHERE postId LIKE :pattern")
    suspend fun countDemo(pattern: String): Int

    @Query("SELECT EXISTS(SELECT 1 FROM posts WHERE postId = :postId)")
    suspend fun exists(postId: String): Boolean

    @Query("SELECT * FROM posts WHERE isLocalOrigin = 1 ORDER BY timestamp DESC")
    fun observeMyPosts(): Flow<List<PostEntity>>

    @Query("SELECT * FROM posts WHERE isLocalOrigin = 0 ORDER BY timestamp DESC")
    fun observeReceivedPosts(): Flow<List<PostEntity>>

    @Query("SELECT * FROM posts ORDER BY timestamp DESC")
    fun observeAll(): Flow<List<PostEntity>>

    @Query("SELECT * FROM posts WHERE postId = :postId LIMIT 1")
    suspend fun getById(postId: String): PostEntity?

    // ── sync ──
    @Query("SELECT * FROM posts WHERE syncState = 'PENDING' ORDER BY timestamp ASC LIMIT :limit")
    suspend fun pendingUpload(limit: Int): List<PostEntity>

    @Query("SELECT COUNT(*) FROM posts WHERE syncState = 'PENDING'")
    fun observePendingCount(): Flow<Int>

    @Query("UPDATE posts SET syncState = :state, syncError = :error WHERE postId = :postId")
    suspend fun setSyncState(postId: String, state: String, error: String?)

    @Query("SELECT * FROM posts WHERE timestamp >= :since AND syncState != 'REJECTED' ORDER BY timestamp DESC LIMIT :limit")
    suspend fun recent(since: Long, limit: Int): List<PostEntity>
}
