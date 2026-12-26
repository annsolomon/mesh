package com.nexa.app.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import com.nexa.app.data.local.entity.MessageDeliveryEntity

@Dao
interface MessageDeliveryDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(delivery: MessageDeliveryEntity)
}
