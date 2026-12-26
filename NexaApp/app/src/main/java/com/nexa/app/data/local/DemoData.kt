package com.nexa.app.data.local

import com.nexa.app.data.local.entity.PostEntity
import com.nexa.app.data.local.entity.SyncState
import com.nexa.app.intelligence.Lens
import kotlin.random.Random

/**
 * Sample data that lives on the phone, so NEXA can be shown with no server at all:
 * a few days of neighbourhood posts, some of them arrived phone-to-phone over the mesh.
 * Every post is classified by the real Lens, exactly as a live post would be.
 * Ids all start with "demo-", so removing the demo data never touches real posts.
 */
object DemoData {
    const val ID_PREFIX = "demo-"

    private data class Seed(
        val author: String,
        val text: String,
        val place: String,
        val hoursAgo: Double,
        val hops: Int = 0,
        val lat: Double? = null,
        val lng: Double? = null,
    )

    private val seeds = listOf(
        Seed("Maya", "Sewage overflowing from the drain at Anna Nagar, the smell is terrible", "Anna Nagar", 2.0, lat = 13.085, lng = 80.210),
        Seed("Arjun", "Same drain at Anna Nagar is still overflowing, third day now, please fix it", "Anna Nagar", 1.2, hops = 1, lat = 13.086, lng = 80.211),
        Seed("Priya", "Deep potholes on the main road near Anna Nagar, two-wheelers are skidding", "Anna Nagar", 5.0, lat = 13.084, lng = 80.209),
        Seed("Karthik", "Streetlights on the lane at Perambur are not working, very dark at night", "Perambur", 7.5, hops = 2, lat = 13.118, lng = 80.233),
        Seed("Divya", "Waterlogged roads at Velachery after the rain, water is knee deep", "Velachery", 9.0, lat = 12.980, lng = 80.221),
        Seed("Suresh", "Buses on the Tambaram route are skipping stops again", "Tambaram", 11.0, lat = 12.925, lng = 80.118),
        Seed("Lakshmi", "Signal light at the Guindy junction is broken, traffic chaos", "Guindy", 12.5, hops = 1, lat = 13.007, lng = 80.221),
        Seed("Vijay", "Garbage not collected at Mylapore again for five days", "Mylapore", 14.0, lat = 13.034, lng = 80.269),
        Seed("Meena", "Stray dogs at Adyar chased children again, unsafe to walk", "Adyar", 16.0, lat = 13.006, lng = 80.257),
        Seed("Rahul", "Dengue fever cases rising at Royapuram, mosquitoes everywhere", "Royapuram", 18.0, hops = 3, lat = 13.114, lng = 80.294),
        Seed("Anitha", "Public toilet at Egmore is locked and filthy, sanitation is terrible", "Egmore", 20.0, lat = 13.073, lng = 80.261),
        Seed("Ravi", "Transformer near T. Nagar is damaged, electricity goes off every night", "T. Nagar", 22.0, lat = 13.041, lng = 80.234),
        Seed("Deepa", "A tree fell across the street at Porur and the lane is blocked", "Porur", 26.0, hops = 2, lat = 13.038, lng = 80.157),
        Seed("Sanjay", "School classroom roof at Ambattur is still leaking, students sitting in water", "Ambattur", 28.0, lat = 13.114, lng = 80.154),
        Seed("Kavya", "Beach at Marina Beach littered and dirty, tourists complaining again", "Marina Beach", 30.0, lat = 13.050, lng = 80.282),
        Seed("Imran", "Ward office at Egmore delayed certificates for weeks", "Egmore", 33.0, lat = 13.073, lng = 80.261),
        Seed("Fathima", "Shops at Mylapore market overcharging again, prices above MRP", "Mylapore", 36.0, lat = 13.034, lng = 80.269),
        Seed("Joseph", "Lift at Sholinganallur metro station not working, elderly people struggling", "Sholinganallur", 40.0, hops = 1, lat = 12.901, lng = 80.228),
        Seed("Mary", "Fire broke out near T. Nagar from exposed wires, dangerous", "T. Nagar", 44.0, lat = 13.041, lng = 80.234),
        Seed("Gopal", "Good morning Anna Nagar! Lovely weather today", "Anna Nagar", 3.0),
        Seed("Nila", "Best filter coffee in Mylapore is at the corner shop", "Mylapore", 6.0),
        Seed("Maya", "Cricket match in the evening at Velachery ground", "Velachery", 10.0),
        Seed("Arjun", "Beautiful sunset from Marina Beach today", "Marina Beach", 13.0, hops = 1),
        Seed("Priya", "Temple festival at Mylapore this week", "Mylapore", 19.0),
        Seed("Karthik", "Great service at the Adyar hospital today, thank you doctors", "Adyar", 24.0),
        Seed("Divya", "Book club meets at the Egmore library on Sunday", "Egmore", 29.0),
        Seed("Suresh", "Metro ride was smooth this morning", "Guindy", 34.0),
        Seed("Meena", "Anyone up for a walk at Marina Beach tomorrow?", "Marina Beach", 38.0),
    )

    /** Inserts the sample posts. Safe to call twice: ids are fixed and inserts ignore conflicts. */
    suspend fun seed(db: NexaDatabase, myDeviceId: String): Int {
        val now = System.currentTimeMillis()
        val rng = Random(7)
        var added = 0
        seeds.forEachIndexed { i, s ->
            val lens = Lens.analyze(s.text)
            val mine = i % 7 == 3
            val post = PostEntity(
                postId = "$ID_PREFIX${i + 1}",
                senderId = if (mine) myDeviceId else "demo-phone-${'a' + (i % 5)}",
                content = s.text,
                timestamp = now - (s.hoursAgo * 3_600_000).toLong(),
                latitude = s.lat,
                longitude = s.lng,
                ttl = 5 - s.hops,
                hopCount = s.hops,
                version = 1,
                signature = null,
                isLocalOrigin = mine,
                receivedAt = now - (s.hoursAgo * 3_600_000).toLong() + rng.nextLong(1_000, 60_000),
                authorLabel = s.author,
                publicKey = null,
                place = s.place,
                topic = lens.topic,
                severity = lens.severity,
                intent = lens.intent,
                signalSuggested = lens.signalSuggested,
                signatureState = if (s.hops > 0) "SIGNED_INTACT" else "UNSIGNED",
                receivedFrom = if (mine) null else "demo-endpoint-${i % 3}",
                syncState = if (mine) SyncState.PENDING else SyncState.PENDING,
                syncError = null,
            )
            if (db.postDao().insert(post) > 0) added++
        }
        return added
    }

    suspend fun clear(db: NexaDatabase): Int = db.postDao().deleteDemo("$ID_PREFIX%")
}
