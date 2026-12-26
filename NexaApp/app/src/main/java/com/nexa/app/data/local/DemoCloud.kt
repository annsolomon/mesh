package com.nexa.app.data.local

import com.nexa.app.data.local.entity.PostEntity
import com.nexa.app.data.remote.ActorDto
import com.nexa.app.data.remote.AuthorDto
import com.nexa.app.data.remote.CountsDto
import com.nexa.app.data.remote.LensDto
import com.nexa.app.data.remote.PostDto
import com.nexa.app.data.remote.CaseDetailDto
import com.nexa.app.data.remote.CaseDto
import com.nexa.app.data.remote.EntityRefDto
import com.nexa.app.data.remote.FeedbackDto
import com.nexa.app.data.remote.MySignalDto
import com.nexa.app.data.remote.NotificationDto
import com.nexa.app.data.remote.NotificationsDto
import com.nexa.app.data.remote.PageDto
import com.nexa.app.data.remote.PeakDto
import com.nexa.app.data.remote.PlaceDto
import com.nexa.app.data.remote.PulseDto
import com.nexa.app.data.remote.PulseTotalsDto
import com.nexa.app.data.remote.ReportDto
import com.nexa.app.data.remote.ResponsivenessDto
import com.nexa.app.data.remote.SearchCaseDto
import com.nexa.app.data.remote.SearchDto
import com.nexa.app.data.remote.SeriesPointDto
import com.nexa.app.data.remote.SurveyAccountDto
import com.nexa.app.data.remote.SurveyDto
import com.nexa.app.data.remote.SurveyQuestionDto
import com.nexa.app.data.remote.SurveysDto
import com.nexa.app.data.remote.TimelineDto
import com.nexa.app.data.remote.TopicDto
import com.nexa.app.data.remote.UnheardDto
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.max
import kotlin.math.sin

/**
 * The cloud side of the sample neighbourhood: problems, their timelines, alerts, the pulse and
 * search — all built on this phone so every screen works with no server. Times are relative to
 * now, so the data never looks stale.
 */
object DemoCloud {
    private val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
    private fun ago(hours: Double): String = iso.format(Date(System.currentTimeMillis() - (hours * 3_600_000).toLong()))

    private val roads = EntityRefDto("demo-entity-roads", "City Works Office", "INFRASTRUCTURE", "VERIFIED")
    private val buses = EntityRefDto("demo-entity-buses", "Metro Bus Company", "TRANSPORT", "VERIFIED")
    private val health = EntityRefDto("demo-entity-health", "Public Health Unit", "HEALTH", "VERIFIED")

    private fun case(
        n: Long,
        title: String,
        category: String,
        severity: String,
        status: String,
        place: String,
        voices: Int,
        entity: EntityRefDto?,
        openedHoursAgo: Double,
        answeredHoursAgo: Double? = null,
        fixedHoursAgo: Double? = null,
    ) = CaseDto(
        id = "demo-case-$n", caseNo = n, title = title, category = category, severity = severity,
        confidence = if (voices >= 5) "HIGH" else if (voices >= 2) "MEDIUM" else "LOW",
        status = status, place = place, independentReports = voices, entity = entity,
        firstResponseAt = answeredHoursAgo?.let { ago(it) }, resolvedAt = fixedHoursAgo?.let { ago(it) },
        createdAt = ago(openedHoursAgo), updatedAt = ago(fixedHoursAgo ?: answeredHoursAgo ?: openedHoursAgo),
    )

    private val cases = listOf(
        case(41, "Sewage overflowing from open drain", "INFRASTRUCTURE", "HIGH", "IN_PROGRESS", "Anna Nagar", 9, roads, 26.0, 21.0),
        case(40, "Deep potholes on the main road", "INFRASTRUCTURE", "MODERATE", "ACKNOWLEDGED", "Anna Nagar", 6, roads, 30.0, 25.0),
        case(39, "Streetlights not working", "INFRASTRUCTURE", "MODERATE", "ROUTED", "Perambur", 4, roads, 14.0),
        case(38, "Waterlogging after rain", "ENVIRONMENT", "HIGH", "DETECTED", "Velachery", 12, null, 9.0),
        case(37, "Bus route skipping stops", "TRANSPORT", "MODERATE", "RESOLVED", "Tambaram", 5, buses, 70.0, 64.0, 20.0),
        case(36, "Signal light broken at busy junction", "TRANSPORT", "HIGH", "ACKNOWLEDGED", "Guindy", 7, buses, 13.0, 9.0),
        case(35, "Garbage not collected", "ENVIRONMENT", "MODERATE", "REOPENED", "Mylapore", 8, null, 96.0, 80.0, 40.0),
        case(34, "Stray dogs attacking people", "SAFETY", "HIGH", "DETECTED", "Adyar", 11, null, 17.0),
        case(33, "Dengue cases and mosquito breeding", "HEALTH", "HIGH", "IN_PROGRESS", "Royapuram", 14, health, 44.0, 38.0),
        case(32, "Repeated power cuts and sparking transformer", "INFRASTRUCTURE", "HIGH", "RESOLVED", "T. Nagar", 10, roads, 120.0, 112.0, 48.0),
    )

    private val timelines: Map<String, List<TimelineDto>> = cases.associate { c ->
        val t = mutableListOf(
            TimelineDto(1, "CREATED", ActorDto("SYSTEM", "NEXA"), "${c.independentReports} people reported this from ${c.place}.", c.createdAt),
        )
        c.firstResponseAt?.let {
            t += TimelineDto(2, "ROUTED", ActorDto("ADMIN", "NEXA Supreme"), "Matched to ${c.entity?.name ?: "an account"}.", it)
            t += TimelineDto(3, "RESPONSE", ActorDto("ENTITY", c.entity?.name ?: "Account"), "We have seen the reports and a field team is assigned. We will update this case within 24 hours.", it)
        }
        if (c.status == "IN_PROGRESS") t += TimelineDto(4, "STATUS", ActorDto("ENTITY", c.entity?.name ?: "Account"), "Work started on site.", c.updatedAt)
        c.resolvedAt?.let {
            t += TimelineDto(5, "ACTION", ActorDto("ENTITY", c.entity?.name ?: "Account"), "Work completed; please tell us whether it is actually fixed.", it)
            t += TimelineDto(6, "STATUS", ActorDto("ENTITY", c.entity?.name ?: "Account"), "Marked fixed.", it)
        }
        if (c.status == "REOPENED") t += TimelineDto(7, "REOPENED", ActorDto("ADMIN", "NEXA Supreme"), "Reopened: most of the people who reported it say it is not fixed.", c.updatedAt)
        c.id to t.toList()
    }

    fun cases(openOnly: Boolean, category: String?): PageDto<CaseDto> {
        val list = cases
            .filter { !openOnly || it.status !in setOf("RESOLVED", "CLOSED") }
            .filter { category == null || it.category == category }
        return PageDto(list)
    }

    fun case(id: String): CaseDetailDto {
        val c = cases.firstOrNull { it.id == id } ?: cases.first()
        val reports = (1..minOf(c.independentReports, 4)).map { i ->
            ReportDto(
                id = "${c.id}-r$i", title = c.title, severity = c.severity, place = c.place,
                excerpt = "Someone in ${c.place} reported this.", at = c.createdAt,
            )
        }
        val fb = if (c.status == "REOPENED") FeedbackDto(yes = 1, partial = 1, no = 5, open = true)
        else if (c.resolvedAt != null) FeedbackDto(yes = 6, partial = 1, no = 1, open = true)
        else FeedbackDto(open = false)
        return CaseDetailDto(case = c, timeline = timelines[c.id].orEmpty(), reports = reports, feedback = fb)
    }

    fun mySignals(): PageDto<MySignalDto> = PageDto(
        cases.take(3).mapIndexed { i, c -> MySignalDto("demo-signal-$i", c.title, c) },
    )

    fun notifications(): NotificationsDto {
        val items = listOf(
            NotificationDto(9, "OFFICIAL_RESPONSE", "City Works Office answered your report", "A field team is assigned to the drain at Anna Nagar.", "case:demo-case-41", false, ago(21.0)),
            NotificationDto(8, "CASE_UPDATE", "Case #41 is in progress", "Work started on site at Anna Nagar.", "case:demo-case-41", false, ago(6.0)),
            NotificationDto(7, "SURVEY", "Ward 7 Councillor asks: what should we fix first?", "Two quick questions about your area.", "survey:demo-survey-1", false, ago(8.0)),
            NotificationDto(6, "CASE_UPDATE", "Case #35 was reopened", "Most reporters said the garbage was not actually cleared.", "case:demo-case-35", true, ago(40.0)),
            NotificationDto(5, "ACCOUNT_REPLY", "Metro Bus Company replied to your post", "Route 17 runs every 12 minutes again.", "post:demo-6", true, ago(52.0)),
            NotificationDto(4, "MENTION", "You were tagged in a post", "@cityworks the footpath near the market is broken", "post:demo-3", true, ago(60.0)),
            NotificationDto(3, "CASE_UPDATE", "Case #32 marked fixed", "Tell us whether the power cuts stopped.", "case:demo-case-32", true, ago(48.0)),
        )
        return NotificationsDto(unread = items.count { !it.read }, items = items)
    }

    fun surveys(): SurveysDto = SurveysDto(
        listOf(
            SurveyDto(
                id = "demo-survey-1",
                entity = SurveyAccountDto("demo-entity-ward", "Ward 7 Councillor", "ward7", "REPRESENTATIVE"),
                title = "What should Ward 7 fix first?",
                description = "Your answer shapes next month's ward work plan.",
                questions = listOf(
                    SurveyQuestionDto("q1", "CHOICE", "Pick the most urgent problem", listOf("Streetlights", "Drainage", "Roads", "Garbage")),
                    SurveyQuestionDto("q2", "RATING", "How safe do you feel walking at night (1–5)?"),
                    SurveyQuestionDto("q3", "TEXT", "Anything else?"),
                ),
                status = "OPEN", createdAt = ago(8.0), responses = 23,
            ),
        ),
    )

    fun pulse(window: String): PulseDto {
        val buckets = if (window == "24h") 24 else 7 * 24
        val series = (0 until buckets).map { i ->
            val h = buckets - i
            val base = 6 + (sin(i / 3.5) * 4).toInt() + if (i % 24 in 8..20) 5 else 0
            val voices = max(1, base + if (i > buckets - 6) 14 else 0)
            SeriesPointDto(
                bucket = ago(h.toDouble()), voices = voices, posts = voices + 2,
                sentiment = -0.25 + (i % 5) * 0.08, signals = voices / 3,
                z = if (i > buckets - 4) 3.1 else 0.4, peak = i > buckets - 4,
            )
        }
        val totals = PulseTotalsDto(
            voices = series.sumOf { it.voices }, posts = series.sumOf { it.posts },
            meshPosts = 38, issuePosts = series.sumOf { it.signals }, meshShare = 0.21,
        )
        return PulseDto(
            window = window, bucket = "hour", totals = totals, series = series,
            peaks = listOf(PeakDto(series.last().bucket, series.last().voices, 7.0, 3.1)),
            topics = listOf(
                TopicDto("INFRASTRUCTURE", 96, 0.36, 0.22, -0.42, 61),
                TopicDto("ENVIRONMENT", 61, 0.23, 0.31, -0.38, 44),
                TopicDto("TRANSPORT", 44, 0.17, -0.08, -0.21, 26),
                TopicDto("HEALTH", 31, 0.12, 0.14, -0.30, 19),
                TopicDto("SAFETY", 18, 0.07, 0.05, -0.35, 12),
                TopicDto("GENERAL", 14, 0.05, -0.02, 0.32, 0),
            ),
            places = listOf(
                PlaceDto("Anna Nagar", 34, 25), PlaceDto("Velachery", 27, 21), PlaceDto("Royapuram", 21, 17),
                PlaceDto("Mylapore", 18, 11), PlaceDto("Guindy", 15, 9), PlaceDto("Perambur", 12, 8),
            ),
            method = "Distinct voices per hour; a peak is 2.5 standard deviations above the trailing baseline.",
        )
    }

    fun responsiveness(): ResponsivenessDto = ResponsivenessDto(
        cases = 41, responded = 33, resolved = 19, responseRate = 0.80, resolutionRate = 0.46, reopenRate = 0.07,
        medianHoursToRespond = 5.4, medianHoursToResolve = 38.0,
        unheard = cases.filter { it.entity == null }.map { c ->
            UnheardDto(id = c.id, caseNo = c.caseNo, title = c.title, category = c.category, severity = c.severity, independentReports = c.independentReports, place = c.place)
        },
    )

    fun search(query: String): SearchDto {
        val q = query.trim().lowercase()
        return SearchDto(
            cases = cases.filter { it.title.lowercase().contains(q) || it.place.lowercase().contains(q) || it.category.lowercase().contains(q) }
                .map { SearchCaseDto(it.id, it.caseNo, it.title, it.category, it.status, it.independentReports) },
        )
    }

    /** A post stored on this phone, shown the way a cloud post would be. */
    fun asPostDto(p: PostEntity): PostDto = PostDto(
        id = p.postId,
        content = p.content,
        place = p.place,
        author = AuthorDto(handle = (p.authorLabel ?: "neighbour").lowercase(), name = p.authorLabel ?: "Someone nearby", unclaimed = !p.isLocalOrigin),
        viaMesh = p.hopCount > 0,
        hopCount = p.hopCount,
        signature = p.signatureState,
        lens = LensDto(topic = p.topic, intent = p.intent, severity = p.severity, signalSuggested = p.signalSuggested),
        counts = CountsDto(),
        createdAt = iso.format(Date(p.timestamp)),
    )
}
