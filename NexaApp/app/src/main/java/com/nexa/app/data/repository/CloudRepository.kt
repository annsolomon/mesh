package com.nexa.app.data.repository

import com.nexa.app.data.identity.DeviceIdentityProvider
import com.nexa.app.data.local.dao.FeedCacheDao
import com.nexa.app.data.local.entity.FeedCacheEntity
import com.nexa.app.data.remote.ActionReq
import com.nexa.app.data.remote.ApiClient
import com.nexa.app.data.remote.ApplyReq
import com.nexa.app.data.remote.CaseDetailDto
import com.nexa.app.data.remote.CaseDto
import com.nexa.app.data.remote.CreatePostReq
import com.nexa.app.data.remote.FeedbackReq
import com.nexa.app.data.remote.FeedbackResultDto
import com.nexa.app.data.remote.LoginReq
import com.nexa.app.data.remote.MeDto
import com.nexa.app.data.remote.MySignalDto
import com.nexa.app.data.remote.NotificationsDto
import com.nexa.app.data.remote.OfflineException
import com.nexa.app.data.remote.OkDto
import com.nexa.app.data.remote.PageDto
import com.nexa.app.data.remote.PostCreatedDto
import com.nexa.app.data.remote.PostDetailDto
import com.nexa.app.data.remote.PostDto
import com.nexa.app.data.remote.ProfileDto
import com.nexa.app.data.remote.ProfilePatchReq
import com.nexa.app.data.remote.PulseDto
import com.nexa.app.data.remote.RegisterReq
import com.nexa.app.data.remote.ResponsivenessDto
import com.nexa.app.data.remote.SearchDto
import com.nexa.app.data.remote.SessionDto
import com.nexa.app.data.remote.SignalReq
import com.nexa.app.data.remote.SurveyAnswerReq
import com.nexa.app.data.remote.SurveyAnsweredDto
import com.nexa.app.data.remote.SurveysDto
import com.nexa.app.data.remote.UserDto
import kotlinx.serialization.json.JsonElement
import com.nexa.app.data.session.SessionStore
import com.nexa.app.data.sync.CloudSyncManager
import kotlinx.serialization.KSerializer
import java.util.UUID

/** Result of a read that may have come from the offline cache. */
data class Loaded<T>(val value: T, val fromCache: Boolean, val cachedAt: Long? = null)

/**
 * Everything the social + civic screens need from the cloud. Reads fall back to the last
 * cached copy when offline (and say so); writes that make sense offline are queued.
 */
class CloudRepository(
    private val api: ApiClient,
    private val session: SessionStore,
    private val cache: FeedCacheDao,
    private val sync: CloudSyncManager,
    private val identity: DeviceIdentityProvider,
    /** Reads a post straight from this phone, for sample data with no server. */
    private val localPost: (suspend (String) -> PostDto?)? = null,
) {
    val signedIn: Boolean get() = session.isSignedIn

    /** Sample data is loaded and nobody is signed in: every screen reads from this phone. */
    private val demo: Boolean get() = session.demoData.value && !session.isSignedIn
    private fun <T> demoOf(value: T) = Loaded(value, fromCache = false)

    // ── auth ─────────────────────────────────────────────────────────
    suspend fun login(login: String, password: String): UserDto {
        val s: SessionDto = api.post("/api/v1/auth/login", LoginReq(login.trim(), password, identity.deviceId), auth = false)
        session.save(s.user, s.accessToken, s.refreshToken)
        return s.user
    }

    suspend fun register(handle: String, name: String, email: String, password: String): UserDto {
        val s: SessionDto = api.post("/api/v1/auth/register", RegisterReq(handle.trim(), name.trim(), email.trim(), password, identity.deviceId), auth = false)
        session.save(s.user, s.accessToken, s.refreshToken)
        return s.user
    }

    suspend fun signOut() {
        val token = session.refreshToken
        if (token != null) runCatching { api.post<OkDto, Map<String, String>>("/api/v1/auth/logout", mapOf("refreshToken" to token), auth = false) }
        session.clear()
        cache.clear()
    }

    suspend fun me(): MeDto {
        val me: MeDto = api.get("/api/v1/users/me")
        session.updateUser(me.toUser())
        return me
    }

    suspend fun updateProfile(name: String?, bio: String?): UserDto {
        val u: UserDto = api.patch("/api/v1/users/me", ProfilePatchReq(name, bio))
        session.updateUser(u)
        return u
    }

    suspend fun applyForVerification(req: ApplyReq) {
        api.post<kotlinx.serialization.json.JsonObject, ApplyReq>("/api/v1/entities/apply", req)
    }

    // ── feed + posts ─────────────────────────────────────────────────
    suspend fun feed(tab: String, cursor: String?): Loaded<PageDto<PostDto>> {
        val path = "/api/v1/feed?tab=${api.q(tab)}" + (cursor?.let { "&cursor=${api.q(it)}" } ?: "")
        return cached(if (cursor == null) "feed:$tab" else null, PageDto.serializer(PostDto.serializer())) { api.get<PageDto<PostDto>>(path, auth = signedIn) }
    }

    suspend fun post(id: String): PostDetailDto {
        if (demo) localPost?.invoke(id)?.let { return PostDetailDto(post = it) }
        return api.get("/api/v1/posts/${api.q(id)}", auth = signedIn)
    }

    suspend fun publish(req: CreatePostReq): PostDto {
        val r: PostCreatedDto = api.post("/api/v1/posts", req)
        return r.post
    }

    suspend fun deletePost(id: String) { api.delete<OkDto>("/api/v1/posts/${api.q(id)}") }

    /** Likes/bookmarks work offline: tried immediately, queued if there's no connection. */
    suspend fun toggle(postId: String, kind: String, on: Boolean) {
        val path = "/api/v1/posts/${api.q(postId)}/$kind"
        try {
            if (on) api.postEmpty<OkDto>(path) else api.delete<OkDto>(path)
        } catch (e: OfflineException) {
            val type = (if (on) "" else "UN") + kind.uppercase()
            sync.enqueueAction(ActionReq(id = "act-" + UUID.randomUUID(), type = type, postId = postId))
        }
    }

    suspend fun bookmarks(): PageDto<PostDto> = api.get("/api/v1/bookmarks")

    suspend fun search(query: String): SearchDto =
        if (demo) com.nexa.app.data.local.DemoCloud.search(query) else api.get("/api/v1/search?q=${api.q(query)}", auth = signedIn)

    // ── people ───────────────────────────────────────────────────────
    suspend fun profile(handle: String): ProfileDto = api.get("/api/v1/users/${api.q(handle)}", auth = signedIn)

    suspend fun userPosts(handle: String): PageDto<PostDto> = api.get("/api/v1/users/${api.q(handle)}/posts", auth = signedIn)

    suspend fun follow(userId: String, on: Boolean) {
        val path = "/api/v1/users/${api.q(userId)}/follow"
        if (on) api.postEmpty<OkDto>(path) else api.delete<OkDto>(path)
    }

    suspend fun block(userId: String) { api.postEmpty<OkDto>("/api/v1/users/${api.q(userId)}/block") }

    suspend fun notifications(): Loaded<NotificationsDto> =
        if (demo) demoOf(com.nexa.app.data.local.DemoCloud.notifications()) else
        cached("notifications", NotificationsDto.serializer()) { api.get<NotificationsDto>("/api/v1/notifications") }

    suspend fun markNotificationsRead() { if (!demo) api.postEmpty<OkDto>("/api/v1/notifications/read-all") }

    // ── surveys from accounts (each person answers once) ─────────────
    suspend fun surveys(): Loaded<SurveysDto> =
        if (demo) demoOf(com.nexa.app.data.local.DemoCloud.surveys())
        else cached("surveys", SurveysDto.serializer()) { api.get<SurveysDto>("/api/v1/surveys") }

    suspend fun answerSurvey(id: String, answers: Map<String, JsonElement>): SurveyAnsweredDto =
        if (demo) SurveyAnsweredDto(24) else
        api.post("/api/v1/surveys/${api.q(id)}/responses", SurveyAnswerReq(answers))

    // ── civic loop ───────────────────────────────────────────────────
    /** A signal is never created silently: the UI calls this only after the user confirms. */
    suspend fun reportSignal(req: SignalReq) {
        sync.enqueueSignal(req)
        sync.syncWithCloud()
    }

    suspend fun cases(openOnly: Boolean, category: String?): Loaded<PageDto<CaseDto>> {
        if (demo) return demoOf(com.nexa.app.data.local.DemoCloud.cases(openOnly, category))
        val path = buildString {
            append("/api/v1/cases?")
            if (openOnly) append("open=1&")
            if (category != null) append("category=${api.q(category)}")
        }
        return cached("cases:$openOnly:$category", PageDto.serializer(CaseDto.serializer())) { api.get<PageDto<CaseDto>>(path, auth = signedIn) }
    }

    suspend fun mySignals(): PageDto<MySignalDto> =
        if (demo) com.nexa.app.data.local.DemoCloud.mySignals() else api.get("/api/v1/signals/mine")

    suspend fun case(id: String): Loaded<CaseDetailDto> =
        if (demo) demoOf(com.nexa.app.data.local.DemoCloud.case(id)) else
        cached("case:$id", CaseDetailDto.serializer()) { api.get<CaseDetailDto>("/api/v1/cases/${api.q(id)}", auth = signedIn) }

    suspend fun feedback(caseId: String, verdict: String, comment: String?): FeedbackResultDto =
        if (demo) FeedbackResultDto() else api.post("/api/v1/cases/${api.q(caseId)}/feedback", FeedbackReq(verdict, comment))

    suspend fun pulse(window: String): Loaded<PulseDto> =
        if (demo) demoOf(com.nexa.app.data.local.DemoCloud.pulse(window)) else
        cached("pulse:$window", PulseDto.serializer()) { api.get<PulseDto>("/api/v1/insights/pulse?window=${api.q(window)}", auth = false) }

    suspend fun responsiveness(): Loaded<ResponsivenessDto> =
        if (demo) demoOf(com.nexa.app.data.local.DemoCloud.responsiveness()) else
        cached("responsiveness", ResponsivenessDto.serializer()) { api.get<ResponsivenessDto>("/api/v1/insights/responsiveness", auth = false) }

    // ── cache helper ─────────────────────────────────────────────────
    private suspend fun <T> cached(key: String?, ser: KSerializer<T>, fetch: suspend () -> T): Loaded<T> {
        try {
            val value = fetch()
            if (key != null) cache.put(FeedCacheEntity(key, api.json.encodeToString(ser, value), System.currentTimeMillis()))
            return Loaded(value, fromCache = false)
        } catch (e: OfflineException) {
            val hit = key?.let { cache.get(it) } ?: throw e
            val value = runCatching { api.json.decodeFromString(ser, hit.json) }.getOrNull() ?: throw e
            return Loaded(value, fromCache = true, cachedAt = hit.updatedAt)
        }
    }
}
